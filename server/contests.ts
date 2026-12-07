import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { Problem } from './auth.js';
import type { TelegramCall, Update } from './bot.js';
import { backToMenu, showBotScreen } from './bot-menu.js';
import type { Config } from './config.js';
import { actorFor, audit, company, enqueue, transaction } from './domain.js';

const amount = z.number().int().min(0).max(999_999_999);
export const contestSettingsSchema = z.object({
  title:z.string().trim().min(1).max(60), intro:z.string().trim().max(800),
  days:z.number().int().min(1).max(90), budget:amount,
  prizes:z.tuple([amount,amount,amount]),
}).refine(value=>value.prizes.reduce((sum,prize)=>sum+prize,0)<=value.budget,{path:['prizes']});
type ContestSettings = z.infer<typeof contestSettingsSchema>;
export const defaultContestSettings:ContestSettings = {title:'Конкурс строителей',intro:'',days:7,budget:0,prizes:[0,0,0]};
type Standing = {nickname:string;mine:boolean;medium:number;high:number;points:number;place:number;prize:number};
type Brigade = {name:string;points:number};
type Results = {standings:(Omit<Standing,'mine'>&{member:string})[];brigades:Brigade[]};
type Contest = {id:string;starts_at:Date;ends_at:Date;active:boolean;settings:ContestSettings|null;finalized_at:Date|null;results:Results|null};
const rules = 'Средняя стройка — 1 балл, высокая — 2. Баллы появляются после проверки /time на двух скриншотах и одобрения отчёта, впервые поданного в срок конкурса.';
const contestFields = 'id, starts_at, ends_at, settings, finalized_at, ends_at > statement_timestamp() AS active';
const money = (value:number) => value.toLocaleString('ru-RU')+' ₽';

function prizeLines(settings:ContestSettings) {
  const places = settings.prizes.flatMap((amount,index)=>amount ? [`${['🥇','🥈','🥉'][index]} ${index+1} место — ${money(amount)}`] : []);
  return [settings.budget ? '💰 Призовой фонд: '+money(settings.budget) : '',...places].filter(Boolean).join('\n');
}

export async function contestAnnouncement(pool:Pick<Pool,'query'>, id:string, timezone:string) {
  const contest = (await pool.query<Contest>(`SELECT ${contestFields} FROM contests WHERE id=$1 AND ends_at > statement_timestamp()`,[id])).rows[0];
  if (!contest) return null;
  return formatAnnouncement(contest.settings??defaultContestSettings,contest.starts_at,contest.ends_at,timezone);
}

function formatAnnouncement(settings:ContestSettings,starts:Date,ends:Date,timezone:string) {
  const date = new Intl.DateTimeFormat('ru-RU',{dateStyle:'long',timeStyle:'short',timeZone:timezone});
  const hours = Math.round((ends.getTime()-starts.getTime()) / 3_600_000);
  const duration = hours===settings.days*24 ? `\n⏳ Продолжительность: ${settings.days} дн.` : '';
  return [
    '🏗️ '+settings.title.toUpperCase()+' 🏗️',
    settings.intro || '🔥 Конкурс начался! Постройте среднюю или высокую стройку в BLACK RUSSIA и отправьте отчёт.',
    `📅 Начало: ${date.format(starts)}\n📅 Окончание: ${date.format(ends)}${duration}`,
    '📊 Оценивание\n🔹 Высокая стройка — 2 балла\n🔹 Средняя стройка — 1 балл',
    prizeLines(settings),
    '📸 Отправьте обычный отчёт с двумя своими скриншотами: взятие стройки в офисе и завершение стройки. На обоих должно быть видно /time. Владелец проверяет снимки перед начислением баллов. Чужие скриншоты запрещены.',
    settings.prizes.some(Boolean) ? '🏆 При равных баллах призы за занятые места делятся между участниками поровну.' : '',
  ].filter(Boolean).join('\n\n');
}

