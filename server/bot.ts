import { ensureTopics } from './topics.js';
import { chatFlow } from './chat.js';
import type { Pool } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Problem } from './auth.js';
import type { Config } from './config.js';
import { actorFor, audit, company, decisions, deputyDebt, enqueue, rates, reportSelect, review, summarySql, transaction, type Image, type Kind, type TelegramPhoto } from './domain.js';
import { collectGroupReport, reportForm } from './group-reports.js';

type Payload = Record<string, unknown> | FormData;
export type TelegramCall = <T>(method: string, payload: Payload) => Promise<T>;
type Chat = { id: number; type: string };
export type Update = {
  update_id: number;
  message?: {
    from?: { id: number }; chat: Chat; text?: string; caption?: string;
    message_thread_id?: number; message_id?: number; media_group_id?: string;
    photo?: { file_id: string; file_unique_id: string }[];
  };
  callback_query?: { id: string; from: { id: number }; data?: string; message?: { chat: Chat; message_id: number; text?: string } };
};
type Outbox = { id: string; kind: string; data: Record<string, string>; progress: { album?: boolean } | null; attempts: number };
const format = (n: unknown) => Number(n).toLocaleString('ru-RU') + ' ₽';
const reportStatus = (status:string) => ({submitted:'На проверке',approved:'Принят и учтён в прибыли',rejected:'Отклонён',revision:'На доработке',active:'Черновик'} as Record<string,string>)[status] ?? status;
const short = (id: string) => id.slice(0,8).toUpperCase();
const target = (chat: string | number, topic?: number | null) => ({
  chat_id: chat, ...(topic && topic !== 1 ? { message_thread_id: topic } : {}),
});
const callbackDecisions = { a: 'approved', r: 'rejected', v: 'revision' } as const;

export class TelegramError extends Error {
  constructor(public apiCode: number, public retryAfter?: number) { super('Telegram request failed'); }
}
export function telegramApi(token: string): TelegramCall {
  return async <T>(method: string, payload: Payload) => {
    const isForm = payload instanceof FormData;
    // Keep Bot API URLs out of error logs because the token is part of the path.
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: isForm ? undefined : { 'Content-Type': 'application/json' },
      body: isForm ? payload : JSON.stringify(payload), signal: AbortSignal.timeout(40_000),
    });
    const data = await response.json() as { ok: boolean; result: T; error_code?: number; parameters?: { retry_after?: number } };
    if (!data.ok) throw new TelegramError(data.error_code ?? response.status, data.parameters?.retry_after);
    return data.result;
  };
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

function cabinetButton(publicUrl: string, label: string, view?: string) {
  const url = new URL(publicUrl);
  if (view === 'construction') url.searchParams.set('flow','construction');
  else if (view) url.searchParams.set('view',view);
  return { text:label, web_app:{url:url.href} };
}

async function sendOwnerFinance(pool:Pool,send:TelegramCall,owner:string) {
  const row=(await pool.query(summarySql())).rows[0];
  await send('sendMessage',{chat_id:owner,text:`💰 Доходы компании · за всё время\n\nОдобрено строек: ${row.total}\nДоход: ${format(row.revenue)}\nАренда: ${format(row.rent)}\nНачислено премий: ${format(row.accrued)}\n\nВаша чистая прибыль: ${format(row.profit)}\nВыплачено замам: ${format(row.paid)}\nОсталось выплатить: ${format(Number(row.accrued)-Number(row.paid))}\n\nУчитываются только одобренные отчёты. Выплата не списывает прибыль повторно.`});
}

