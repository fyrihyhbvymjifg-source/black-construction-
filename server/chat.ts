import { prepareReportPhoto, reportAttachment, type DownloadScreenshot } from './telegram-evidence.js';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { Problem } from './auth.js';
import { actorFor, company, completedReport, cooldownPattern, enqueue, transaction, type Kind, type TelegramPhoto } from './domain.js';
import { effectiveRates } from './rates.js';
import { operationSettings } from './operations.js';
import { decideApplication } from './features.js';
import type { TelegramCall, Update } from './bot.js';
import { backToMenu, replyMenu, showBotScreen } from './bot-menu.js';

type Draft={nickname?:string;experience?:string;availability?:string;kind?:Kind;account?:string;cooldown?:string;photos?:TelegramPhoto[];requestId?:string;questions?:string[];answers?:string[];standardQuestions?:boolean};
const keyboard=(buttons:{text:string;callback_data:string}[][])=>({inline_keyboard:buttons});
const premium=(amount:number)=>amount.toLocaleString('ru-RU').replaceAll('\u00a0',' ')+' ₽';
export async function chatFlow(pool:Pool,send:TelegramCall,owner:string,publicUrl:string,update:Update,download?:DownloadScreenshot):Promise<boolean> {
  const cb=update.callback_query, msg=update.message;
  const user=cb?.from.id ?? msg?.from?.id;
  const chat=cb?.message?.chat ?? msg?.chat;
  if(!user || chat?.type!=='private') return false;
  const text=(msg?.text??'').trim();
  const cmd=text.split(/\s/)[0].split('@')[0].toLowerCase().replaceAll('ё','е');
  const action=cb?.data??({
    '/заявка':'apply','/статусзаявки':'guide:status','/каквступить':'guide:how','/условиявыплат':'guide:pay',
  } as Record<string,string>)[cmd]??'';
  if(action.startsWith('training:') || cmd==='/примеротчета') {
    const training:Record<string,{text:string;next?:string;label?:string}>={
      start:{text:'🧪 Учебный отчёт · 1/4\n\nРабочий журнал здесь не меняется. Начнём со средней стройки и учебного счёта DEMO-001.',next:'startPhotos',label:'Перейти к скриншотам'},
      startPhotos:{text:'🧪 Учебный отчёт · 2/4\n\nПервый снимок — момент взятия стройки в офисе. Введи /time в игре перед скриншотом. В этом примере используем учебный кадр.',next:'endPhotos',label:'Добавить учебный скрин начала'},
      endPhotos:{text:'🧪 Учебный отчёт · 3/4\n\nВторой снимок — завершение стройки. На нём тоже должно быть видно /time. Скриншоты должны быть разными.',next:'preview',label:'Добавить учебный скрин завершения'},
      preview:{text:'🧪 Учебный отчёт · 4/4\n\nСтройка: средняя\nСчёт: DEMO-001\nСкриншотов: 2\nКД: 18:30\n\nНа этом шаге проверь данные и оба фото.',next:'done',label:'Отправить учебный отчёт'},
      done:{text:'✅ Учебный отчёт готов. Можно открыть обычную форму, когда закончишь стройку.'},
    };
    const screen=training[action.slice(9)]??training.start;
    const example=new URL(publicUrl);
    example.searchParams.set('demo','1');
    example.searchParams.set('training','1');
    await showBotScreen(send,user,{text:screen.text,reply_markup:{inline_keyboard:[
      ...(screen.next?[[{text:screen.label!,callback_data:'training:'+screen.next}]]:[]),
      [{text:'Посмотреть два учебных кадра',web_app:{url:example.href}}],
      [backToMenu],
    ]}},cb);
    return true;
  }
  const applicant=action==='apply' || action.startsWith('application:');
  const reportStart=['/отчет','/report'].includes(cmd) || (cmd==='/start' && text.endsWith(' report')) || ['report:new','report:resume'].includes(action)||action.startsWith('report:restart:');
  if(['/help','/помощь'].includes(cmd) || action.startsWith('guide:')) {
    const rates=await effectiveRates(pool);
    const guides:Record<string,string>={
      how:'Как начать\n\n1. Подайте заявку: игровой ник, опыт и доступное время.\n2. Дождитесь решения владельца — уведомление придёт сюда.\n3. После принятия откройте /start: появятся кабинет и подача отчёта.\n\nСамостоятельно выбрать роль нельзя.',
      report:'Как подать отчёт\n\nПосле завершения стройки отправьте /отчёт. Выберите тип, укажите свой игровой счёт и время окончания КД, приложите два разных скриншота — взятия стройки в офисе и завершения. На обоих должно быть видно /time. Проверьте форму и нажмите «Отправить».\n\nМожно также отправить два фото и обычный текстовый отчёт в тему «Отчёты». Укажите банковский счёт, тип стройки или сумму по действующей ставке и время КД. До проверки данные можно исправить в Mini App. /отмена — закрыть текущую форму.',
      pay:`Премии заместителям\n\nВысокая стройка — ${premium(rates.high.premium)}.\nСредняя стройка — ${premium(rates.medium.premium)}.\n\nПремия начисляется только после одобрения. Перевод в игре подтверждается отдельно. Долг и историю выплат можно посмотреть в кабинете. Аренду оплачивает владелец, из вашей премии она не вычитается.`,
      home:'🏗 Строительная компания Kristvave\n\nЗдесь можно вступить в команду, подать отчёт и проверить выплаты. Начните с заявки, если вы ещё не заместитель. /start — вернуться в главное меню.',
    };
    let answer=guides[action.slice(6)]??guides.report;
    if(action==='guide:status') {
      const row=(await pool.query('SELECT status FROM applications WHERE telegram_id=$1 ORDER BY created_at DESC LIMIT 1',[String(user)])).rows[0];
      answer=row?({pending:'Ваша заявка у владельца. Решение придёт в этот чат.',accepted:'Заявка принята. Нажмите /start для входа в кабинет.',rejected:'Владелец отклонил заявку. Можно уточнить условия и подать новую.'} as Record<string,string>)[row.status]:'Вы ещё не подавали заявку.';
    }
    await showBotScreen(send,user,{text:answer,reply_markup:keyboard([
      [{text:'Как вступить',callback_data:'guide:how'},{text:'Как подать отчёт',callback_data:'guide:report'}],
      [{text:'Премии и выплаты',callback_data:'guide:pay'},{text:'Статус заявки',callback_data:'guide:status'}],
      [{text:'Учебный отчёт',callback_data:'training:start'}],[{text:'Подать заявку',callback_data:'apply'}],
      [backToMenu],
    ])},cb);return true;
  }
  const session=(await pool.query("SELECT * FROM chat_sessions WHERE telegram_id=$1 AND updated_at>now()-interval '24 hours'",[String(user)])).rows[0];
  let actor: Awaited<ReturnType<typeof actorFor>> | undefined;
  try { actor=await actorFor(pool,{id:String(user),name:''},owner); } catch(error) { if(!(error instanceof Problem)) throw error; }
  const unknownStart=cmd==='/start' && !actor;
  if(!unknownStart && !applicant && !reportStart && !action.startsWith('flow:') && !session) return false;
  if(cmd==='/start' && actor && !reportStart) return false;
  if(cb) await send('answerCallbackQuery',{callback_query_id:cb.id});
  try {
    await transaction(pool,async db=>{
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 847))',[String(user)]);
      if(!(await db.query('INSERT INTO chat_receipts(update_id) VALUES($1) ON CONFLICT DO NOTHING',[update.update_id])).rowCount) return;
      const say=async(message:string,buttons?:{text:string;callback_data:string}[][])=>{
        await send('sendMessage',{chat_id:user,text:message,...(buttons?{reply_markup:keyboard(buttons)}:{})});
      };
      const save=async(flow:string,step:string,data:Draft)=>db.query(`INSERT INTO chat_sessions(telegram_id,flow,step,data) VALUES($1,$2,$3,$4)
        ON CONFLICT(telegram_id) DO UPDATE SET flow=excluded.flow,step=excluded.step,data=excluded.data,updated_at=now()`,[String(user),flow,step,data]);
      const end=()=>db.query('DELETE FROM chat_sessions WHERE telegram_id=$1',[String(user)]);
      const currentDraft=async()=> (await db.query("SELECT * FROM chat_sessions WHERE telegram_id=$1 AND updated_at>now()-interval '24 hours' FOR UPDATE",[String(user)])).rows[0];
      const showReportDraft=async(d:Draft,step:string,nickname:string)=>{
        if(step==='kind') {
          const {rowCount:existing}=await db.query('SELECT 1 FROM reports WHERE deputy_id=$1 AND first_submitted_at IS NOT NULL LIMIT 1',[String(user)]);
          const rates=await effectiveRates(db);
          await say('📝 Отчёт о стройке\nВыбери тип завершённой стройки.',[
            [{text:'Высокая · премия '+premium(rates.high.premium),callback_data:'flow:high'}],
            [{text:'Средняя · премия '+premium(rates.medium.premium),callback_data:'flow:medium'}],
            ...(!existing?[[{text:'Пример первого отчёта',callback_data:'training:start'}]]:[]),
            [{text:'Отмена',callback_data:'flow:cancel'}],
          ]);
        } else if(step==='account') {
          await say('Напиши игровой банковский счёт.'+(d.account?'\nСохранённый счёт: '+d.account:''),
            d.account?[[{text:'Использовать сохранённый',callback_data:'flow:account'}]]:undefined);
        } else if(step==='cooldown') {
          await say('Когда заканчивается КД? Напиши время ЧЧ:ММ по часовому поясу компании.');
        } else if(step==='photos') {
          await say(d.photos?.length
            ? 'Первый скриншот сохранён. Пришли второй.'
            : 'Пришли два разных скриншота: взятие стройки в офисе и завершение. На обоих должно быть видно /time. Можно одним альбомом или JPG-файлами до 8 МБ.');
        } else if(step==='confirm') {
          const rate=(await effectiveRates(db))[d.kind!];
          await say(`Проверь отчёт\nНик: ${nickname}\nСчёт: ${d.account}\nСтройка: ${rate.label}\nПремия после одобрения: ${premium(rate.premium)}\nОкончание КД: ${d.cooldown}\nСкриншотов: 2`,
            [[{text:'Отправить отчёт',callback_data:'flow:confirm'}],[{text:'Заменить скриншоты',callback_data:'flow:photos'},{text:'Поменять местами',callback_data:'flow:swap'}],
              [{text:'Заполнить заново',callback_data:'report:new'},{text:'Отмена',callback_data:'flow:cancel'}]]);
        }
      };
      if(action.startsWith('application:')) {
        if(String(user)!==owner) throw new Problem(403,'Решение принимает владелец.');
        const match=/^application:(yes|no):([a-f0-9-]{36})$/.exec(action);
        if(!match) throw new Problem(400,'Некорректная заявка.');
        await decideApplication(db,{id:owner,name:'',role:'owner'},match[2],match[1]==='yes');
        await say(match[1]==='yes'?'Заявка принята. Доступ заместителю открыт.':'Заявка отклонена.');
        if(cb?.message) await send('editMessageReplyMarkup',{chat_id:user,message_id:cb.message.message_id,reply_markup:keyboard([])});
        return;
      }
      if(unknownStart || action==='apply') {
        const pending=(await db.query("SELECT 1 FROM applications WHERE telegram_id=$1 AND status='pending'",[String(user)])).rowCount;
        if(pending) {
          const message='Твоя заявка уже у владельца. Решение придёт сюда.';
          if(unknownStart) await send('sendMessage',{chat_id:user,...replyMenu(publicUrl,'candidate'),text:message});
          else await say(message);
          return;
        }
        if(unknownStart) {await send('sendMessage',{chat_id:user,...replyMenu(publicUrl,'candidate')});return;}
        if(actor) {await say('У тебя уже есть доступ. Нажми /start.');return;}
        const {questions,standardApplicationQuestions}=operationSettings.parse((await company(db)).operations);
        await save('application','nickname',{questions,answers:[],standardQuestions:standardApplicationQuestions});await say('Какой у тебя игровой ник? Напиши Nick_Name (до 40 символов).\n/отмена — выйти');return;
      }
      if(action==='flow:cancel' || cmd==='/отмена' || cmd==='/cancel') {
        const saved=await currentDraft();
        if(saved?.flow==='report'&&saved.step!=='kind') {
          await say('Удалить заполненный черновик?',[
            [{text:'Удалить черновик',callback_data:'flow:delete:'+saved.data.requestId}],
            [{text:'Продолжить отчёт',callback_data:'report:resume'}],
          ]);
          return;
        }
        await end();await say('Форма закрыта. /start — меню.');return;
      }
      if(reportStart) {
        const current=await actorFor(db,{id:String(user),name:''},owner,true);
        if(current.role!=='deputy') throw new Problem(403,'Отчёт подаёт заместитель.');
        const existing=await currentDraft();
        const restart=action.startsWith('report:restart:');
        if(restart&&(!existing||existing.flow!=='report'||action!=='report:restart:'+existing.data.requestId)) {
          throw new Problem(409,'Черновик уже изменился.');
        }
        if(existing?.flow==='report'&&!restart) {
          if(action==='report:new'&&existing.step!=='kind') {
            await say('Начать заново и удалить заполненный черновик?',[
              [{text:'Да, начать заново',callback_data:'report:restart:'+existing.data.requestId}],
              [{text:'Продолжить отчёт',callback_data:'report:resume'}],
            ]);
          } else await showReportDraft(existing.data as Draft,existing.step,current.name);
          return;
        }
        const profile=(await db.query('SELECT account FROM deputies WHERE telegram_id=$1',[current.id])).rows[0];
        const draft={requestId:randomUUID(),account:profile.account,photos:[]};
        await save('report','kind',draft);
        await showReportDraft(draft,'kind',current.name);
        return;
      }
      const current=await currentDraft();
      if(!current) {await say('Форма устарела. Начни заново: /start или /отчёт.');return;}
      const d=current.data as Draft;
      const valid=(value:string,max:number)=>value.length>0&&value.length<=max&&!value.startsWith('/');
      if(current.flow==='application') {
        const confirm=async()=>{
          await save('application','confirm',d);
          const extras=d.questions?.map((q,i)=>q+' — '+d.answers?.[i]).join('\n')??'';
          await say(`Проверь заявку\nНик: ${d.nickname}\nОпыт: ${d.experience}\nАктивность: ${d.availability}${extras?'\n'+extras:''}`,
            [[{text:'Отправить владельцу',callback_data:'flow:confirm'}],[{text:'Заполнить заново',callback_data:'apply'}]]);
        };
        const extra=async(question:string)=>{
          await save('application','extra',d);
          await say(question.startsWith('?')?question.slice(1).trim():question,
            question.startsWith('?')?[[{text:'Пропустить',callback_data:'flow:skip'}]]:undefined);
        };
        if(current.step==='nickname') {
          if(!valid(text,40)) throw new Problem(400,'Напиши игровой ник: от 1 до 40 символов.');
          d.nickname=text;
          if(d.standardQuestions!==false) {await save('application','experience',d);await say('Расскажи о своём опыте в строительных компаниях (до 500 символов).');}
          else if(d.questions?.length) await extra(d.questions[0]);
          else await confirm();
        }
        else if(current.step==='experience') {if(!valid(text,500)) throw new Problem(400,'Напиши об опыте: от 1 до 500 символов.');d.experience=text;await save('application','availability',d);await say('Когда обычно играешь и сколько строек готов делать за неделю? (до 200 символов)');}
        else if(current.step==='availability') {
          if(!valid(text,200)) throw new Problem(400,'Напиши доступное время и активность, до 200 символов.');
          d.availability=text;
          if(d.questions?.length) await extra(d.questions[0]);
          else await confirm();
        } else if(current.step==='extra') {
          d.answers??=[];
          const skip=action==='flow:skip' && d.questions?.[d.answers.length]?.startsWith('?');
          if(!skip&&!valid(text,250)) throw new Problem(400,'Введите ответ до 250 символов.');
          d.answers.push(skip?'Пропущено':text);
          const next=d.questions?.[d.answers.length];
          if(next) await extra(next);
          else await confirm();
        }
        else if(current.step==='confirm' && action==='flow:confirm') {
          const id=randomUUID();
          await db.query('INSERT INTO applications(id,telegram_id,nickname,experience,availability,answers) VALUES($1,$2,$3,$4,$5,$6)',
            [id,String(user),d.nickname,d.experience??'',d.availability??'',
              JSON.stringify(d.questions?.map((question,i)=>({question:question.replace(/^\?\s*/,''),answer:d.answers?.[i]}))??[])]);
          await enqueue(db,'application:'+id,'application',{id,owner});await end();await say('Заявка отправлена владельцу. Решение придёт в этот чат.');
        } else await say('Используй кнопки под заявкой.');
        return;
      }
      const member=await actorFor(db,{id:String(user),name:''},owner,true);
      if(member.role!=='deputy') throw new Problem(403,'Отчёт подаёт заместитель.');
      if(action.startsWith('flow:delete:')) {
        if(action!=='flow:delete:'+d.requestId) throw new Problem(409,'Черновик уже изменился.');
        await end();await say('Черновик удалён. /отчёт — начать новый.');return;
      }
      if(current.step==='confirm'&&action==='flow:swap') {
        d.photos=[d.photos![1],d.photos![0]];
        await save('report','confirm',d);
        await say('Скриншоты начала и завершения поменяны местами.');
        await showReportDraft(d,'confirm',member.name);
        return;
      }
      if(current.step==='kind') {
        if(!['flow:high','flow:medium'].includes(action)) throw new Problem(400,'Выбери тип стройки кнопкой.');
        d.kind=action.slice(5) as Kind;await save('report','account',d);
        await showReportDraft(d,'account',member.name);
      } else if(current.step==='account') {
        const value=action==='flow:account'?d.account??'':text;
        if(!valid(value,64)||/^[_—–-]+$/u.test(value)) throw new Problem(400,'Введи свой банковский счёт, до 64 символов.');
        d.account=value;await save('report','cooldown',d);await showReportDraft(d,'cooldown',member.name);
      } else if(current.step==='cooldown') {
        const value=text.replace(/^(\d):/,'0$1:');if(!cooldownPattern.test(value)) throw new Problem(400,'Время нужно в формате ЧЧ:ММ, например 09:30.');
        d.cooldown=value;await save('report','photos',d);await showReportDraft(d,'photos',member.name);
      } else if(current.step==='photos') {
        const photo=reportAttachment(msg);
        if(!photo) throw new Problem(400,'Пришли скриншот как фото или JPG-файл.');
        if((photo.fileSize??0)>8*1024*1024) throw new Problem(400,'JPG-файл должен быть не больше 8 МБ.');
        d.photos??=[];if(d.photos.some(p=>p.uniqueId===photo.uniqueId)) throw new Problem(400,'Это тот же скриншот. Пришли другой.');
        d.photos.push(photo);
        const step=d.photos.length===2?'confirm':'photos';
        await save('report',step,d);
        await showReportDraft(d,step,member.name);
      } else if(current.step==='confirm' && action==='flow:photos') {
        d.photos=[];
        await save('report','photos',d);
        await showReportDraft(d,'photos',member.name);
      } else if(current.step==='confirm' && action==='flow:confirm') {
        const id=await completedReport(db,member,{requestId:d.requestId!,kind:d.kind!,account:d.account!,cooldown:d.cooldown!},async()=>Promise.all([prepareReportPhoto(d.photos![0],download),prepareReportPhoto(d.photos![1],download)]));
        await end();await say(`✅ Отчёт #${id.slice(0,8).toUpperCase()} отправлен на проверку. Премия будет начислена после одобрения.\n/start — кабинет`);
      } else await say('Используй кнопки предпросмотра, чтобы отправить отчёт.');
    });
  } catch(error) {
    if(!(error instanceof Problem)) throw error;
    await send('sendMessage',{chat_id:user,text:error.message});
  }
  return true;
}