function personalStanding(standings:Standing[], active:boolean) {
  const mine=standings.find(row=>row.mine);
  const points=mine?.points??0;
  let next:Standing|undefined;
  if (active) {
    for (const row of standings) {
      if (row.points<=points) break;
      next=row;
    }
  }
  return {points,place:mine?.place??null,prize:mine?.prize??0,
    next:next ? {place:next.place,gap:next.points-points} : null};
}

export async function contestBoard(pool:Pick<Pool,'query'>, viewer:string, id?:string) {
  const recent = (await pool.query<Contest>(`SELECT ${contestFields} FROM contests ORDER BY starts_at DESC LIMIT 10`)).rows;
  const contest = id ? (await pool.query<Contest>(`SELECT ${contestFields} FROM contests WHERE id=$1`,[id])).rows[0] : recent[0];
  if (id && !contest) throw new Problem(404,'Конкурс не найден.');
  if (!contest) return {contest:null,standings:[],pending:0,recent,brigades:[],personal:null};
  const saved=(await pool.query<{results:Results|null}>('SELECT results FROM contests WHERE id=$1',[contest.id])).rows[0]?.results;
  const settings=contest.settings??defaultContestSettings;
  if(saved) {
    const standings=saved.standings.map(({member,...row})=>({...row,mine:member===viewer}));
    return {contest:{...contest,settings},standings,pending:0,recent,brigades:saved.brigades,personal:personalStanding(standings,false)};
  }
  const {rows} = await pool.query<{
    nickname:string;mine:boolean;medium:number;high:number;pending:number;points:number;place:number;tied:number;
  }>(`WITH scores AS (
    SELECT d.nickname, d.telegram_id=$2 AS mine,
      count(*) FILTER(WHERE r.status='approved' AND r.contest_verified AND r.kind='medium')::int AS medium,
      count(*) FILTER(WHERE r.status='approved' AND r.contest_verified AND r.kind='high')::int AS high,
      count(*) FILTER(WHERE r.status IN ('submitted','revision'))::int AS pending
    FROM contests c JOIN reports r ON r.first_submitted_at >= c.starts_at AND r.first_submitted_at < c.ends_at
    JOIN deputies d ON d.telegram_id=r.deputy_id
    WHERE c.id=$1
    GROUP BY d.telegram_id
  ), totals AS (SELECT *, medium+2*high AS points FROM scores)
  SELECT *, rank() OVER(ORDER BY points DESC)::int AS place, count(*) OVER(PARTITION BY points)::int AS tied
  FROM totals ORDER BY points DESC,lower(nickname),nickname`,[contest.id,viewer]);
  const brigades=(await pool.query<Brigade>(`SELECT b.brigade AS name,sum(CASE WHEN r.kind='high' THEN 2 ELSE 1 END)::int AS points
    FROM contests c JOIN contest_brigades b ON b.contest_id=c.id JOIN reports r ON r.deputy_id=b.deputy_id
    WHERE c.id=$1 AND r.status='approved' AND r.contest_verified AND r.first_submitted_at>=c.starts_at AND r.first_submitted_at<c.ends_at
    GROUP BY b.brigade ORDER BY points DESC,name`,[contest.id])).rows;
  const standings=rows.filter(row=>row.points>0).map(({pending,tied,...row})=>{
    const prize = Math.floor(settings.prizes.slice(row.place-1,row.place-1+tied).reduce((sum,value)=>sum+value,0)/tied);
    return {...row,prize};
  });
  return {contest:{...contest,settings},standings,pending:rows.reduce((total,row)=>total+row.pending,0),
    recent,brigades,personal:personalStanding(standings,contest.active)};
}

