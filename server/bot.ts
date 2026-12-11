import { deliverBroadcast, handleBroadcastReply } from './broadcasts.js';
import { handleMemberScreen } from './member-screens.js';
import { reportAttachment, type DownloadScreenshot, type TelegramAttachments } from './telegram-evidence.js';
import { ensureTopics } from './topics.js';
import { chatFlow } from './chat.js';
import type { Pool, PoolClient } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Problem } from './auth.js';
import type { Config } from './config.js';
import { actorFor, audit, company, dailyProfit, decisions, deferReview, deputyReportBalance, enqueue, rates, reportSelect, review, summarySql, transaction, type Image, type Kind, type TelegramPhoto } from './domain.js';
import { collectGroupReport, reportForm } from './group-reports.js';
import { contestAnnouncement, contestBoard, handleContest } from './contests.js';
import { handleOperations, operationSettings, quietAt, scheduleOperations } from './operations.js';
import { listInactiveMembers, readInactivitySettings } from './team-inactivity.js';
import { perceptualHash } from './report-tools.js';
import { effectiveRates } from './rates.js';
import { backToMenu, cabinetButton, candidateMenu, isReplyAppKey, keyboardBack, keyboardMore, memberMenu, replyAppScreen, replyKeyboardAction, replyMenu, showBotScreen } from './bot-menu.js';

async function pendingTraining(db:Pool|PoolClient,deputy:string) {
  return (await db.query<{step:number}>(
    'SELECT step FROM deputy_training WHERE deputy_id=$1 AND completed_at IS NULL',[deputy])).rows[0];
}

type Payload = Record<string, unknown> | FormData;
export type TelegramCall = <T>(method: string, payload: Payload) => Promise<T>;
type Chat = { id: number; type: string };
export type Update = {
  update_id: number;
  message?: TelegramAttachments & {
    from?: { id: number; first_name?:string }; chat: Chat; text?: string; caption?: string;
    reply_to_message?:{message_id:number};
    message_thread_id?: number; message_id?: number; media_group_id?: string;
  };
  callback_query?: { id: string; from: { id: number }; data?: string; message?: { chat: Chat; message_id: number; text?: string } };
  chat_member?: {chat:Chat;new_chat_member:{status:string};invite_link?:{invite_link:string}};
};
type Outbox = { id: string; kind: string; data: Record<string, string>; progress: { album?: boolean; digest?:boolean; invite?:string } | null; attempts: number };
const format = (n: unknown) => Number(n).toLocaleString('ru-RU') + ' ₽';
function missingTransferButton(publicUrl:string,id:string) {
  const button=cabinetButton(publicUrl,'Не получил перевод','payments');
  const url=new URL(button.web_app.url);
  url.searchParams.set('transfer',id);
  url.searchParams.set('dispute','1');
  return {...button,web_app:{url:url.href}};
}

const reportStatus = (status:string) => ({submitted:'На проверке',approved:'Принят и учтён в прибыли',rejected:'Отклонён',revision:'На доработке',active:'Черновик'} as Record<string,string>)[status] ?? status;
const short = (id: string) => id.slice(0,8).toUpperCase();
const target = (chat: string | number, topic?: number | null) => ({
  chat_id: chat, ...(topic && topic !== 1 ? { message_thread_id: topic } : {}),
});
const callbackDecisions = { a: 'approved', c:'approved', r: 'rejected', v: 'revision' } as const;

function reviewKeyboard(id:string,version:number,contest:boolean) {
  const buttons = [[{text:'Принять',callback_data:`a:${id}:${version}`},
    {text:'Отклонить',callback_data:`r:${id}:${version}`},{text:'На доработку',callback_data:`v:${id}:${version}`}]];
  buttons.push([{text:'Отложить до вечера',callback_data:`d:${id}:${version}`}]);
  if (contest) buttons.push([{text:'Принять + баллы (/time проверен)',callback_data:`c:${id}:${version}`}]);
  return buttons;
}

export class TelegramError extends Error {
  constructor(public apiCode: number, public retryAfter?: number, public description?:string) { super('Telegram request failed'); }
}
export function telegramApi(token: string): TelegramCall {
  return async <T>(method: string, payload: Payload) => {
    const isForm = payload instanceof FormData;
    // Keep Bot API URLs out of error logs because the token is part of the path.
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: isForm ? undefined : { 'Content-Type': 'application/json' },
      body: isForm ? payload : JSON.stringify(payload), signal: AbortSignal.timeout(40_000),
    });
    const data = await response.json() as { ok: boolean; result: T; error_code?: number; description?:string; parameters?: { retry_after?: number } };
    if (!data.ok) throw new TelegramError(data.error_code ?? response.status, data.parameters?.retry_after,data.description);
    return data.result;
  };
}

const botIdentities = new WeakMap<TelegramCall,Promise<string|undefined>>();
export async function telegramBotLink(send:TelegramCall,start?:'report'|'contest') {
  let identity=botIdentities.get(send);
  if(!identity) {
    identity=send<{username?:string}>('getMe',{}).then(bot=>{
      if(bot?.username && /^[a-zA-Z0-9_]{5,32}$/.test(bot.username)) return bot.username;
      botIdentities.delete(send);
    },error=>{
      botIdentities.delete(send);
      throw error;
    });
    botIdentities.set(send,identity);
  }
  const username=await identity;
  return username ? 'https://t.me/'+username+(start?'?start='+start:'') : undefined;
}

async function groupBotButton(send:TelegramCall,text:string,start:'report'|'contest') {
  const url=await telegramBotLink(send,start).catch(()=>undefined);
  return url ? {reply_markup:{inline_keyboard:[[{text,url}]]}} : {};
}

export type ScreenshotStore = {
  upload(chat: string, stage: 'start' | 'end', image: Image): Promise<TelegramPhoto>;
  download(fileId: string): Promise<Buffer>;
};

export function telegramScreenshots(token: string): ScreenshotStore {
  const telegram = telegramApi(token);
  return {
    async upload(chat, stage, image) {
      const body = new FormData();
      body.set('chat_id', chat);
      body.set('photo', new Blob([new Uint8Array(image.bytes)], { type: image.mime }), 'construction.jpg');
      body.set('caption', stage === 'start' ? 'Скриншот начала сохранён.' : 'Скриншот завершения сохранён.');
      body.set('disable_notification', 'true');
      try {
        const message = await telegram<{ photo?: { file_id: string; file_unique_id: string }[] }>('sendPhoto', body);
        const photo = message.photo?.at(-1);
        if (!photo?.file_id || !photo.file_unique_id) throw new Error('Empty Telegram photo');
        return { fileId: photo.file_id, uniqueId: photo.file_unique_id };
      } catch (error) {
        if (error instanceof TelegramError && [400,403].includes(error.apiCode)) {
          throw new Problem(409, 'Не удалось сохранить скриншот. Откройте личный чат с ботом и нажмите «Старт», затем попробуйте ещё раз.');
        }
        throw new Problem(503, 'Telegram пока не принял скриншот. Попробуйте ещё раз.');
      }
    },
    async download(fileId) {
      try {
        const { file_path: path } = await telegram<{file_path?: string}>('getFile', {file_id:fileId});
        if (!path || !/^[\w/-]+\.[\w]+$/.test(path) || path.startsWith('/')) throw new Error('Invalid Telegram path');
        const response = await fetch(`https://api.telegram.org/file/bot${token}/${path}`, {
          signal:AbortSignal.timeout(15_000), redirect:'error',
        });
        if (!response.ok) throw new Error('Telegram download failed');
        return Buffer.from(await response.arrayBuffer());
      } catch {
        throw new Problem(503, 'Скриншот временно недоступен в Telegram.');
      }
    },
  };
}

