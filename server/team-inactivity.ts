import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';

type Db=Pool|PoolClient;
export const inactivitySettings=z.object({
  days:z.number().int().min(1).max(60).default(7),
  enabled:z.boolean().default(false),
  hour:z.number().int().min(0).max(23).default(18),
});
type Settings=z.infer<typeof inactivitySettings>;

export function readInactivitySettings(operations:{teamInactivity?:unknown}|null) {
  return inactivitySettings.parse(operations?.teamInactivity??{});
}

const inactiveMembers=`WITH local AS (
  SELECT timezone,($1::timestamptz AT TIME ZONE timezone)::date AS today FROM company
), last_activity AS (
  SELECT d.telegram_id,d.nickname,l.today,
    (r.last_report AT TIME ZONE l.timezone)::date AS last_report,
    greatest((d.created_at AT TIME ZONE l.timezone)::date,(r.last_report AT TIME ZONE l.timezone)::date,
      (a.accepted_at AT TIME ZONE l.timezone)::date,v.returned_on) AS since
  FROM deputies d CROSS JOIN local l
  LEFT JOIN LATERAL (SELECT max(first_submitted_at) AS last_report FROM reports WHERE deputy_id=d.telegram_id) r ON true
  LEFT JOIN LATERAL (SELECT max(decided_at) AS accepted_at FROM applications WHERE telegram_id=d.telegram_id AND status='accepted') a ON true
  LEFT JOIN LATERAL (SELECT max(ends_on)+1 AS returned_on FROM leaves WHERE deputy_id=d.telegram_id AND ends_on<l.today) v ON true
  WHERE NOT d.blocked AND d.removed_at IS NULL AND ($3::text IS NULL OR d.telegram_id=$3)
    AND NOT EXISTS(SELECT 1 FROM leaves WHERE deputy_id=d.telegram_id AND l.today BETWEEN starts_on AND ends_on)
), inactive AS (
  SELECT *,today-since AS days,'team-inactivity:'||telegram_id||':'||since AS event_key
  FROM last_activity WHERE today-since >= $2::int
)`;

type InactiveMember={telegram_id:string;nickname:string;last_report:string|null;since:string;days:number;
  reminded_at:Date|null;reminder_status:'queued'|'sent'|'unreachable'|null};

export async function listInactiveMembers(db:Db,settings:Settings,now:Date,deputy:string|null=null) {
  return (await db.query<InactiveMember>(inactiveMembers+`
    SELECT i.telegram_id,i.nickname,i.last_report::text,i.since::text,i.days,o.delivered_at AS reminded_at,
      CASE WHEN o.id IS NULL OR o.delivery_result='processed' THEN NULL
        WHEN o.delivered_at IS NULL THEN 'queued' ELSE o.delivery_result END AS reminder_status
    FROM inactive i LEFT JOIN outbox o ON o.event_key=i.event_key
    ORDER BY i.days DESC,i.nickname,i.telegram_id`,[now,settings.days,deputy])).rows;
}

export async function queueInactivityReminders(db:Db,settings:Settings,now:Date,deputy:string|null=null) {
  const result=await db.query(inactiveMembers+`
    INSERT INTO outbox(event_key,kind,data)
    SELECT event_key,'team_inactivity',jsonb_build_object('deputy',telegram_id,'since',since,'automatic',$3::text IS NULL)
    FROM inactive
    ON CONFLICT(event_key) DO UPDATE SET data=excluded.data,available_at=now(),delivered_at=NULL,delivery_result=NULL,attempts=0,last_error=NULL
    WHERE outbox.delivery_result='processed'`,[now,settings.days,deputy]);
  return result.rowCount??0;
}