async function changeContest(pool:Pool, owner:string, id:string, duration?:string) {
  await transaction(pool,async db => {
    await db.query('SELECT pg_advisory_xact_lock(12800303)');
    if (duration) {
      if ((await db.query('SELECT 1 FROM contests WHERE id=$1',[id])).rowCount) return;
      if ((await db.query('SELECT 1 FROM contests WHERE ends_at > clock_timestamp()')).rowCount) {
        throw new Problem(409,'Конкурс уже идёт.');
      }
      const defaults = (await company(db)).contest_settings as ContestSettings|null ?? defaultContestSettings;
      const settings = {...defaults,days:duration==='custom'?defaults.days:Number(duration)};
      await db.query(`INSERT INTO contests(id,starts_at,ends_at,settings)
        SELECT $1, instant, instant+$2::int*interval '24 hours',$3 FROM (SELECT clock_timestamp() AS instant) AS launch`,[id,settings.days,settings]);
      await db.query(`INSERT INTO contest_brigades(contest_id,deputy_id,brigade)
        SELECT $1,telegram_id,brigade FROM deputies WHERE brigade<>'' AND NOT blocked AND removed_at IS NULL`,[id]);
      await audit(db,owner,'Конкурс запущен',{id,days:settings.days,budget:settings.budget,prizes:settings.prizes});
      await enqueue(db,'contest-started:'+id,'contest_started',{id});
    } else {
      const changed = await db.query('UPDATE contests SET ends_at=statement_timestamp() WHERE id=$1 AND ends_at > statement_timestamp()',[id]);
      if (changed.rowCount) await audit(db,owner,'Приём отчётов конкурса завершён',{id});
    }
  });
}

export async function finalizeContest(pool:Pool,owner:string,id:string) {
  await transaction(pool,async db=>{
    const contest=(await db.query('SELECT ends_at>now() AS active,finalized_at FROM contests WHERE id=$1 FOR UPDATE',[id])).rows[0];
    if(!contest) throw new Problem(404,'Конкурс не найден.');
    if(contest.finalized_at) return;
    if(contest.active) throw new Problem(409,'Сначала завершите приём отчётов.');
    const board=await contestBoard(db,owner,id);
    if(board.pending) throw new Problem(409,'Сначала проверьте оставшиеся отчёты конкурса.');
    const members=(await db.query('SELECT telegram_id,nickname FROM deputies')).rows;
    const results={brigades:board.brigades,standings:board.standings.map(({mine,...row})=>({
      ...row,member:members.find(person=>person.nickname===row.nickname)?.telegram_id,
    }))};
    await db.query('UPDATE contests SET finalized_at=now(),results=$2 WHERE id=$1',[id,results]);
    await enqueue(db,'contest-results:'+id,'contest_results',{id});
    await audit(db,owner,'Итоги конкурса опубликованы',{id});
  });
}