function webhookSecret(token: string) {
  return createHmac('sha256',token).update('black-construction-webhook-v1').digest('hex');
}
export function authenticWebhook(token: string, header?: string) {
  if (!header || !/^[a-f0-9]{64}$/.test(header)) return false;
  return timingSafeEqual(Buffer.from(header),Buffer.from(webhookSecret(token)));
}

async function rememberReportPrompts(pool: Pool, chat: string, topic: number, author: number, ids: number[]) {
  if (!ids.length) return;
  await pool.query(`INSERT INTO telegram_report_prompts(chat_id,topic_id,author_id,message_id)
    SELECT $1,$2,$3,unnest($4::int[])
    WHERE EXISTS (SELECT 1 FROM company WHERE group_id=$1 AND coalesce(reports_topic,0)=$2)
    ON CONFLICT DO NOTHING`, [chat,topic,String(author),ids]);
}

async function sendPrivate(send:TelegramCall, chat:string, text:string, button?:{text:string;url?:string;web_app?:{url:string}}) {
  try {
    await send('sendMessage',{chat_id:chat,text,...(button?{reply_markup:{inline_keyboard:[[button]]}}:{})});
    return true;
  } catch (error) {
    if (!(error instanceof TelegramError) || ![400,403].includes(error.apiCode)) throw error;
    return false;
  }
}

async function sendOwnerFinance(pool:Pool,send:TelegramCall,owner:string,publicUrl:string,callback?:Update['callback_query']) {
  const settings=await company(pool);
  const [summary,days]=await Promise.all([pool.query(summarySql()),dailyProfit(pool,null,settings.timezone,7)]);
  const row=summary.rows[0];
  const daily=days.rows.slice().reverse().map(day=>day.day.slice(5).split('-').reverse().join('.')+' · '+format(day.profit)).join('\n');
  await showBotScreen(send,owner,{text:`💰 Доходы компании · за всё время\n\nОдобрено строек: ${row.total}\nДоход: ${format(row.revenue)}\nАренда: ${format(row.rent)}\nНачислено премий: ${format(row.accrued)}\n\nВаша чистая прибыль: ${format(row.profit)}\nВыплачено замам: ${format(row.paid)}\nОсталось выплатить: ${format(Number(row.accrued)-Number(row.paid))}\n\nУчтены одобренные отчёты.\n\nПрибыль по дням · последние 7 дней\n${daily}`,
    reply_markup:{inline_keyboard:[[cabinetButton(publicUrl,'Прибыль по дням','analytics')],[backToMenu]]}},callback);
}

