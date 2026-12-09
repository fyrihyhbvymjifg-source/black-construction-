import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { Problem } from './auth.js';
import type { TelegramCall, Update } from './bot.js';
import { backToMenu, showBotScreen } from './bot-menu.js';
import { actorFor, company, deputyDebt, summarySql, transaction } from './domain.js';
import { queueInactivityReminders, readInactivitySettings } from './team-inactivity.js';

export const operationSettings = z.object({
  reviewAfter:z.number().int().min(0).max(168).default(4),
  revisionAfter:z.number().int().min(0).max(168).default(24),
  reviewMode:z.enum(['instant','hourly']).default('instant'),
  quietFrom:z.number().int().min(0).max(23).nullable().default(null),
  quietTo:z.number().int().min(0).max(23).nullable().default(null),
  weeklyDigest:z.boolean().default(true),
  normNotice:z.boolean().default(true),
  onboarding:z.string().trim().max(1200).default(''),
  trialDays:z.number().int().min(0).max(90).default(0),
  trialGoal:z.number().int().min(1).max(1000).default(1),
  questions:z.array(z.string().trim().min(1).max(120)).max(4).default([]),
  standardApplicationQuestions:z.boolean().default(true),
  cashReserve:z.number().int().min(0).max(999999999).default(0),
  rentReserve:z.number().int().min(0).max(999999999).default(0),
  prizeReserve:z.number().int().min(0).max(999999999).default(0),
  monthlyTarget:z.number().int().min(0).max(10000).default(0),
  oneUseInvite:z.boolean().default(false),
  contestReminders:z.boolean().default(true),
});
export type OperationSettings = z.infer<typeof operationSettings>;

export function quietAt(hour:number, settings:OperationSettings) {
  const {quietFrom:from,quietTo:to}=settings;
  if (from===null || to===null || from===to) return false;
  return from<to ? hour>=from && hour<to : hour>=from || hour<to;
}

