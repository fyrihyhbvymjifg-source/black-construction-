import type { Pool } from 'pg';
import { Problem } from './auth.js';

const dayKey=`(now() AT TIME ZONE c.timezone)::date`;
const companyDate=(field:string)=>`(${field} AT TIME ZONE c.timezone)::date`;

export async function reportInsights(pool:Pool) {
  const [week,reasons,hours,today]=await Promise.all([
    pool.query(`WITH decisions AS (
      SELECT count(*) FILTER(WHERE action='Отчёт одобрен')::int AS approved,
        count(*) FILTER(WHERE action='Отчёт на доработке')::int AS revision,
        count(*) FILTER(WHERE action='Отчёт отклонён')::int AS rejected
      FROM audit CROSS JOIN company c WHERE detail ? 'report' AND ${companyDate('created_at')}>${dayKey}-7
    ), report_summary AS (
      SELECT count(*) FILTER(WHERE ${companyDate('r.first_submitted_at')}>${dayKey}-7)::int AS submitted,
        round(avg(extract(epoch FROM r.decision_at-r.submitted_at)/60)
          FILTER(WHERE r.decision_at>=r.submitted_at AND ${companyDate('r.decision_at')}>${dayKey}-7))::int AS minutes
      FROM reports r CROSS JOIN company c
    ) SELECT * FROM report_summary CROSS JOIN decisions`),
    pool.query(`SELECT trim(detail->>'note') AS reason,count(*)::int AS count
      FROM audit CROSS JOIN company c WHERE action='Отчёт на доработке'
        AND ${companyDate('created_at')}>${dayKey}-7 AND trim(detail->>'note')<>''
      GROUP BY reason ORDER BY count DESC,reason LIMIT 6`),
    pool.query(`SELECT extract(hour FROM first_submitted_at AT TIME ZONE c.timezone)::int AS hour,count(*)::int AS count
      FROM reports CROSS JOIN company c WHERE ${companyDate('first_submitted_at')}>${dayKey}-7
      GROUP BY hour ORDER BY hour`),
    pool.query(`SELECT ${dayKey}::text AS day,
      count(*) FILTER(WHERE r.status='approved')::int AS approved,
      count(*) FILTER(WHERE r.status='rejected')::int AS rejected,
      count(*) FILTER(WHERE r.status='revision')::int AS revision,
      coalesce(sum(p.amount) FILTER(WHERE r.status='approved'),0)::text AS premium
      FROM company c LEFT JOIN reports r ON ${companyDate('r.decision_at')}=${dayKey}
      LEFT JOIN payouts p ON p.report_id=r.id GROUP BY c.timezone`),
  ]);
  return {week:week.rows[0],reasons:reasons.rows,hours:hours.rows,today:today.rows[0]};
}

export async function reportsCsv(pool:Pool,from:string,to:string) {
  const days=(Date.parse(to)-Date.parse(from))/86_400_000;
  if(days<0||days>365) throw new Problem(400,'Выберите период до 366 дней.');
  const {rows}=await pool.query(`SELECT r.id,d.nickname,r.kind,r.status,
      to_char(coalesce(r.submitted_at,r.started_at) AT TIME ZONE c.timezone,'YYYY-MM-DD HH24:MI') AS date,
      r.cooldown,p.amount,p.paid_amount,(p.amount-p.paid_amount) AS remaining
    FROM reports r JOIN deputies d ON d.telegram_id=r.deputy_id CROSS JOIN company c
    LEFT JOIN payouts p ON p.report_id=r.id
    WHERE ${companyDate('coalesce(r.submitted_at,r.started_at)')} BETWEEN $1 AND $2
    ORDER BY r.started_at DESC,r.id`,[from,to]);
  const column=(value:unknown)=>{
    const text=String(value??'');
    return '"'+(/^[\s]*[=+@-]|^[\t\r\n]/.test(text)?"'":'')+text.replaceAll('"','""')+'"';
  };
  return '\uFEFF'+[
    ['Номер','Заместитель','Стройка','Статус','Дата по времени компании','КД','Премия','Выплачено','Остаток'],
    ...rows.map(row=>[row.id,row.nickname,row.kind==='high'?'Высокая':'Средняя',
      ({active:'Черновик',submitted:'На проверке',revision:'Доработка',approved:'Одобрен',rejected:'Отклонён'} as Record<string,string>)[row.status],
      row.date,row.cooldown,row.amount,row.paid_amount,row.remaining]),
  ].map(row=>row.map(column).join(';')).join('\r\n');
}