export async function handleUpdate(pool: Pool, send: TelegramCall, config: Pick<Config,'OWNER_ID'|'PUBLIC_URL'>, update: Update, download?:DownloadScreenshot) {
  const membership=update.chat_member;
  const used=membership?.invite_link?.invite_link;
  if(membership && used && ['member','administrator'].includes(membership.new_chat_member.status)) {
    const own=(await pool.query("SELECT 1 FROM outbox WHERE kind='personal' AND progress->>'invite'=$1",[used])).rowCount;
    if(own) await send('revokeChatInviteLink',{chat_id:membership.chat.id,invite_link:used});
    return;
  }
  if (await handleBroadcastReply(pool,send,update)) return;
  const keyboardMessage=update.message;
  if(keyboardMessage?.chat.type==='private'&&keyboardMessage.from?.id===keyboardMessage.chat.id&&keyboardMessage.text&&!keyboardMessage.reply_to_message) {
    const text=keyboardMessage.text.trim();
    const action=replyKeyboardAction(text);
    const opensApp=isReplyAppKey(text);
    if(action||opensApp||text===keyboardMore||text===keyboardBack) {
      const id=String(keyboardMessage.from.id);
      const actor=await actorFor(pool,{id,name:''},config.OWNER_ID).catch(error=>{
        if(!(error instanceof Problem))throw error;
        return null;
      });
      const role=actor?.role??'candidate';
      if(action&&(!action.role||action.role===role)) {
        update={...update,message:{...keyboardMessage,text:action.command}};
      } else {
        const options={
          training:role==='deputy'?await pendingTraining(pool,id):undefined,reviewer:actor?.reviewer,
        };
        const screen=opensApp?replyAppScreen(config.PUBLIC_URL,text,role,options):undefined;
        if(screen) {
          await showBotScreen(send,id,screen);
          return;
        }
        const menu=replyMenu(config.PUBLIC_URL,role,text===keyboardMore,options);
        await send('sendMessage',{chat_id:id,...menu,...(action||opensApp?{text:'Эта кнопка недоступна для вашей роли или больше не актуальна. Меню обновлено.'}:{})});
        return;
      }
    }
  }
  if (await handleOperations(pool,send,config.OWNER_ID,config.PUBLIC_URL,update)) return;
  if (await handleMemberScreen(pool,send,config.OWNER_ID,config.PUBLIC_URL,update)) return;
  const menuCallback=update.callback_query;
  if(menuCallback?.data==='menu:home'||menuCallback?.data==='menu:more') {
    const chat=menuCallback.message?.chat;
    if(chat?.type!=='private') {
      await send('answerCallbackQuery',{callback_query_id:menuCallback.id,text:'Откройте личный чат с ботом.',show_alert:true});
      return;
    }
    let menu=candidateMenu();
    try {
      const actor=await actorFor(pool,{id:String(menuCallback.from.id),name:''},config.OWNER_ID);
      menu=memberMenu(config.PUBLIC_URL,actor.role,menuCallback.data==='menu:more',
        actor.role==='deputy'&&Boolean(await pendingTraining(pool,actor.id)));
    } catch(error) {
      if(!(error instanceof Problem)) throw error;
    }
    await showBotScreen(send,chat.id,menu,menuCallback);
    return;
  }
  if (await handleContest(pool,send,config,update)) return;
  if(update.callback_query?.data==='finance:summary') {
    const cb=update.callback_query;
    if(String(cb.from.id)!==config.OWNER_ID || cb.message?.chat.type!=='private') {
      await send('answerCallbackQuery',{callback_query_id:cb.id,text:'Доступно владельцу в личном чате.',show_alert:true});return;
    }
    await sendOwnerFinance(pool,send,config.OWNER_ID,config.PUBLIC_URL,cb);return;
  }
  if (await chatFlow(pool,send,config.OWNER_ID,config.PUBLIC_URL,update,download)) return;
  const button = update.callback_query;
  if (button) {
    const match = /^(a|c|d|r|v):([\da-f-]{36}):(\d{1,7})$/.exec(button.data ?? '');
    const settings = await company(pool);
    if (!match || !button.message || String(button.message.chat.id) !== settings.group_id) {
      await send('answerCallbackQuery', { callback_query_id: button.id, text: 'Действие доступно владельцу в группе компании.', show_alert: true });
      return;
    }
    const decision = callbackDecisions[match[1] as keyof typeof callbackDecisions];
    const note = decision === 'revision' ? 'Проверьте отчёт и отправьте его повторно.' : '';
    let answer: string;
    try {
      answer = await transaction(pool,async db => {
        const actor=await actorFor(db,{id:String(button.from.id),name:''},config.OWNER_ID);
        if(match[1]==='d') {
          await deferReview(db,actor,match[2],Number(match[3]));
          return 'Отчёт отложен до ближайших 22:00.';
        }
        const result=await review(db,actor,match[2],Number(match[3]),decision,note,match[1]==='c');
        await db.query('UPDATE reports SET telegram_chat=$2,telegram_message=$3 WHERE id=$1 AND telegram_message IS NULL',
          [match[2],String(button.message!.chat.id),button.message!.message_id]);
        return result;
      });
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      await send('answerCallbackQuery', { callback_query_id: button.id, text: error.message, show_alert: true });
      return;
    }
    await send('answerCallbackQuery', { callback_query_id: button.id, text: answer });
    return;
  }
  const msg = update.message;
  if (!msg?.from) return;
  const command = (msg.text ?? '').trim().split(/\s/)[0].split('@')[0].toLowerCase().replaceAll('ё','е');
  const reportCommand = command === '/отчет' || command === '/report';
  const destination = target(msg.chat.id, msg.message_thread_id);
  const group = msg.chat.type === 'group' || msg.chat.type === 'supergroup';
  const topic = msg.message_thread_id === 1 ? 0 : (msg.message_thread_id ?? 0);
  if(['/темы','/topics','/чаты','/chats'].includes(command) && String(msg.from.id)===config.OWNER_ID) {
    try {
      if(group && String(msg.chat.id)!==(await company(pool)).group_id) {
        throw new Problem(409,'Запустите команду в подключённой группе или в личном чате с ботом. Для подключения группы используйте /setup.');
      }
      const topics=await ensureTopics(pool,send,config.OWNER_ID,true);
      const states={created:'создана',kept:'уже подключена',unverified:'ID сохранён, проверка недоступна'};
      await send('sendMessage',{...destination,text:['Темы группы',...topics.map(topic=>topic.name+' · '+states[topic.status])].join('\n')});
    }
    catch(error) {if(!(error instanceof Problem))throw error;await send('sendMessage',{...destination,text:error.message});}
    return;
  }
  if(['/прибыль','/profit'].includes(command) && msg.chat.type==='private' && String(msg.from.id)===config.OWNER_ID) {
    await sendOwnerFinance(pool,send,config.OWNER_ID,config.PUBLIC_URL);return;
  }
  if (group && reportCommand) {
    const profile=(await pool.query('SELECT nickname,account FROM deputies WHERE telegram_id=$1 AND NOT blocked AND removed_at IS NULL',[String(msg.from.id)])).rows[0];
    const template=profile?reportForm.replace('ваш игровой ник',()=>profile.nickname).replace('Банковский счёт: ___',()=> 'Банковский счёт: '+(profile.account||'___')):reportForm;
    const prompt = await send<{message_id?:number}>('sendMessage', { ...destination, text: template,
      ...await groupBotButton(send,'Открыть форму в боте','report'),
    });
    const ids = [msg.message_id,prompt?.message_id].filter((id):id is number=>typeof id==='number' && id>0);
    await rememberReportPrompts(pool,String(msg.chat.id),topic,msg.from.id,ids);
    return;
  }
  if (group && msg.message_id && !command.startsWith('/')) {
    const reply = await collectGroupReport(pool,config.OWNER_ID,{
      chat:String(msg.chat.id), topic,
      sender:msg.from.id,messageId:msg.message_id,text:msg.caption ?? msg.text,albumId:msg.media_group_id,
      photo:reportAttachment(msg),
    },download);
    if (reply) {
      const prompt = await send<{message_id?:number}>('sendMessage',{...destination,text:reply,
        reply_parameters:{message_id:msg.message_id,allow_sending_without_reply:true}});
      if (prompt?.message_id) await rememberReportPrompts(pool,String(msg.chat.id),topic,msg.from.id,[prompt.message_id]);
    }
    return;
  }
  if (command === '/id' && (msg.chat.type === 'private' || String(msg.from.id) === config.OWNER_ID)) {
    await send('sendMessage', { ...destination, text: msg.chat.type === 'private' ? `Ваш Telegram ID: ${msg.from.id}` :
      `ID группы: ${msg.chat.id}\nID темы: ${msg.message_thread_id ?? 'общая / без темы'}` });
  }
  if (command === '/setup' && String(msg.from.id) === config.OWNER_ID &&
      (msg.chat.type === 'group' || msg.chat.type === 'supergroup')) {
    const groupId = String(msg.chat.id);
    const reportsTopic = msg.message_thread_id ?? null;
    const message = await transaction(pool, async db => {
      const connected = await db.query(
        'UPDATE company SET group_id=$1,reports_topic=$2 WHERE group_id IS NULL RETURNING group_id',
        [groupId, reportsTopic],
      );
      if (!connected.rowCount) {
        const settings = await company(db);
        return settings.group_id === groupId
          ? 'Эта группа уже подключена. Темы отчётов, выплат и сводок можно изменить в настройках кабинета.'
          : 'У компании уже подключена другая группа. Измените группу в настройках кабинета.';
      }
      await audit(db, config.OWNER_ID, 'Группа Telegram подключена', { groupId, reportsTopic });
      return reportsTopic
        ? 'Группа подключена. Отчёты будут поступать в эту тему. Темы выплат и сводок можно выбрать в кабинете.'
        : 'Группа подключена. Отчёты, выплаты и сводки будут приходить сюда. Темы можно выбрать в кабинете.';
    });
    await send('sendMessage', { ...destination, text: message });
  }
  if (msg.chat.type === 'private' && (reportCommand || command === '/start' || command === '/help')) {
    const reportLink = reportCommand || msg.text?.trim().split(/\s+/)[1] === 'report';
    const button = (label:string,view?:string) => cabinetButton(config.PUBLIC_URL,label,view);
    let actor;
    try {
      actor = await actorFor(pool,{id:String(msg.from.id),name:''},config.OWNER_ID);
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      await send('sendMessage',{...destination,text:`KRISTVAVE\n\n${error.message}\nВаш Telegram ID: ${msg.from.id}`});
      return;
    }
    if (reportLink && actor.role === 'deputy') {
      await send('sendMessage', { ...destination, text:'Закончили стройку? Откройте форму и приложите два скриншота.',
        reply_markup:{inline_keyboard:[[button('📝 Подать отчёт','construction')]]},
      });
      return;
    }
    await send('sendMessage',{chat_id:msg.chat.id,...replyMenu(config.PUBLIC_URL,actor.role,false,{
      training:actor.role==='deputy'?await pendingTraining(pool,actor.id):undefined,reviewer:actor.reviewer,
    })});
  }
}