export async function recordActivity(db:Pool, key:string, id:string, name:string, kind:'bot'|'app') {
  await db.query('INSERT INTO activity_events(event_key,telegram_id,name,kind) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [key,id,name.slice(0,100),kind]);
}

export async function activityReport(db:Pool, day?:string, offset=0, limit=51) {
  const {rows}=await db.query(`WITH local AS (
    SELECT timezone,coalesce($1::date,(now() AT TIME ZONE timezone)::date) AS day FROM company
  ), names AS (
    SELECT DISTINCT ON(telegram_id) telegram_id,name,happened_at FROM activity_events ORDER BY telegram_id,happened_at DESC
  ) SELECT n.telegram_id,coalesce(d.nickname,n.name) AS name,
    count(a.event_key) FILTER(WHERE a.kind='bot')::int AS starts,
    count(a.event_key) FILTER(WHERE a.kind='app')::int AS app,
    max(n.happened_at) AS latest,local.day::text AS day
  FROM names n CROSS JOIN local LEFT JOIN deputies d ON d.telegram_id=n.telegram_id
  LEFT JOIN activity_events a ON a.telegram_id=n.telegram_id
    AND a.happened_at >= (local.day::timestamp AT TIME ZONE local.timezone)
    AND a.happened_at < ((local.day+1)::timestamp AT TIME ZONE local.timezone)
  GROUP BY n.telegram_id,d.nickname,n.name,local.day
  ORDER BY (count(a.event_key)>0) DESC, count(a.event_key) DESC,max(n.happened_at) DESC,n.telegram_id LIMIT $2 OFFSET $3`,[day,limit,offset]);
  return rows;
}

async function sendActivity(pool:Pool,send:TelegramCall,chat:string,publicUrl:string,day?:string,callback?:Update['callback_query']) {
  const rows=await activityReport(pool,day);
  const url=new URL(publicUrl);
  url.searchParams.set('view','operations');
  await showBotScreen(send,chat,{text:['📊 Активность · '+(rows[0]?.day??day??'сегодня'),
    'Запуски команды /start и входы в Mini App',
    ...rows.slice(0,20).map(row=>`${row.name} (${row.telegram_id}) · бот ${row.starts}, кабинет ${row.app}`),
    ...(rows.length>20?['Остальные пользователи — в кабинете.']:[]),
    ...(!rows.length?['Запусков пока нет.']:[]),
  ].join('\n'),reply_markup:{inline_keyboard:[[{text:'Открыть активность в кабинете',web_app:{url:url.href}}],[backToMenu]]}},callback);
}

export async function handleOperations(pool:Pool, send:TelegramCall, owner:string, publicUrl:string, update:Update) {
  const callback=update.callback_query;
  if(callback?.data==='activity:today') {
    const allowed=String(callback.from.id)===owner && callback.message?.chat.type==='private';
    if(allowed) await sendActivity(pool,send,owner,publicUrl,undefined,callback);
    else await send('answerCallbackQuery',{callback_query_id:callback.id,text:'Доступно владельцу в личном чате.',show_alert:true});
    return true;
  }
  const message=update.message;
  if (!message?.from || message.chat.type!=='private') return false;
  const [raw,arg]=message.text?.trim().split(/\s+/)??[];
  const command=raw?.split('@')[0].toLowerCase();
  const id=String(message.from.id);
  if (command==='/start') await recordActivity(pool,'bot:'+update.update_id,id,message.from.first_name??id,'bot');
  if (!['/долг','/debt','/итоги','/totals','/активность','/activity','/счёт','/счет','/account'].includes(command??'')) return false;
  try {
    const actor=await actorFor(pool,{id,name:''},owner);
    if (command==='/счёт' || command==='/счет' || command==='/account') {
      if(actor.role==='owner') throw new Problem(403,'Личный игровой счёт доступен заместителям.');
      const {account}=(await pool.query('SELECT account FROM deputies WHERE telegram_id=$1',[id])).rows[0];
      const url=new URL(publicUrl);url.searchParams.set('view','profile');
      await send('sendMessage',{chat_id:id,text:account?'Сохранённый игровой счёт: '+account+'\nБот подставляет его в новые отчёты.':'Сохраните игровой счёт, чтобы он подставлялся в новые отчёты.',
        reply_markup:{inline_keyboard:[[{text:'Изменить игровой счёт',web_app:{url:url.href}}]]}});
    } else if (command==='/долг' || command==='/debt') {
      if(actor.role==='owner') throw new Problem(403,'Команда доступна заместителю. Для отчёта компании — /итоги.');
      const {rows}=await pool.query('SELECT amount,created_at FROM transfers WHERE deputy_id=$1 ORDER BY created_at DESC LIMIT 3',[id]);
      const owed=Number(await deputyDebt(pool,id));
      const bonus=(await pool.query('SELECT coalesce(sum(amount),0) AS amount FROM money_entries WHERE deputy_id=$1 AND kind=\'bonus\' AND paid_at IS NULL',[id])).rows[0];
      await send('sendMessage',{chat_id:id,text:['К выплате за стройки: '+rub(owed),'Бонусы к выплате: '+rub(bonus.amount),
        ...rows.map(row=>'Перевод: '+rub(row.amount))].join('\n')});
    } else {
      if(actor.role!=='owner') throw new Problem(403,'Эта команда доступна владельцу.');
      if (command==='/активность' || command==='/activity') {
        const day=arg ? z.iso.date().safeParse(arg) : undefined;
        if(day && !day.success) throw new Problem(400,'Введите дату в формате ГГГГ-ММ-ДД.');
        await sendActivity(pool,send,id,publicUrl,day?.data);
      } else {
        const days=arg==='7' || arg==='неделя' ? 7 : 1;
        const row=(await pool.query(summarySql()+`CROSS JOIN company c
          WHERE (r.approved_at AT TIME ZONE c.timezone)::date >= (now() AT TIME ZONE c.timezone)::date-($1::int-1)`,[days])).rows[0];
        await send('sendMessage',{chat_id:id,text:`📋 Итоги за ${days} дн.\nСтроек: ${row.total}\nОборот: ${rub(row.revenue)}\nАренда: ${rub(row.rent)}\nПремии: ${rub(row.accrued)}\nПрибыль по стройкам: ${rub(row.profit)}`});
      }
    }
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    await send('sendMessage',{chat_id:id,text:error.message});
  }
  return true;
}

const rub=(value:unknown)=>Number(value).toLocaleString('ru-RU')+' ₽';

export async function scheduleOperations(pool:Pool,owner:string,now=new Date()) {
  await transaction(pool,async db=>{
    const state=(await db.query(`SELECT operations,
      extract(hour FROM $1::timestamptz AT TIME ZONE timezone)::int AS hour,
      extract(isodow FROM $1::timestamptz AT TIME ZONE timezone)::int AS weekday,
      date_trunc('week',$1::timestamptz AT TIME ZONE timezone)::date AS week
      FROM company`,[now])).rows[0];
    const settings=operationSettings.parse(state.operations);
    await db.query('DELETE FROM staged_evidence WHERE expires_at<=$1',[now]);
    if (quietAt(state.hour,settings)) return;
    const inactivity=readInactivitySettings(state.operations);
    if(inactivity.enabled&&state.hour>=inactivity.hour) await queueInactivityReminders(db,inactivity,now);
    if(settings.reviewAfter) await scheduleReports(db,owner,now,settings.reviewAfter,'submitted');
    if(settings.revisionAfter) await scheduleReports(db,owner,now,settings.revisionAfter,'revision');
    if(settings.weeklyDigest && state.weekday===1 && state.hour>=9) {
      await db.query(`INSERT INTO outbox(event_key,kind,data)
        SELECT 'week-personal:'||d.telegram_id||':'||$1::date,'team_notice',
          jsonb_build_object('deputy',d.telegram_id,'text',
            'За прошлую неделю: строек '||count(r.id)||', начислено '||coalesce(sum(p.amount),0)||' ₽, выплачено '||
            ((SELECT coalesce(sum(t.amount),0) FROM transfers t WHERE t.deputy_id=d.telegram_id
              AND (t.created_at AT TIME ZONE c.timezone)::date >= $1::date-7 AND (t.created_at AT TIME ZONE c.timezone)::date < $1::date)
             +(SELECT coalesce(sum(paid.paid_amount-(SELECT coalesce(sum(i.amount),0) FROM transfer_items i WHERE i.report_id=paid.report_id)),0)
               FROM payouts paid WHERE paid.deputy_id=d.telegram_id
                 AND (paid.paid_at AT TIME ZONE c.timezone)::date >= $1::date-7 AND (paid.paid_at AT TIME ZONE c.timezone)::date < $1::date))||' ₽. Норма: '||d.weekly_norm||'.')
        FROM deputies d CROSS JOIN company c LEFT JOIN reports r ON r.deputy_id=d.telegram_id AND r.status='approved'
          AND (r.approved_at AT TIME ZONE c.timezone)::date >= $1::date-7 AND (r.approved_at AT TIME ZONE c.timezone)::date < $1::date
        LEFT JOIN payouts p ON p.report_id=r.id
        WHERE NOT d.blocked AND d.removed_at IS NULL GROUP BY d.telegram_id,c.timezone ON CONFLICT DO NOTHING`,[state.week]);
    }
    if(settings.normNotice) {
      await db.query(`INSERT INTO outbox(event_key,kind,data)
        SELECT 'norm:'||d.telegram_id||':'||$1::date,'team_notice',
          jsonb_build_object('deputy',d.telegram_id,'text','✅ Недельная норма выполнена: '||d.weekly_norm||' строек.')
        FROM deputies d JOIN reports r ON r.deputy_id=d.telegram_id CROSS JOIN company c
        WHERE NOT d.blocked AND d.removed_at IS NULL AND d.weekly_norm>0 AND r.status='approved'
          AND (r.approved_at AT TIME ZONE c.timezone)::date >= $1::date
          AND (r.approved_at AT TIME ZONE c.timezone)::date < $1::date+7
        GROUP BY d.telegram_id HAVING count(r.id)>=d.weekly_norm ON CONFLICT DO NOTHING`,[state.week]);
    }
    if(settings.contestReminders) {
      await db.query(`INSERT INTO outbox(event_key,kind,data)
        SELECT 'contest-deadline:'||c.id||':'||p.hours,'contest_deadline',
          jsonb_build_object('id',c.id,'hours',p.hours)
        FROM contests c CROSS JOIN (VALUES(24),(1)) p(hours)
        WHERE c.finalized_at IS NULL AND c.ends_at>$1::timestamptz AND c.ends_at-$1::timestamptz<=p.hours*interval '1 hour'
          AND (p.hours=1 OR c.ends_at-$1::timestamptz>interval '1 hour')
        ON CONFLICT DO NOTHING`,[now]);
    }
  });
}

async function scheduleReports(db:PoolClient,owner:string,now:Date,hours:number,status:'submitted'|'revision') {
  await db.query(`INSERT INTO outbox(event_key,kind,data)
    SELECT 'overdue:'||id||':'||status||':'||version,'report_overdue',
      jsonb_build_object('id',id,'version',version,'status',status,'deputy',CASE WHEN status='submitted' THEN $1 ELSE deputy_id END)
    FROM reports WHERE status=$2 AND (review_after IS NULL OR status='revision') AND
      (CASE WHEN status='revision' THEN coalesce(decision_at,submitted_at) ELSE submitted_at END) <= $3::timestamptz-$4*interval '1 hour'
    ON CONFLICT DO NOTHING`,[owner,status,now,hours]);
}