export async function handleUpdate(pool: Pool, send: TelegramCall, config: Pick<Config,'OWNER_ID'|'PUBLIC_URL'>, update: Update) {
  if(update.callback_query?.data==='finance:summary') {
    const cb=update.callback_query;
    if(String(cb.from.id)!==config.OWNER_ID || cb.message?.chat.type!=='private') {
      await send('answerCallbackQuery',{callback_query_id:cb.id,text:'Доступно владельцу в личном чате.',show_alert:true});return;
    }
    await send('answerCallbackQuery',{callback_query_id:cb.id});await sendOwnerFinance(pool,send,config.OWNER_ID);return;
  }
  if (await chatFlow(pool,send,config.OWNER_ID,update)) return;
  const button = update.callback_query;
  if (button) {
    const match = /^(a|r|v):([\da-f-]{36}):(\d{1,7})$/i.exec(button.data ?? '');
    const settings = await company(pool);
    if (!match || String(button.from.id) !== config.OWNER_ID || !button.message || String(button.message.chat.id) !== settings.group_id) {
      await send('answerCallbackQuery', { callback_query_id: button.id, text: 'Действие доступно владельцу в группе компании.', show_alert: true });
      return;
    }
    await pool.query('UPDATE reports SET telegram_chat=$2,telegram_message=$3 WHERE id=$1 AND telegram_message IS NULL',[match[2],String(button.message.chat.id),button.message.message_id]);
    const decision = callbackDecisions[match[1] as keyof typeof callbackDecisions];
    const note = decision === 'revision' ? 'Проверьте отчёт и отправьте его повторно.' : '';
    let answer: string;
    try {
      answer = await transaction(pool, db => review(db, { id: config.OWNER_ID, name: '', role: 'owner' }, match[2], Number(match[3]), decision, note));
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
  if(['/темы','/topics'].includes(command) && String(msg.from.id)===config.OWNER_ID) {
    try {await ensureTopics(pool,send,config.OWNER_ID);await send('sendMessage',{...destination,text:'Темы готовы: отчёты, выплаты и сводки отправляются в свои разделы. Уже назначенные темы сохранены.'});}
    catch(error) {if(!(error instanceof Problem))throw error;await send('sendMessage',{...destination,text:error.message});}
    return;
  }
  if(['/прибыль','/profit'].includes(command) && msg.chat.type==='private' && String(msg.from.id)===config.OWNER_ID) {
    await sendOwnerFinance(pool,send,config.OWNER_ID);return;
  }
  if (group && reportCommand) {
    const profile=(await pool.query('SELECT nickname,account FROM deputies WHERE telegram_id=$1 AND NOT blocked AND removed_at IS NULL',[String(msg.from.id)])).rows[0];
    const template=profile?reportForm.replace('ваш игровой ник',()=>profile.nickname).replace('Банковский счёт: ___',()=> 'Банковский счёт: '+(profile.account||'___')):reportForm;
    const prompt = await send<{message_id?:number}>('sendMessage', { ...destination, text: template,
      reply_markup: { inline_keyboard: [[{ text:'Открыть форму в боте', url:'https://t.me/BlackConstructionManagerBot?start=report' }]] },
    });
    const ids = [msg.message_id,prompt?.message_id].filter((id):id is number=>typeof id==='number' && id>0);
    await rememberReportPrompts(pool,String(msg.chat.id),topic,msg.from.id,ids);
    return;
  }
  if (group && msg.message_id && !command.startsWith('/')) {
    const photo = msg.photo?.at(-1);
    const reply = await collectGroupReport(pool,config.OWNER_ID,{
      chat:String(msg.chat.id), topic,
      sender:msg.from.id,messageId:msg.message_id,text:msg.caption ?? msg.text,albumId:msg.media_group_id,
      photo:photo && {fileId:photo.file_id,uniqueId:photo.file_unique_id},
    });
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
    let role;
    try {
      role = (await actorFor(pool,{id:String(msg.from.id),name:''},config.OWNER_ID)).role;
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      await send('sendMessage',{...destination,text:`🏗 BLACK CONSTRUCTION\n\n${error.message}\nВаш Telegram ID: ${msg.from.id}`});
      return;
    }
    if (reportLink && role === 'deputy') {
      await send('sendMessage', { ...destination, text:'Закончили стройку? Откройте форму и приложите два скриншота.',
        reply_markup:{inline_keyboard:[[button('📝 Подать отчёт','construction')]]},
      });
      return;
    }
    const owner = role === 'owner';
    await send('sendMessage',{
      ...destination, text:'🏗 BLACK CONSTRUCTION\nСтроительная компания Kristvave\n\n' +
        (owner ? 'Проверьте отчёты, посмотрите прибыль или откройте суммы к выплате. Чистая прибыль учитывает аренду и премии: высокая — 400 000 ₽, средняя — 150 000 ₽.\n\n/темы — создать отдельные темы для отчётов, выплат и сводок.'
          : 'Подайте отчёт или проверьте свои начисления. Команда /отчёт тоже открывает форму.'),
      reply_markup:{inline_keyboard:[
        [button('📊 Открыть кабинет')],
        ...(owner ? [[{text:'💰 Сколько я заработал',callback_data:'finance:summary'}]] : []),
        [{text:'❓ Инструкция',callback_data:'guide:report'},{text:'💰 Условия выплат',callback_data:'guide:pay'}],
        ...(owner ? [[button('👤 Заявки на заместителя','team')]] : [[{text:'📝 Отчёт в чате',callback_data:'report:new'},button('👤 Мой профиль','profile')]]),
        owner ? [button('📋 Проверить отчёты','review'),button('💳 Выплаты','payments')]
          : [button('📝 Подать отчёт','construction'),button('💳 Мои выплаты','payments')],
        owner ? [button('👥 Команда','team'),button('⚙️ Настройки','settings')]
          : [button('📋 Мои отчёты','reports')],
      ]},
    });
  }
}

export async function scheduleStats(pool: Pool, now = new Date()) {
  await transaction(pool, async db => {
    const due=await db.query('SELECT * FROM cooldown_reminders WHERE due_at<=$1 AND delivered_at IS NULL FOR UPDATE',[now]);
    for(const reminder of due.rows) {
      await enqueue(db,`cooldown:${reminder.report_id}:${new Date(reminder.due_at).toISOString()}`,'cooldown',{deputy:reminder.deputy_id,text:`⏰ КД по отчёту #${short(reminder.report_id)} закончился.`});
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

export async function deliverNext(pool: Pool, send: TelegramCall) {
  const pending=(await pool.query(`SELECT kind FROM outbox WHERE delivered_at IS NULL AND available_at<=now() ORDER BY id LIMIT 1`)).rows[0];
  if(pending && ['stats','payout','transfer','report'].includes(pending.kind)) {
    const settings=await company(pool);
    const topic=pending.kind==='stats'?settings.stats_topic:pending.kind==='report'?settings.reports_topic:settings.payments_topic;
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
    const topicField=event.kind==='stats'?'stats_topic':['payout','transfer'].includes(event.kind)?'payments_topic':event.kind==='report'?'reports_topic':null;
    if(topicField && settings.group_id && (!settings[topicField] || settings[topicField]===1)) {
      await db.query("UPDATE outbox SET available_at=now()+interval '5 minutes',last_error='Назначьте тему или выдайте боту право управления темами' WHERE id=$1",[event.id]);
      return true;
    }
    const complete = () => db.query('UPDATE outbox SET delivered_at=now(),last_error=NULL WHERE id=$1', [event.id]);
    try {
      if (event.kind === 'report') {
        const row = (await db.query(reportSelect + ' WHERE r.id=$1 FOR SHARE OF r', [data.id])).rows[0];
        if (!row || row.version !== Number(data.version)) { await complete(); return true; }
        if (!settings.group_id) {
          await db.query("UPDATE outbox SET available_at=now()+interval '1 minute' WHERE id=$1", [event.id]);
          return true;
        }
        const chat = target(settings.group_id, settings.reports_topic);
        const attached = data.sourceChat === settings.group_id &&
          Number(data.sourceTopic) === (settings.reports_topic ?? 0) && Number.isSafeInteger(Number(data.sourceMessage));
        if (!attached && !event.progress?.album) {
          const images = (await db.query("SELECT stage,bytes,mime,telegram_file_id FROM evidence WHERE report_id=$1 ORDER BY stage DESC", [data.id])).rows;
          if (images.length !== 2) throw new Error('incomplete evidence');
          const form = new FormData();
          Object.entries(chat).forEach(([key,value]) => form.set(key, String(value)));
          form.set('media', JSON.stringify(images.map(image => ({ type: 'photo', media: image.telegram_file_id ?? ('attach://' + image.stage),
            caption: `#${short(data.id)} · Скриншот ${image.stage === 'start' ? '1' : '2'}` }))));
          for (const image of images) {
            if (!image.telegram_file_id) form.set(image.stage, new Blob([new Uint8Array(image.bytes)], { type: image.mime }), image.stage + '.jpg');
          }
          await send('sendMediaGroup', form);
          await db.query("UPDATE outbox SET progress='{\"album\":true}',last_error=NULL WHERE id=$1", [event.id]);
          return true;
        }
        const time = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: settings.timezone });
        const rate = rates[row.kind as Kind];
        const owed = format(await deputyDebt(db,row.deputy_id));
        const description = [
          `Отчёт #${short(data.id)}`,
          `1. Nick_Name: ${row.nickname}`,
          `2. Банковский счёт: ${row.account}`,
          `3. Стройка: ${rate.label}`,
          `4. Сумма за стройку: ${format(rate.premium)}`,
          `5. Общая сумма: ${owed}`,
          row.cooldown ? `6. Окончание КД: ${row.cooldown}` : `6. Завершение: ${time.format(row.ended_at)}`,
          ...(row.comment ? ['Комментарий: ' + row.comment] : []),
          ...(row.premium ? ['Доход: '+format(row.revenue),'Аренда: '+format(row.rent),'Чистая прибыль владельца: '+format(Number(row.revenue)-Number(row.rent)-Number(row.premium))] : []),
        ].join('\n');
        const published = await send<{message_id:number}>(row.telegram_message && row.telegram_chat===settings.group_id ? 'editMessageText':'sendMessage', { ...chat, ...(row.telegram_message && row.telegram_chat===settings.group_id ? {message_id:row.telegram_message}:{}), text: description+'\n\nСтатус: '+reportStatus(row.status)+(row.review_note?'\n'+row.review_note:''),
          ...(attached && !row.telegram_message ? { reply_parameters: {message_id:Number(data.sourceMessage),allow_sending_without_reply:true} } : {}),
          ...(row.status === 'submitted' ? { reply_markup: { inline_keyboard: [[
          { text: 'Принять', callback_data: `a:${data.id}:${data.version}` },
          { text: 'Отклонить', callback_data: `r:${data.id}:${data.version}` },
          { text: 'На доработку', callback_data: `v:${data.id}:${data.version}` },
        ]] } } : {}) });
        if(published?.message_id) await db.query('UPDATE reports SET telegram_chat=$2,telegram_message=$3 WHERE id=$1',[data.id,settings.group_id,published.message_id]);
        const before = new Date(row.submitted_at).toISOString();
        const topic = settings.reports_topic ?? 0;
        const prompts = await db.query(`SELECT 1 FROM telegram_report_prompts
          WHERE chat_id=$1 AND topic_id=$2 AND author_id=$3 AND created_at<=$4 LIMIT 1`,
          [settings.group_id,topic,row.deputy_id,before]);
        if (prompts.rowCount) await enqueue(db,`cleanup:${data.id}:${data.version}`,'report_cleanup',{
          chat:settings.group_id,topic,author:row.deputy_id,before,
        });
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
        if(row?.status==='pending') await send('sendMessage',{chat_id:data.owner,text:`👤 Заявка на заместителя\nНик: ${row.nickname}\nTelegram ID: ${row.telegram_id}\nОпыт: ${row.experience}\nАктивность: ${row.availability}`,reply_markup:{inline_keyboard:[[{text:'Принять',callback_data:'application:yes:'+row.id},{text:'Отклонить',callback_data:'application:no:'+row.id}]]}});
      } else if(event.kind==='personal' || event.kind==='cooldown') {
        let allowed=true;
        if(event.kind==='cooldown') allowed=Boolean((await db.query('SELECT 1 FROM deputies WHERE telegram_id=$1 AND remind_cooldown AND NOT blocked AND removed_at IS NULL',[data.deputy])).rowCount);
        if(allowed) try {await send('sendMessage',{chat_id:data.deputy,text:data.text});} catch(error) {if(!(error instanceof TelegramError) || ![400,403].includes(error.apiCode)) throw error;}
      } else if(event.kind==='transfer') {
        const text=`💳 Перевод подтверждён: ${format(data.amount)}\nНомер: #${short(data.id)}`;
        if(settings.group_id && !event.progress?.album) {
          const person=(await db.query('SELECT nickname FROM deputies WHERE telegram_id=$1',[data.deputy])).rows[0];
          await send(data.proof?'sendPhoto':'sendMessage',{...target(settings.group_id,settings.payments_topic),...(data.proof?{photo:data.proof,caption:text+'\n'+person.nickname}:{text:text+'\n'+person.nickname})});
          await db.query(`UPDATE outbox SET progress='{"album":true}' WHERE id=$1`,[event.id]);return true;
        }
        try {await send('sendMessage',{chat_id:data.deputy,text});} catch(error) {if(!(error instanceof TelegramError)||![400,403].includes(error.apiCode)) throw error;}
      } else if (event.kind === 'decision' || event.kind === 'payout') {
        if(event.kind==='decision' || event.kind==='payout') {
          const row=(await db.query(reportSelect+' WHERE r.id=$1',[data.id])).rows[0];
          if(!row || (event.kind==='decision' && row.status!==data.decision) ||
            (event.kind==='payout' && (!row.premium || (data.step==='pay'?!row.paid_at:!row.authorized_at)))) {
            await complete();return true;
          }
          if(row?.telegram_message && row.telegram_chat) {
            const status=reportStatus(row.status);
            const text=`Отчёт #${short(row.id)}\n1. Nick_Name: ${row.nickname}\n2. Банковский счёт: ${row.account}\n3. Стройка: ${rates[row.kind as Kind].label}\n4. Сумма за стройку: ${format(rates[row.kind as Kind].premium)}\n5. Общая сумма: ${format(await deputyDebt(db,row.deputy_id))}\n6. Окончание КД: ${row.cooldown??'—'}\n\nСтатус: ${status}\n${row.review_note||''}${row.premium?'\nДоход: '+format(row.revenue)+'\nАренда: '+format(row.rent)+'\nЧистая прибыль владельца: '+format(Number(row.revenue)-Number(row.rent)-Number(row.premium))+'\nВыплачено по отчёту: '+format(row.paid_amount??0):''}`;
            try {await send('editMessageText',{chat_id:row.telegram_chat,message_id:row.telegram_message,text,reply_markup:{inline_keyboard:row.status==='submitted'?[[{text:'Принять',callback_data:`a:${row.id}:${row.version}`},{text:'Отклонить',callback_data:`r:${row.id}:${row.version}`},{text:'На доработку',callback_data:`v:${row.id}:${row.version}`}]]:[]}});}catch(error){if(!(error instanceof TelegramError)||error.apiCode!==400)throw error;}
          }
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
        try { await send('sendMessage', { chat_id: data.deputy, text: message }); }
        catch (error) { if (!(error instanceof TelegramError) || ![400,403].includes(error.apiCode)) throw error; }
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
  let stop = false;
  async function poll() {
    while (!stop) {
      const connection = await pool.connect().catch(() => null);
      if (connection) {
        let discard = false;
        try {
          const lock = (await connection.query('SELECT pg_try_advisory_lock(12800302) AS acquired')).rows[0].acquired;
          if (lock) {
            await send('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Открыть кабинет', web_app: { url: config.PUBLIC_URL } } });
            await send('setMyCommands', { commands: [{ command: 'start', description: 'Открыть кабинет' }, { command: 'help', description: 'Подать отчёт или открыть раздел' }, { command: 'id', description: 'Узнать Telegram ID' }, { command: 'setup', description: 'Подключить группу компании' }, { command:'topics',description:'Создать темы отчётов, выплат и сводок' }] });
            if (config.TELEGRAM_WEBHOOK) {
              await send('setWebhook', { url:new URL('/telegram/webhook',config.PUBLIC_URL).href,
                secret_token:webhookSecret(config.BOT_TOKEN), allowed_updates:['message','callback_query'], max_connections:1 });
              console.log('Telegram webhook registered');
              return;
            }
            await send('deleteWebhook', {drop_pending_updates:false});
            let cursor = Number((await connection.query('SELECT next_update FROM bot_state')).rows[0].next_update);
            while (!stop) {
              await connection.query('SELECT 1');
              const updates = await send<Update[]>('getUpdates', { offset: cursor, timeout: 25, allowed_updates: ['message','callback_query'] });
              for (const update of updates) {
                try { await handleUpdate(pool, send, config, update); } catch (error) {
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
          nextSchedule = Date.now() + 30_000;
        }
        if (!(await deliverNext(pool, send))) await delay(2000);
      } catch {
        console.error('Bot delivery worker unavailable');
        await delay(5000);
      }
    }
  }
  const tasks = Promise.all([poll(),outbox()]);
  return async () => { stop = true; await tasks; };
}