export async function scheduleStats(pool: Pool, now = new Date()) {
  await transaction(pool, async db => {
    const due=await db.query('SELECT * FROM cooldown_reminders WHERE due_at<=$1 AND delivered_at IS NULL FOR UPDATE',[now]);
    for(const reminder of due.rows) {
      await enqueue(db,`cooldown:${reminder.report_id}:${new Date(reminder.due_at).toISOString()}`,'cooldown',{id:reminder.report_id,deputy:reminder.deputy_id,text:`⏰ КД по отчёту #${short(reminder.report_id)} закончился.`});
      await db.query('UPDATE cooldown_reminders SET delivered_at=now() WHERE report_id=$1',[reminder.report_id]);
    }
    const state = (await db.query(`SELECT group_id,timezone,stats_hour,
      to_char($1::timestamptz AT TIME ZONE timezone,'YYYY-MM-DD') AS day,
      extract(hour FROM $1::timestamptz AT TIME ZONE timezone)::int AS hour,
      extract(isodow FROM $1::timestamptz AT TIME ZONE timezone)::int AS dow FROM company`, [now])).rows[0];
    if (!state.group_id || state.hour < state.stats_hour) return;
    for (const window of state.dow === 1 ? [1,7] : [1]) {
      await enqueue(db, `stats:${state.day}:${window}`, 'stats', { day: state.day, days: window, timezone: state.timezone });
    }
  });
}