export async function handleContest(pool:Pool, send:TelegramCall, config:Pick<Config,'OWNER_ID'|'PUBLIC_URL'>, update:Update) {
  const callback = update.callback_query;
  const message = update.message;
  const command = message?.text?.trim().split(/\s/)[0].split('@')[0].toLowerCase();
  const action = callback?.data ?? '';
  if (!action.startsWith('contest:') && command!=='/contest' && command!=='/конкурс' &&
    !(command==='/start' && message?.text?.trim().split(/\s+/)[1]==='contest')) return false;
  const chat = callback?.message?.chat ?? message?.chat;
  const user = callback?.from ?? message?.from;
  if (!chat || !user || chat.type!=='private') {
    if (callback) await send('answerCallbackQuery',{callback_query_id:callback.id,text:'Откройте конкурс в личном чате с ботом.',show_alert:true});
    return true;
  }
  try {
    const actor = await actorFor(pool,{id:String(user.id),name:''},config.OWNER_ID);
    const start = /^contest:start:(3|7|14|custom):([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/.exec(action);
    const finish = /^contest:finish:([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/.exec(action);
    const publish = /^contest:publish:([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/.exec(action);
    if (start || finish || publish || action==='contest:preview') {
      if (actor.role !== 'owner') throw new Problem(403,'Конкурсом управляет владелец.');
    }
    if (start) await changeContest(pool,actor.id,start[2],start[1]);
    if (finish) await changeContest(pool,actor.id,finish[1]);
    if (publish) await finalizeContest(pool,actor.id,publish[1]);
    const {contest,standings,pending,personal} = await contestBoard(pool,actor.id);
    const settings = await company(pool);
    const timezone = settings.timezone;
    const draft = settings.contest_settings as ContestSettings|null ?? defaultContestSettings;
    if(action==='contest:preview') {
      const startAt=new Date();
      await showBotScreen(send,chat.id,{text:'Предпросмотр\n\n'+formatAnnouncement(draft,startAt,new Date(startAt.getTime()+draft.days*86400000),timezone),
        reply_markup:{inline_keyboard:[[{text:'Подтвердить запуск',callback_data:'contest:start:custom:'+randomUUID()}],
          [{text:'⬅ К конкурсу',callback_data:'contest:menu'}],[backToMenu]]}},callback);
      return true;
    }
    const date = new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeStyle:'short',timeZone:timezone});
    const range = contest ? `${date.format(contest.starts_at)} — ${date.format(contest.ends_at)}` : '';
    const podium = standings.slice(0,5).map(row=>`${row.place}. ${row.nickname} — ${row.points} б.${row.prize?' · '+money(row.prize):''}`).join('\n');
    const url = new URL(config.PUBLIC_URL);
    url.searchParams.set('view','contest');
    const keyboard:NonNullable<Parameters<typeof showBotScreen>[2]['reply_markup']>['inline_keyboard'] =
      [[{text:'🏆 Таблица конкурса',web_app:{url:url.href}}]];
    if (actor.role==='owner') {
      if (contest?.active) {
        keyboard.push(action==='contest:confirm'
          ? [{text:'Подтвердить завершение',callback_data:'contest:finish:'+contest.id},{text:'Назад',callback_data:'contest:menu'}]
          : [{text:'Остановить приём отчётов',callback_data:'contest:confirm'}]);
      } else {
        const request = randomUUID();
        if(contest && !contest.finalized_at) keyboard.push([{text:'Опубликовать итоги',callback_data:'contest:publish:'+contest.id}]);
        keyboard.push([{text:'Предпросмотр объявления',callback_data:'contest:preview'}]);
        keyboard.push([{text:`Запустить по настройкам · ${draft.days} дн.`,callback_data:`contest:start:custom:${request}`}]);
        keyboard.push([3,7,14].map(days=>({text:`На ${days} ${days===3?'дня':'дней'}`,callback_data:`contest:start:${days}:${request}`})));
      }
    }
    keyboard.push([backToMenu]);
    const status = contest ? (contest.active ? 'Приём отчётов открыт' : 'Приём отчётов завершён') : 'Конкурс ещё не запускали';
    const forecast=actor.role==='deputy'&&personal&&contest
      ? [personal.place?('Ваше место: '+personal.place):'Место появится после первых баллов.',
        'Ваши баллы: '+personal.points,
        contest.settings.prizes.some(Boolean)?(contest.finalized_at?'Итоговый приз: ':'Прогноз приза: ')+money(personal.prize):'',
        personal.next?'До равенства с '+personal.next.place+'-м местом: '+personal.next.gap+' б.':''].filter(Boolean).join('\n')
      : '';
    await showBotScreen(send,chat.id,{
      text:['🏆 '+(contest?.settings.title ?? 'Конкурс команды'),status,range,rules,
        prizeLines(contest?.settings ?? settings.contest_settings ?? defaultContestSettings),forecast,podium,pending ? `На проверке и доработке: ${pending}` : '',
        action==='contest:confirm' && contest?.active ? 'Завершить приём прямо сейчас?' : ''].filter(Boolean).join('\n\n'),
      reply_markup:{inline_keyboard:keyboard}},callback);
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    if (callback) await send('answerCallbackQuery',{callback_query_id:callback.id,text:error.message,show_alert:true});
    else await send('sendMessage',{chat_id:chat.id,text:error.message});
  }
  return true;
}