export async function deliverNext(pool: Pool, send: TelegramCall, config: Pick<Config,'OWNER_ID'|'PUBLIC_URL'|'GROUP_INVITE_URL'> & Partial<Pick<Config,'BOT_TOKEN'>>) {
  const pending=(await pool.query(`SELECT kind FROM outbox WHERE delivered_at IS NULL AND available_at<=now() ORDER BY id LIMIT 1`)).rows[0];
  if(pending && ['stats','contest_started','contest_results','payout','transfer','report'].includes(pending.kind)) {
    const settings=await company(pool);
    const topic=['stats','contest_started','contest_results'].includes(pending.kind)?settings.stats_topic:pending.kind==='report'?settings.reports_topic:settings.payments_topic;
    if(settings.group_id && (!topic || topic===1)) {
      try {await ensureTopics(pool,send);}catch(error){if(!(error instanceof Problem))throw error;}
    }
  }
  // A transaction locks one event. The album checkpoint has its own committed iteration.
  return transaction(pool, async db => {
    const event: Outbox | undefined = (await db.query(`SELECT * FROM outbox WHERE delivered_at IS NULL
      AND available_at<=now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`)).rows[0];
    if (!event) return false;
    const settings = await company(db);
    const data = event.data;
    const topicField=['stats','contest_started','contest_results'].includes(event.kind)?'stats_topic':['payout','transfer'].includes(event.kind)?'payments_topic':event.kind==='report'?'reports_topic':null;
    if(topicField && settings.group_id && (!settings[topicField] || settings[topicField]===1)) {
      await db.query("UPDATE outbox SET available_at=now()+interval '5 minutes',last_error='Назначьте тему или выдайте боту право управления темами' WHERE id=$1",[event.id]);
      return true;
    }
    let deliveryResult='processed';
    const complete = () => db.query('UPDATE outbox SET delivered_at=now(),last_error=NULL,delivery_result=$2 WHERE id=$1', [event.id,deliveryResult]);
    const privateNotice = async (chat:string,text:string,button?:Parameters<typeof sendPrivate>[3]) => {
      deliveryResult=await sendPrivate(send,chat,text,button)?'sent':'unreachable';
    };
    try {
      if (['review_alert','report_overdue','team_notice','team_inactivity','contest_deadline','decision','payout','transfer','cooldown','personal','application'].includes(event.kind)) {
        const preferences=operationSettings.parse(settings.operations);
        const hour=(await db.query('SELECT extract(hour FROM now() AT TIME ZONE $1)::int AS hour',[settings.timezone])).rows[0].hour;
        if(quietAt(hour,preferences)) {
          await db.query("UPDATE outbox SET available_at=now()+interval '15 minutes' WHERE id=$1",[event.id]);
          return true;
        }
        if(event.kind==='review_alert' && preferences.reviewMode==='hourly' && !event.progress?.digest) {
          await db.query(`UPDATE outbox SET available_at=date_trunc('hour',now())+interval '1 hour',progress='{"digest":true}' WHERE id=$1`,[event.id]);
          return true;
        }
      }
      if (event.kind.startsWith('broadcast_')) deliveryResult=await deliverBroadcast(db,send,event.kind,event.data);
      else if (event.kind === 'report') {
        const row = (await db.query(reportSelect + ' WHERE r.id=$1 FOR SHARE OF r', [data.id])).rows[0];
        if (!row || row.version !== Number(data.version)) { await complete(); return true; }
        if (!settings.group_id) {
          await db.query("UPDATE outbox SET available_at=now()+interval '1 minute' WHERE id=$1", [event.id]);
          return true;
        }
        const chat = target(settings.group_id, settings.reports_topic);
        const sourceMessage=Number(data.sourceMessage??row.source_message);
        const attached=(data.sourceChat??row.source_chat)===settings.group_id &&
          (data.sourceTopic===undefined||Number(data.sourceTopic)===(settings.reports_topic??0)) &&
          Number.isSafeInteger(sourceMessage) && sourceMessage>0;
        const album=row.telegram_photos?.chat===settings.group_id?row.telegram_photos:null;
        const alreadyPublished=Boolean(row.telegram_message&&row.telegram_chat===settings.group_id);
        let cabinetPhotos=false;
        if(album||(!attached&&!alreadyPublished&&!event.progress?.album)) {
          const images=(await db.query("SELECT stage,bytes,mime,telegram_file_id,sha256 FROM evidence WHERE report_id=$1 ORDER BY stage DESC",[data.id])).rows;
          if(images.length!==2) throw new Error('incomplete evidence');
          const media=(image:typeof images[number])=>({
            type:'photo',media:image.telegram_file_id??('attach://'+image.stage),
            caption:`#${short(data.id)} · Скриншот ${image.stage==='start'?'1':'2'}`,
          });
          const file=(form:FormData,image:typeof images[number])=>{
            if(!image.telegram_file_id) form.set(image.stage,new Blob([new Uint8Array(image.bytes)],{type:image.mime}),image.stage+'.jpg');
          };
          if(album) {
            for(const image of images) {
              const published=album[image.stage];
              if(!published){cabinetPhotos=true;continue;}
              if(published.sha===image.sha256)continue;
              const form=new FormData();
              form.set('chat_id',settings.group_id);
              form.set('message_id',String(published.id));
              form.set('media',JSON.stringify(media(image)));
              file(form,image);
              try {await send('editMessageMedia',form);}
              catch(error) {
                if(!(error instanceof TelegramError)||error.apiCode!==400) throw error;
                if(!/message is not modified/i.test(error.description??'')) {
                  cabinetPhotos=true;
                  continue;
                }
              }
              published.sha=image.sha256;
              await db.query('UPDATE reports SET telegram_photos=$2 WHERE id=$1',[data.id,album]);
            }
          } else {
            const form=new FormData();
            Object.entries(chat).forEach(([key,value])=>form.set(key,String(value)));
            form.set('media',JSON.stringify(images.map(media)));
            for(const image of images) file(form,image);
            const sent=await send<{message_id:number}[]>('sendMediaGroup',form);
            if(sent?.length===images.length&&sent.every(message=>Number.isSafeInteger(message.message_id))) {
              const saved={chat:settings.group_id,...Object.fromEntries(images.map((image,index)=>[image.stage,
                {id:sent[index].message_id,sha:image.sha256}]))};
              await db.query('UPDATE reports SET telegram_photos=$2 WHERE id=$1',[data.id,saved]);
            }
            await db.query('UPDATE outbox SET progress=$2,last_error=NULL WHERE id=$1',[event.id,{album:true}]);
            return true;
          }
        } else if(alreadyPublished&&Number(data.version)>1) {
          cabinetPhotos=true;
        }
        const time = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: settings.timezone });
        const tariffs=await effectiveRates(db);
        const rate=tariffs[row.kind as Kind];
        const balance=row.status==='submitted'&&data.reportPending!==undefined&&data.reportOwed!==undefined
          ? {total:data.reportTotal,pending:data.reportPending,owed:data.reportOwed}
          : await deputyReportBalance(db,row.deputy_id,tariffs);
        const premium=row.premium??row.quoted_rates?.premium??(row.status==='submitted'?data.reportPremium:undefined)??rate.premium;
        const description = [
          `Отчёт #${short(data.id)}`,
          `1. Nick_Name: ${row.nickname}`,
          `2. Банковский счёт: ${row.account}`,
          `3. Стройка: ${rate.label}`,
          `4. Сумма за стройку: ${format(premium)}`,
          `5. Общая сумма: ${format(balance.total)}\n   На проверке: ${format(balance.pending)} · К выплате: ${format(balance.owed)}`,
          row.cooldown ? `6. Окончание КД: ${row.cooldown}` : `6. Завершение: ${time.format(row.ended_at)}`,
          ...(Number(data.version)>1?['Изменён · версия '+row.version]:[]),
          ...(cabinetPhotos?['Актуальные скриншоты доступны в кабинете.']:[]),
          ...(row.comment ? ['Комментарий: ' + row.comment] : []),
          ...(row.premium ? ['Доход: '+format(row.revenue),'Аренда: '+format(row.rent),'Чистая прибыль владельца: '+format(Number(row.revenue)-Number(row.rent)-Number(row.premium))] : []),
        ].join('\n');
        const content={text: description+'\n\nСтатус: '+reportStatus(row.status)+(row.review_note?'\n'+row.review_note:''),
          ...(row.status === 'submitted' ? { reply_markup: { inline_keyboard:reviewKeyboard(data.id,row.version,row.contest_entry) } } : {}) };
        const post=()=>send<{message_id:number}>('sendMessage',{...chat,...content,
          ...(attached && data.sourceTopic!==undefined && !row.telegram_message ? { reply_parameters: {message_id:sourceMessage,allow_sending_without_reply:true} } : {}),
        });
        let published: {message_id:number}|undefined;
        if(alreadyPublished) {
          try {published=await send('editMessageText',{chat_id:settings.group_id,message_id:row.telegram_message,...content});}
          catch(error) {
            if(!(error instanceof TelegramError)||error.apiCode!==400) throw error;
            const reason=error.description??'';
            if(/message to edit not found/i.test(reason)) published=await post();
            else if(!/message is not modified/i.test(reason)) throw error;
          }
        } else published=await post();
        if(published?.message_id) await db.query('UPDATE reports SET telegram_chat=$2,telegram_message=$3 WHERE id=$1',[data.id,settings.group_id,published.message_id]);
        deliveryResult='sent';
        if(config.BOT_TOKEN) {
          const storage=telegramScreenshots(config.BOT_TOKEN);
          const images=(await db.query('SELECT stage,sha256,telegram_file_id FROM evidence WHERE report_id=$1 AND visual_hash IS NULL AND telegram_file_id IS NOT NULL',[data.id])).rows;
          for(const image of images) {
            const hash=await storage.download(image.telegram_file_id).then(perceptualHash).catch(()=>undefined);
            if(hash) await db.query('UPDATE evidence SET visual_hash=$4 WHERE report_id=$1 AND stage=$2 AND sha256=$3',[data.id,image.stage,image.sha256,hash]);
          }
        }
        const before = new Date(row.submitted_at).toISOString();
        const topic = settings.reports_topic ?? 0;
        const prompts = await db.query(`SELECT 1 FROM telegram_report_prompts
          WHERE chat_id=$1 AND topic_id=$2 AND author_id=$3 AND created_at<=$4 LIMIT 1`,
          [settings.group_id,topic,row.deputy_id,before]);
        if (prompts.rowCount) await enqueue(db,`cleanup:${data.id}:${data.version}`,'report_cleanup',{
          chat:settings.group_id,topic,author:row.deputy_id,before,
        });
      } else if (event.kind === 'review_alert') {
        if(event.progress?.digest) {
          const batch=(await db.query(`SELECT o.id,d.nickname,r.id AS report
            FROM outbox o LEFT JOIN reports r ON r.id=(o.data->>'id')::uuid
              AND r.version=(o.data->>'version')::int AND r.status='submitted' AND (r.review_after IS NULL OR r.review_after<=now())
            LEFT JOIN deputies d ON d.telegram_id=r.deputy_id
            WHERE o.kind='review_alert' AND o.delivered_at IS NULL AND o.available_at<=now() AND o.progress->>'digest'='true'
            ORDER BY o.id LIMIT 200 FOR UPDATE OF o SKIP LOCKED`)).rows;
          const reports=batch.filter(entry=>entry.report);
          if(reports.length) await privateNotice(config.OWNER_ID,'📋 За час на проверку: '+reports.length+'\n'+
            [...reports.slice(0,20).map(r=>`#${short(r.report)} · ${r.nickname}`),
              ...(reports.length>20?[`Ещё ${reports.length-20} в кабинете`]:[])].join('\n'),cabinetButton(config.PUBLIC_URL,'Открыть очередь','review'));
          await db.query('UPDATE outbox SET delivered_at=now(),last_error=NULL,delivery_result=$2 WHERE id=ANY($1::bigint[])',
            [batch.map(entry=>entry.id),deliveryResult]);
        } else {
          const row = (await db.query(reportSelect + " WHERE r.id=$1 AND r.version=$2 AND r.status='submitted' AND (r.review_after IS NULL OR r.review_after<=now())",[data.id,data.version])).rows[0];
          if (row) await privateNotice(config.OWNER_ID,`📋 Отчёт на проверке · #${short(data.id)}\n${row.nickname} · ${rates[row.kind as Kind].label} стройка`,
            cabinetButton(config.PUBLIC_URL,'Проверить отчёт','reports',data.id));
        }
      } else if(event.kind==='report_overdue') {
        const current=(await db.query(`SELECT 1 FROM reports r JOIN deputies d ON d.telegram_id=r.deputy_id
          WHERE r.id=$1 AND r.version=$2 AND r.status=$3 AND ($3='submitted' OR (NOT d.blocked AND d.removed_at IS NULL))
          AND ($4::timestamptz IS NULL AND (r.review_after IS NULL OR r.review_after<=now()) OR r.review_after=$4 AND r.review_after<=now())`,[data.id,data.version,data.status,data.deferUntil??null])).rowCount;
        if(current) await privateNotice(data.deputy,data.status==='submitted'?(data.deferUntil?`⏰ Отложенный отчёт #${short(data.id)} вернулся в очередь.`:`⏰ Отчёт #${short(data.id)} всё ещё ждёт проверки.`):
          `⏰ Отчёт #${short(data.id)} ждёт ваших исправлений.`,cabinetButton(config.PUBLIC_URL,'Открыть отчёт','reports',data.id));
      } else if(event.kind==='support_request') {
        const request=(await db.query(`SELECT sr.author_name,sr.screen,t.amount,t.account,t.proof_file_id FROM support_requests sr
          LEFT JOIN transfers t ON t.id=sr.transfer_id WHERE sr.id=$1 AND sr.closed_at IS NULL`,[data.id])).rows[0];
        if(request) {
          const button=cabinetButton(config.PUBLIC_URL,'Открыть обращение','support');
          const url=new URL(button.web_app.url);
          url.searchParams.set('ticket',data.id);
          const message=request.amount
            ? `💳 ${request.author_name} не получил перевод.\nСумма: ${format(request.amount)}\nСчёт: ${request.account}${request.proof_file_id?'\nСкриншот перевода есть в обращении.':''}`
            : `🛠 Новое обращение #${short(data.id)}\n${request.author_name} · ${request.screen}`;
          await privateNotice(config.OWNER_ID,message,{...button,web_app:{url:url.href}});
        }
      } else if(event.kind==='team_inactivity') {
        const prefs=readInactivitySettings(settings.operations);
        if(!event.data.automatic||prefs.enabled) {
          const [member]=await listInactiveMembers(db,prefs,new Date(),data.deputy);
          if(member?.since===data.since) {
            await privateNotice(data.deputy,`🏗 Давно не было отчётов о стройке · дней без отчёта: ${member.days}.\n\nЕсли уже завершили стройку, приложите два скриншота с /time. Если пока не можете брать стройки, сообщите владельцу.`,
              cabinetButton(config.PUBLIC_URL,'Подать отчёт','construction'));
          }
        }
      } else if(event.kind==='training_menu') {
        const row=(await db.query(`SELECT t.id,t.step,t.completed_at,d.reviewer FROM deputy_training t
          JOIN deputies d ON d.telegram_id=t.deputy_id WHERE d.telegram_id=$1 AND NOT d.blocked AND d.removed_at IS NULL`,
        [data.deputy])).rows[0];
        const phase=row?.completed_at?'completed':row?.step>0?'started':'assigned';
        if(row?.id===data.assignment&&phase===data.phase) {
          const menu=replyMenu(config.PUBLIC_URL,'deputy',false,{training:row.completed_at?undefined:row,reviewer:row.reviewer});
          const text=phase==='completed'?'✅ Обучение пройдено. Меню обновлено.':phase==='started'
            ?'🎓 Прогресс обучения сохранён. Продолжить можно кнопкой под полем ввода.'
            :'🎓 Вам назначено обучение по отчётам. Откройте его кнопкой под полем ввода.';
          try {
            await send('sendMessage',{chat_id:data.deputy,...menu,text});
            deliveryResult='sent';
          } catch(error) {
            if(!(error instanceof TelegramError)||![400,403].includes(error.apiCode))throw error;
            deliveryResult='unreachable';
          }
        }
      } else if(event.kind==='team_notice') {
        if((await db.query('SELECT 1 FROM deputies WHERE telegram_id=$1 AND NOT blocked AND removed_at IS NULL',[data.deputy])).rowCount) {
          await privateNotice(data.deputy,data.text);
        }
      } else if(event.kind==='contest_deadline') {
        const contest=(await db.query('SELECT settings FROM contests WHERE id=$1 AND ends_at>now() AND finalized_at IS NULL',[data.id])).rows[0];
        if(contest && settings.group_id && settings.stats_topic && settings.stats_topic!==1) {
          await send('sendMessage',{...target(settings.group_id,settings.stats_topic),
            text:`⏰ До окончания конкурса «${contest.settings?.title??'Конкурс строителей'}» осталось ${data.hours==='1'?'около часа':'меньше суток'}.`});
          deliveryResult='sent';
        }
      } else if (event.kind === 'report_cleanup') {
        const keys = [data.chat,Number(data.topic),data.author,data.before];
        const prompts = await db.query(`SELECT message_id,created_at > now() - interval '47 hours' AS recent
          FROM telegram_report_prompts WHERE chat_id=$1 AND topic_id=$2 AND author_id=$3 AND created_at<=$4
          ORDER BY message_id`, keys);
        for (const prompt of prompts.rows) {
          if (!prompt.recent) continue;
          try { await send('deleteMessage',{chat_id:data.chat,message_id:prompt.message_id}); }
          catch (error) { if (!(error instanceof TelegramError) || ![400,403].includes(error.apiCode)) throw error; }
        }
        await db.query(`DELETE FROM telegram_report_prompts
          WHERE chat_id=$1 AND topic_id=$2 AND author_id=$3 AND created_at<=$4`, keys);
      } else if(event.kind==='application') {
        const row=(await db.query('SELECT * FROM applications WHERE id=$1',[data.id])).rows[0];
        if(row?.status==='pending') {
          const answers=(row.answers as {question:string;answer:string}[]).map(item=>item.question+' — '+item.answer).join('\n');
          await send('sendMessage',{chat_id:data.owner,text:`👤 Заявка на заместителя\nНик: ${row.nickname}\nTelegram ID: ${row.telegram_id}\nОпыт: ${row.experience}\nАктивность: ${row.availability}${answers?'\n'+answers:''}`,reply_markup:{inline_keyboard:[[{text:'Принять',callback_data:'application:yes:'+row.id},{text:'Отклонить',callback_data:'application:no:'+row.id}]]}});
        }
      } else if(event.kind==='personal' || event.kind==='cooldown') {
        let allowed=true;
        if (event.kind==='cooldown' || data.invite) {
          allowed=Boolean((await db.query(`SELECT 1 FROM deputies
            WHERE telegram_id=$1 AND NOT blocked AND removed_at IS NULL AND (NOT $2::boolean OR remind_cooldown)`,
          [data.deputy,event.kind==='cooldown'])).rowCount);
        }
        const preferences=operationSettings.parse(settings.operations);
        if(allowed && data.invite && preferences.oneUseInvite && settings.group_id && !event.progress?.invite) {
          try {
            const result=await send<{invite_link:string}>('createChatInviteLink',{chat_id:settings.group_id,
              name:'Заявка '+data.deputy,member_limit:1,expire_date:Math.floor(Date.now()/1000)+86400});
            await db.query('UPDATE outbox SET progress=$2 WHERE id=$1',[event.id,{invite:result.invite_link}]);
            return true;
          } catch(error) {
            if(!(error instanceof TelegramError) || ![400,403].includes(error.apiCode)) throw error;
          }
        }
        const savedInvite=settings.group_invite_url ?? config.GROUP_INVITE_URL;
        const invite=data.invite && ((preferences.oneUseInvite && event.progress?.invite) || savedInvite);
        const button = invite ? {text:'Вступить в группу компании',url:invite}
          : data.id ? cabinetButton(config.PUBLIC_URL,'Открыть отчёт','reports',data.id) : undefined;
        const text=data.invite && preferences.onboarding ? data.text+'\n\n'+preferences.onboarding : data.text;
        if (allowed) {
          await privateNotice(data.deputy,text,button);
          if(data.invite && preferences.oneUseInvite && !invite && deliveryResult==='sent') deliveryResult='invite_failed';
        }
      } else if(event.kind==='transfer') {
        const text=`💳 Перевод подтверждён: ${format(data.amount)}\nНомер: #${short(data.id)}`;
        if(settings.group_id && !event.progress?.album) {
          const person=(await db.query('SELECT nickname FROM deputies WHERE telegram_id=$1',[data.deputy])).rows[0];
          await send(data.proof?'sendPhoto':'sendMessage',{...target(settings.group_id,settings.payments_topic),...(data.proof?{photo:data.proof,caption:text+'\n'+person.nickname}:{text:text+'\n'+person.nickname})});
          await db.query(`UPDATE outbox SET progress='{"album":true}' WHERE id=$1`,[event.id]);return true;
        }
        await privateNotice(data.deputy,text,missingTransferButton(config.PUBLIC_URL,data.id));
      } else if (event.kind === 'decision' || event.kind === 'payout') {
        const row=(await db.query(reportSelect+' WHERE r.id=$1',[data.id])).rows[0];
        if(!row || (event.kind==='decision' && (row.status!==data.decision || (data.version && row.version!==Number(data.version)))) ||
          (event.kind==='payout' && (!row.premium || (data.step==='pay'?!row.paid_at:!row.authorized_at)))) {
          await complete();return true;
        }
        const contestInfo = event.kind==='decision' && data.decision==='approved' && row.contest_entry
          ? '\nБаллы конкурса: '+(row.contest_verified?(row.kind==='high'?'+2':'+1'):'0 · /time не подтверждён') : '';
        if(row.telegram_message && row.telegram_chat) {
            const status=reportStatus(row.status);
            const tariffs=await effectiveRates(db);
            const rate=tariffs[row.kind as Kind];
            const balance=await deputyReportBalance(db,row.deputy_id,tariffs);
            const text=`Отчёт #${short(row.id)}\n1. Nick_Name: ${row.nickname}\n2. Банковский счёт: ${row.account}\n3. Стройка: ${rate.label}\n4. Сумма за стройку: ${format(row.premium??row.quoted_rates?.premium??rate.premium)}\n5. Общая сумма: ${format(balance.total)}\n   На проверке: ${format(balance.pending)} · К выплате: ${format(balance.owed)}\n6. Окончание КД: ${row.cooldown??'—'}\n\nСтатус: ${status}\n${row.review_note||''}${row.premium?'\nДоход: '+format(row.revenue)+'\nАренда: '+format(row.rent)+'\nЧистая прибыль владельца: '+format(Number(row.revenue)-Number(row.rent)-Number(row.premium))+'\nВыплачено по отчёту: '+format(row.paid_amount??0):''}`;
            try {await send('editMessageText',{chat_id:row.telegram_chat,message_id:row.telegram_message,text,reply_markup:{inline_keyboard:row.status==='submitted'?reviewKeyboard(row.id,row.version,row.contest_entry):[]}});}catch(error){if(!(error instanceof TelegramError)||error.apiCode!==400)throw error;}
        }
        const message = event.kind === 'decision'
          ? `${data.decision==='submitted'?'Одобрение отменено':decisions[data.decision as keyof typeof decisions]} · #${short(data.id)}${data.note ? '\n' + data.note : ''}`
          : `${data.step === 'pay' ? 'Выплата подтверждена' : 'Выплата разрешена'} · #${short(data.id)} · ${format(data.amount)}`;
        if (event.kind === 'payout' && settings.group_id && !event.progress?.album) {
          const deputy = (await db.query('SELECT nickname FROM deputies WHERE telegram_id=$1', [data.deputy])).rows[0];
          await send('sendMessage', { ...target(settings.group_id, settings.payments_topic), text: message + '\n' + deputy.nickname });
          await db.query("UPDATE outbox SET progress='{\"album\":true}',last_error=NULL WHERE id=$1", [event.id]);
          return true;
        }
        const button=event.kind==='payout'&&data.step==='pay'
          ? missingTransferButton(config.PUBLIC_URL,data.id)
          : cabinetButton(config.PUBLIC_URL,data.decision==='revision'?'Открыть доработку':'Открыть отчёт','reports',data.id);
        await privateNotice(data.deputy,message+contestInfo,button);
      } else if (event.kind === 'contest_started' && settings.group_id) {
        const text = await contestAnnouncement(db,data.id,settings.timezone);
        if (text) {
          await send('sendMessage',{...target(settings.group_id,settings.stats_topic),
            text,...await groupBotButton(send,'Таблица конкурса','contest')});
          deliveryResult='sent';
        }
      } else if(event.kind==='contest_results' && settings.group_id) {
        const board=await contestBoard(db,config.OWNER_ID,data.id);
        const leaders=board.standings.slice(0,20).map(row=>`${row.place}. ${row.nickname} · ${row.points} б.${row.prize?' · '+format(row.prize):''}`);
        const brigades=board.brigades.slice(0,10).map(row=>`${row.name} · ${row.points} б.`);
        await send('sendMessage',{...target(settings.group_id,settings.stats_topic),text:[
          '🏆 Итоги конкурса «'+board.contest?.settings.title+'»',...leaders,
          ...(leaders.length?[]:['В зачёте нет строек.']),...(brigades.length?['\nБригады',...brigades]:[]),
        ].join('\n'),...await groupBotButton(send,'Открыть таблицу','contest')});
        deliveryResult='sent';
      } else if (event.kind === 'stats' && settings.group_id) {
        const leaders=Number(data.days)===7?(await db.query(`SELECT d.nickname,count(*)::int AS count FROM reports r JOIN deputies d ON d.telegram_id=r.deputy_id
          WHERE r.status='approved' AND (r.approved_at AT TIME ZONE $3)::date >= $1::date - $2::int AND (r.approved_at AT TIME ZONE $3)::date < $1::date
          GROUP BY d.telegram_id ORDER BY count DESC,d.nickname LIMIT 3`,[data.day,data.days,data.timezone])).rows:[];
        const ranking=leaders.length?'\n\n🏆 Лучшие заместители\n'+leaders.map((r,i)=>`${i+1}. ${r.nickname} — ${r.count} строек`).join('\n'):'';
        const row = (await db.query(summarySql() + `WHERE (r.approved_at AT TIME ZONE $3)::date >= $1::date - $2::int
          AND (r.approved_at AT TIME ZONE $3)::date < $1::date`, [data.day,data.days,data.timezone])).rows[0];
        await send('sendMessage', { ...target(settings.group_id, settings.stats_topic), text:
          `${Number(data.days) === 7 ? 'Еженедельная' : 'Ежедневная'} сводка · до ${data.day}\nВысокие: ${row.high} · Средние: ${row.medium}\nОборот: ${format(row.revenue)}\nАренда: ${format(row.rent)}\nПремии: ${format(row.accrued)}\nЧистая прибыль: ${format(row.profit)}${ranking}` });
      }
      await complete();
    } catch (error) {
      const after = error instanceof TelegramError ? error.retryAfter ?? 0 : 0;
      const seconds = Math.max(after, Math.min(3600, 5 * 2 ** Math.min(10,event.attempts)));
      await db.query(`UPDATE outbox SET attempts=attempts+1,available_at=now()+$2*interval '1 second',last_error=$3 WHERE id=$1`,
        [event.id, seconds, error instanceof TelegramError ? 'Telegram ' + error.apiCode : 'delivery failed']);
    }
    return true;
  });
}

export function startBot(pool: Pool, config: Config) {
  const send = telegramApi(config.BOT_TOKEN);
  const screenshots=telegramScreenshots(config.BOT_TOKEN);
  let stop = false;
  async function poll() {
    while (!stop) {
      const connection = await pool.connect().catch(() => null);
      if (connection) {
        let discard = false;
        try {
          const lock = (await connection.query('SELECT pg_try_advisory_lock(12800302) AS acquired')).rows[0].acquired;
          if (lock) {
            await send('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Кабинет', web_app: { url: config.PUBLIC_URL } } });
            await send('setMyCommands', { commands: [{ command: 'start', description: 'Открыть кабинет' }, { command: 'help', description: 'Подать отчёт или открыть раздел' }, {command:'reports',description:'Мои отчёты'}, { command: 'id', description: 'Узнать Telegram ID' }, { command:'contest',description:'Открыть конкурс команды' }, {command:'activity',description:'Запуски бота по пользователям'},{command:'debt',description:'Мои начисления к выплате'},{command:'totals',description:'Итоги компании'},{ command: 'setup', description: 'Подключить группу компании' }, { command:'chats',description:'Проверить и дополнить темы группы' }, { command:'topics',description:'Проверить и дополнить темы группы' }] });
            if (config.TELEGRAM_WEBHOOK) {
              await send('setWebhook', { url:new URL('/telegram/webhook',config.PUBLIC_URL).href,
              secret_token:webhookSecret(config.BOT_TOKEN), allowed_updates:['message','callback_query','chat_member'], max_connections:1 });
              console.log('Telegram webhook registered');
              return;
            }
            await send('deleteWebhook', {drop_pending_updates:false});
            let cursor = Number((await connection.query('SELECT next_update FROM bot_state')).rows[0].next_update);
            while (!stop) {
              await connection.query('SELECT 1');
              const updates = await send<Update[]>('getUpdates', { offset: cursor, timeout: 25, allowed_updates: ['message','callback_query','chat_member'] });
              for (const update of updates) {
                try { await handleUpdate(pool, send, config, update, screenshots.download); } catch (error) {
                  if (!(error instanceof TelegramError) || ![400,403].includes(error.apiCode)) throw error;
                }
                cursor = update.update_id + 1;
                await connection.query('UPDATE bot_state SET next_update=$1', [cursor]);
              }
            }
          }
        } catch (error) {
          discard = true;
          console.error('Telegram updates unavailable', error instanceof TelegramError ? error.apiCode : '');
        } finally {
          if (!discard) await connection.query('SELECT pg_advisory_unlock(12800302)').catch(() => { discard = true; });
          connection.release(discard);
        }
      }
      if (!stop) await delay(5000);
    }
  }
  async function outbox() {
    let nextSchedule = 0;
    while (!stop) {
      try {
        if (Date.now() >= nextSchedule) {
          await scheduleStats(pool);
          await scheduleOperations(pool,config.OWNER_ID);
          nextSchedule = Date.now() + 30_000;
        }
        if (!(await deliverNext(pool, send, config))) await delay(2000);
      } catch {
        console.error('Bot delivery worker unavailable');
        await delay(5000);
      }
    }
  }
  const tasks = Promise.all([poll(),outbox()]);
  return async () => { stop = true; await tasks; };
}
