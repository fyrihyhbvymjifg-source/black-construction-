import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { Problem } from './auth.js';
import { schema } from './schema.js';
import { operationsSchema } from './operations-schema.js';
import { perceptualHash, saveReportRevision } from './report-tools.js';
import { effectiveRates, type Kind } from './rates.js';

export { rates, type Kind } from './rates.js';
export type Actor = { id: string; name: string; role: 'owner' | 'deputy'; reviewer?:boolean };

export async function transaction<T>(pool: Pool, action: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await action(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally { db.release(); }
}

export function migrate(pool: Pool) {
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(12800301)');
    await db.query(schema);
    await db.query(operationsSchema);
  });
}

export async function actorFor(db: Pool | PoolClient, identity: { id: string; name: string }, owner: string, lock = false): Promise<Actor> {
  if (identity.id === owner) return { ...identity, role: 'owner' };
  const deputy = (await db.query('SELECT nickname,blocked,removed_at,reviewer FROM deputies WHERE telegram_id=$1' + (lock ? ' FOR UPDATE' : ''), [identity.id])).rows[0];
  if (!deputy || deputy.blocked || deputy.removed_at) {
    throw new Problem(403, deputy ? 'Доступ заблокирован владельцем.' : 'Владелец ещё не добавил ваш Telegram ID.');
  }
  return { id: identity.id, name: deputy.nickname, role: 'deputy', ...(deputy.reviewer?{reviewer:true}:{}) };
}

export function requireRole(actor: Actor, role: Actor['role']) {
  if (actor.role !== role) throw new Problem(403, 'У вашей роли нет доступа к этому действию.');
}

export async function audit(db: PoolClient, actor: string, action: string, detail: object) {
  await db.query('INSERT INTO audit(actor,action,detail) VALUES($1,$2,$3)', [actor, action, detail]);
}
export async function enqueue(db: PoolClient, key: string, kind: string, data: object) {
  await db.query('INSERT INTO outbox(event_key,kind,data) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [key, kind, data]);
}

export type Image = { bytes: Buffer; mime: string };
export type StoreScreenshot = (stage: 'start' | 'end', image: Image) => Promise<string>;
export function imageFrom(bytes: Buffer): Image {
  const png = Buffer.from([137,80,78,71,13,10,26,10]);
  if (bytes.length > 32 && bytes.subarray(0,8).equals(png)) return { bytes, mime: 'image/png' };
  if (bytes.length > 16 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes.at(-2) === 255 && bytes.at(-1) === 217) return { bytes, mime: 'image/jpeg' };
  if (bytes.length > 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return { bytes, mime: 'image/webp' };
  throw new Problem(400, 'Загрузите скриншот в формате PNG, JPEG или WebP.');
}

async function evidence(db: PoolClient, id: string, stage: 'start' | 'end', image: Image, store: StoreScreenshot) {
  const hash = createHash('sha256').update(image.bytes).digest('hex');
  const claimed = await db.query(`INSERT INTO evidence_fingerprints(sha256,report_id,stage) VALUES($1,$2,$3)
    ON CONFLICT(sha256) DO UPDATE SET sha256=excluded.sha256
    WHERE evidence_fingerprints.report_id=excluded.report_id AND evidence_fingerprints.stage=excluded.stage`,
    [hash, id, stage]);
  if (!claimed.rowCount) throw new Problem(409, 'Этот скриншот уже использован.');
  const current = (await db.query('SELECT sha256 FROM evidence WHERE report_id=$1 AND stage=$2', [id,stage])).rows[0];
  if (current?.sha256 === hash) return;
  const fileId = await store(stage, image);
  await db.query(`INSERT INTO evidence(report_id,stage,mime,sha256,telegram_file_id,visual_hash) VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT(report_id,stage) DO UPDATE SET mime=excluded.mime, sha256=excluded.sha256, bytes=NULL,
    telegram_file_id=excluded.telegram_file_id,visual_hash=excluded.visual_hash`, [id, stage, image.mime, hash, fileId,await perceptualHash(image.bytes)]);
}

export type TelegramPhoto = { fileId:string; uniqueId:string; document?:true; fileSize?:number };
export type SubmittedPhoto = {uniqueId:string;uploadHash?:string;visualHash?:string} &
  ({fileId:string;bytes?:never} | {fileId?:never;bytes:Buffer});
export const cooldownPattern = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export async function completedReport(db: PoolClient, actor: Actor, data: {
  requestId: string; kind: Kind; account: string; cooldown: string; assignment?:string;
}, getPhotos: () => Promise<[SubmittedPhoto | undefined, SubmittedPhoto | undefined]>, origin?: {
  sourceChat: string; sourceTopic: number; sourceMessage: number;
}, previous?: { id: string; version: number }) {
  requireRole(actor, 'deputy');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 393))', [actor.id]);
  let id: string;
  let version = 1;
  if (previous) {
    const row = await lockReport(db,previous.id);
    if (row.deputy_id !== actor.id) throw new Problem(404,'Отчёт не найден.');
    if (row.status === 'submitted' && row.version === previous.version+1) return previous.id;
    if (row.version !== previous.version || !['active','revision','submitted'].includes(row.status)) {
      throw new Problem(409,'Отчёт уже изменился. Обновите страницу.');
    }
    id = previous.id;
    version = row.version+1;
    await saveReportRevision(db,id);
    await db.query(`UPDATE reports SET kind=$2,account=$3,cooldown=$4,status='submitted',
      ended_at=coalesce(ended_at,now()),submitted_at=now(),version=$5,review_note='',review_after=NULL WHERE id=$1`,
    [id,data.kind,data.account,data.cooldown,version]);

  } else {
    const existing = (await db.query('SELECT id,deputy_id FROM reports WHERE request_id=$1', [data.requestId])).rows[0];
    if (existing) {
      if (existing.deputy_id !== actor.id) throw new Problem(409, 'Запрос уже использован.');
      return existing.id as string;
    }
    id = randomUUID();
    await db.query(`INSERT INTO reports(id,request_id,deputy_id,kind,status,account,cooldown,ended_at,submitted_at,version)
      VALUES($1,$2,$3,$4,'submitted',$5,$6,now(),now(),1)`, [id,data.requestId,actor.id,data.kind,data.account,data.cooldown]);
  }
  if(data.assignment && !previous) {
    const assigned=await db.query('UPDATE work_assignments SET report_id=$3 WHERE id=$1 AND deputy_id=$2 AND report_id IS NULL',[data.assignment,actor.id,id]);
    if(!assigned.rowCount) throw new Problem(409,'Стройка уже передана или отчёт по ней принят.');
  }
  const [first,second] = await getPhotos();
  for (const [stage,photo] of [['start',first],['end',second]] as const) {
    if (!photo) {
      const saved = previous && await db.query('SELECT 1 FROM evidence WHERE report_id=$1 AND stage=$2', [id,stage]);
      if (!saved || !saved.rowCount) throw new Problem(400, 'Добавьте оба скриншота.');
      continue;
    }
    const hash = createHash('sha256').update('telegram-photo:' + photo.uniqueId).digest('hex');
    const fingerprints = [...new Set([hash, photo.uploadHash ?? hash])];
    for (const key of fingerprints) {
      const result = await db.query(`INSERT INTO evidence_fingerprints(sha256,report_id,stage) VALUES($1,$2,$3)
        ON CONFLICT(sha256) DO UPDATE SET sha256=excluded.sha256
        WHERE evidence_fingerprints.report_id=excluded.report_id AND evidence_fingerprints.stage=excluded.stage`,
      [key,id,stage]);
      if (!result.rowCount) throw new Problem(409, 'Этот скриншот уже использован.');
    }
    await db.query(`INSERT INTO evidence(report_id,stage,mime,sha256,telegram_file_id,visual_hash,bytes)
      VALUES($1,$2,'image/jpeg',$3,$4,$5,$6)
      ON CONFLICT(report_id,stage) DO UPDATE SET mime=excluded.mime, sha256=excluded.sha256,
        bytes=excluded.bytes,telegram_file_id=excluded.telegram_file_id,visual_hash=excluded.visual_hash`,
      [id,stage,hash,photo.fileId,photo.visualHash,photo.bytes]);
  }
  await saveReportRevision(db,id);
  await db.query('UPDATE deputies SET account=$2 WHERE telegram_id=$1',[actor.id,data.account]);
  await db.query('UPDATE reports SET first_submitted_at=coalesce(first_submitted_at,clock_timestamp()) WHERE id=$1',[id]);
  if (origin) await db.query('UPDATE reports SET source_chat=$2,source_message=$3 WHERE id=$1',[id,origin.sourceChat,origin.sourceMessage]);
  await db.query(`INSERT INTO cooldown_reminders(report_id,deputy_id,due_at)
    SELECT $1,d.telegram_id, ((now() AT TIME ZONE c.timezone)::date + $2::time +
      CASE WHEN $2::time <= (now() AT TIME ZONE c.timezone)::time THEN interval '1 day' ELSE interval '0 days' END) AT TIME ZONE c.timezone
    FROM deputies d CROSS JOIN company c WHERE d.telegram_id=$3 AND d.remind_cooldown
    ON CONFLICT(report_id) DO UPDATE SET due_at=excluded.due_at,delivered_at=NULL`,[id,data.cooldown,actor.id]);
  await queueReport(db,actor.id,id,version,data.kind,origin);
  await enqueue(db, `review-alert:${id}:${version}`, 'review_alert', { id, version });
  await audit(db, actor.id, 'Отчёт отправлен', { report: id });
  return id;
}

export async function deputyDebt(db: Pool | PoolClient, deputy: string) {
  const result = await db.query(`SELECT coalesce(sum(amount-paid_amount),0)::text AS total
    FROM payouts WHERE deputy_id=$1 AND paid_at IS NULL`, [deputy]);
  return result.rows[0].total as string;
}

export async function deputyReportBalance(db:Pool|PoolClient,deputy:string,rates:Awaited<ReturnType<typeof effectiveRates>>) {
  const {rows}=await db.query(`WITH amounts AS (
    SELECT coalesce((SELECT sum(amount-paid_amount) FROM payouts WHERE deputy_id=$1 AND paid_at IS NULL),0) AS owed,
      coalesce((SELECT sum(coalesce((quoted_rates->>'premium')::bigint,CASE kind WHEN 'high' THEN $2::bigint ELSE $3::bigint END))
         FROM reports WHERE deputy_id=$1 AND status='submitted'),0) AS pending
    ) SELECT (owed+pending)::text AS total,owed::text,pending::text FROM amounts`,
  [deputy,rates.high.premium,rates.medium.premium]);
  return rows[0] as {total:string;owed:string;pending:string};
}

async function queueReport(db:PoolClient,deputy:string,id:string,version:number,kind:Kind,origin?:{
  sourceChat:string;sourceTopic:number;sourceMessage:number;
}) {
  const rates=await effectiveRates(db);
  const {rows}=await db.query(`UPDATE reports SET quoted_rates=CASE
    WHEN quoted_rates->>'kind'=$3 THEN quoted_rates ELSE $2 END WHERE id=$1 RETURNING quoted_rates`,
    [id,{kind,...rates[kind]},kind]);
  const balance=await deputyReportBalance(db,deputy,rates);
  await enqueue(db,`report:${id}:${version}`,'report',{id,version,...origin,reportTotal:balance.total,reportOwed:balance.owed,
    reportPending:balance.pending,reportPremium:String(rows[0].quoted_rates.premium)});
}

export async function take(db: PoolClient, actor: Actor, data: { requestId: string; kind: Kind; account: string; balanceBefore: number }, image: Image, store: StoreScreenshot) {
  requireRole(actor, 'deputy');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 393))', [actor.id]);
  const existing = (await db.query('SELECT id,deputy_id FROM reports WHERE request_id=$1', [data.requestId])).rows[0];
  if (existing) {
    if (existing.deputy_id !== actor.id) throw new Problem(409, 'Запрос уже использован.');
    return existing.id as string;
  }
  const id = randomUUID();
  await db.query(`INSERT INTO reports(id,request_id,deputy_id,kind,status,account,balance_before)
    VALUES($1,$2,$3,$4,'active',$5,$6)`, [id, data.requestId, actor.id, data.kind, data.account, data.balanceBefore]);
  await evidence(db, id, 'start', image, store);
  await db.query('UPDATE reports SET started_at=clock_timestamp() WHERE id=$1', [id]);
  await audit(db, actor.id, 'Стройка начата', { report: id, kind: data.kind });
  return id;
}

async function lockReport(db: PoolClient, id: string) {
  const row = (await db.query('SELECT * FROM reports WHERE id=$1 FOR UPDATE', [id])).rows[0];
  if (!row) throw new Problem(404, 'Отчёт не найден.');
  return row;
}

export async function submit(db: PoolClient, actor: Actor, id: string, data: { version: number; balanceAfter: number; comment: string },
  end: Image | undefined, start: Image | undefined, store: StoreScreenshot) {
  requireRole(actor, 'deputy');
  const row = await lockReport(db, id);
  if (row.deputy_id !== actor.id) throw new Problem(404, 'Отчёт не найден.');
  if (row.status === 'submitted' && row.version === data.version + 1) return;
  if (row.version !== data.version || !['active','revision','submitted'].includes(row.status)) {
    throw new Problem(409, 'Отчёт уже изменился. Обновите страницу.');
  }
  if (row.status === 'active' && !end) throw new Problem(400, 'Добавьте скриншот завершения.');
  await saveReportRevision(db,id);
  if (row.status === 'revision' && start) await evidence(db, id, 'start', start, store);
  if (end) await evidence(db, id, 'end', end, store);
  await db.query(`UPDATE reports SET status='submitted', ended_at=coalesce(ended_at,now()),
    submitted_at=now(), first_submitted_at=coalesce(first_submitted_at,clock_timestamp()),
    balance_after=$2, comment=$3, review_note='', review_after=NULL, version=version+1 WHERE id=$1`,
    [id, data.balanceAfter, data.comment]);
  const version = data.version + 1;
  await saveReportRevision(db,id);
  await queueReport(db,actor.id,id,version,row.kind);
  await enqueue(db, `review-alert:${id}:${version}`, 'review_alert', { id, version });
  await audit(db, actor.id, 'Отчёт отправлен', { report: id });
}

export const decisions = { approved: 'Отчёт одобрен', rejected: 'Отчёт отклонён', revision: 'Отчёт на доработке' } as const;
const contestEntry = `EXISTS(SELECT 1 FROM contests c
  WHERE r.first_submitted_at >= c.starts_at AND r.first_submitted_at < c.ends_at)`;
export async function deferReview(db:PoolClient,actor:Actor,id:string,version:number,date?:string) {
  requireRole(actor,'owner');
  const row=await lockReport(db,id);
  if(row.status!=='submitted'||row.version!==version) throw new Problem(409,'Отчёт изменился. Обновите список.');
  const result=await db.query(`WITH local AS (SELECT timezone,now() AT TIME ZONE timezone AS local_now FROM company),
    requested AS (SELECT ((coalesce($2::date,local_now::date+CASE WHEN local_now::time>=time '22:00' THEN 1 ELSE 0 END)
      +time '22:00') AT TIME ZONE timezone) AS evening FROM local)
    UPDATE reports SET review_after=evening FROM requested WHERE reports.id=$1 AND evening>now()
      AND evening<=now()+interval '31 days' RETURNING review_after`,[id,date]);
  if(!result.rowCount) throw new Problem(400,'Выберите будущий вечер в ближайшие 30 дней.');
  const until:Date=result.rows[0].review_after;
  if(row.review_after?.getTime()===until.getTime()) return until;
  await db.query(`INSERT INTO outbox(event_key,kind,data,available_at)
    VALUES($1,'report_overdue',$2,$3) ON CONFLICT DO NOTHING`,
  [`defer:${id}:${version}:${until.toISOString()}`,{id,version,status:'submitted',deputy:actor.id,deferUntil:until.toISOString()},until]);
  await audit(db,actor.id,'Отчёт отложен',{report:id,until});
  return until;
}

export async function review(db: PoolClient, actor: Actor, id: string, version: number, decision: keyof typeof decisions, note: string, contestVerified = false,
  photoNotes?:{start?:string;end?:string}) {
  if (!actor.reviewer) requireRole(actor, 'owner');
  const row = await lockReport(db, id);
  if (actor.role!=='owner' && row.deputy_id===actor.id) throw new Problem(403,'Свои отчёты проверяет другой сотрудник.');
  if (row.version !== version) throw new Problem(409, 'Эта версия отчёта устарела.');
  if (row.status === decision) return decisions[decision];
  if (row.status !== 'submitted') throw new Problem(409, 'Отчёт уже рассмотрен.');
  if (contestVerified && (decision!=='approved' ||
    !(await db.query(`SELECT ${contestEntry} AS eligible FROM reports r WHERE r.id=$1`,[id])).rows[0].eligible)) {
    throw new Problem(400,'Этот отчёт нельзя включить в зачёт конкурса.');
  }
  await db.query(`UPDATE reports SET status=$2,review_note=$3,decision_at=now(),review_after=NULL,
    approved_at=CASE WHEN $2='approved' THEN now() END,contest_verified=$4 WHERE id=$1`, [id, decision, note, contestVerified]);
  const rate=row.quoted_rates??(await effectiveRates(db))[row.kind as Kind];
  if (decision === 'approved') {
    await db.query('INSERT INTO payouts(report_id,deputy_id,amount,revenue,rent) VALUES($1,$2,$3,$4,$5)',
      [id, row.deputy_id, rate.premium,rate.revenue,rate.rent]);
  }
  const feedback=[note];
  for(const stage of ['start','end'] as const) {
    const comment=photoNotes?.[stage];
    if(comment) {
      await db.query('INSERT INTO report_photo_notes(report_id,version,stage,note) VALUES($1,$2,$3,$4)',[id,version,stage,comment]);
      feedback.push((stage==='start'?'Скриншот начала: ':'Скриншот завершения: ')+comment);
    }
  }
  await enqueue(db, `decision:${id}:${version}`, 'decision', { id, version, deputy: row.deputy_id, decision, note:feedback.filter(Boolean).join('\n') });
  await audit(db, actor.id, decisions[decision], { report: id, note, version, reviewerRole:actor.role });
  return decision==='approved' && actor.role==='owner' ? `${decisions[decision]} · Чистая прибыль +${(rate.revenue-rate.rent-rate.premium).toLocaleString('ru-RU')} ₽` : decisions[decision];
}

export async function payout(db: PoolClient, actor: Actor, id: string, step: 'authorize' | 'pay') {
  requireRole(actor, 'owner');
  await db.query('SELECT id FROM reports WHERE id=$1 FOR UPDATE',[id]);
  const row = (await db.query('SELECT * FROM payouts WHERE report_id=$1 FOR UPDATE', [id])).rows[0];
  if (!row) throw new Problem(404, 'Начисление не найдено.');
  if (step === 'authorize' && row.authorized_at || step === 'pay' && row.paid_at) return;
  if (step === 'pay' && !row.authorized_at) throw new Problem(409, 'Сначала разрешите выплату.');
  const field = step === 'authorize' ? 'authorized_at' : 'paid_at';
  await db.query(`UPDATE payouts SET ${field}=now()${step === 'pay' ? ',paid_amount=amount' : ''} WHERE report_id=$1`, [id]);
  const amount=step==='pay'?Number(row.amount)-Number(row.paid_amount):Number(row.amount);
  if (step==='pay' && amount>0) {
    await db.query(`INSERT INTO transfers(id,request_id,deputy_id,amount,account)
      SELECT $1,$1,deputy_id,$2,account FROM reports WHERE id=$1`,[id,amount]);
    await db.query('INSERT INTO transfer_items(transfer_id,report_id,amount) VALUES($1,$1,$2)',[id,amount]);
  }
  await enqueue(db, `payout:${id}:${step}`, 'payout', { id, deputy: row.deputy_id, amount, step });
  await audit(db, actor.id, step === 'authorize' ? 'Выплата разрешена' : 'Выплата подтверждена', { report: id, amount: row.amount });
}

export const reportSelect = `SELECT r.*,d.nickname, p.amount AS premium,p.revenue AS revenue,p.rent AS rent,p.authorized_at,p.paid_at,p.paid_amount,
  ${contestEntry} AS contest_entry,
  EXISTS(SELECT 1 FROM evidence e WHERE e.report_id=r.id AND e.stage='end') AS has_end
  FROM reports r JOIN deputies d ON d.telegram_id=r.deputy_id LEFT JOIN payouts p ON p.report_id=r.id`;

export function summarySql(includeBreakdown = false) {
  return `SELECT count(*)::int AS total,
    count(*) FILTER(WHERE kind='high')::int AS high,
    count(*) FILTER(WHERE kind='medium')::int AS medium,
    coalesce(sum(p.revenue),0)::text AS revenue,
    coalesce(sum(p.rent),0)::text AS rent,
    coalesce(sum(p.revenue-p.rent-p.amount),0)::text AS profit,
    coalesce(sum(p.amount),0)::text AS accrued,
    coalesce(sum(p.paid_amount),0)::text AS paid
    ${includeBreakdown?`,coalesce(sum(p.revenue) FILTER(WHERE kind='high'),0)::text AS high_revenue,
    coalesce(sum(p.revenue) FILTER(WHERE kind='medium'),0)::text AS medium_revenue,
    coalesce(sum(p.amount) FILTER(WHERE kind='high'),0)::text AS high_accrued,
    coalesce(sum(p.amount) FILTER(WHERE kind='medium'),0)::text AS medium_accrued`:''}
    FROM reports r JOIN payouts p ON p.report_id=r.id `;
}

export async function company(db: Pool | PoolClient) {
  return (await db.query('SELECT * FROM company')).rows[0];
}

export function dailyProfit(db:Pool|PoolClient,scope:string|null,timezone:string,days:number) {
  return db.query(`WITH days AS (SELECT ((now() AT TIME ZONE $2)::date - n) AS day FROM generate_series(0,$3::int-1) n)
      SELECT to_char(day,'YYYY-MM-DD') AS day, coalesce(sum(p.revenue),0)::text AS value,
        coalesce(sum(p.revenue-p.rent-p.amount),0)::text AS profit,
        coalesce(sum(p.amount),0)::text AS premium, coalesce(sum(p.rent),0)::text AS rent,
        count(p.report_id)::int AS count
      FROM days LEFT JOIN reports r ON (r.approved_at AT TIME ZONE $2)::date=day AND ($1::text IS NULL OR r.deputy_id=$1)
      LEFT JOIN payouts p ON p.report_id=r.id GROUP BY day ORDER BY day`, [scope, timezone, days]);
}

export async function snapshot(db: Pool | PoolClient, actor: Actor, days: number, page: number, filter: string, search = '', kind = 'all', month = '', queue = 'ready', unpaid = false, deputy = '') {
  const settings = await company(db);
  const scope = actor.role === 'owner' ? null : actor.id;
  const summary = summarySql();
  const [total, period, points, reportPage, active, reviewCount, profile, paymentPage] = await Promise.all([
    db.query(summarySql(true) + 'WHERE ($1::text IS NULL OR r.deputy_id=$1)', [scope]),
    db.query(summary + `WHERE ($1::text IS NULL OR r.deputy_id=$1)
      AND (r.approved_at AT TIME ZONE $2)::date > (now() AT TIME ZONE $2)::date - $3::int`, [scope, settings.timezone, days]),
    dailyProfit(db,scope,settings.timezone,days),
    db.query(reportSelect + ` WHERE ($1::text IS NULL OR r.deputy_id=$1)
      AND ($2='all' OR r.status=$2)
      AND ($4='' OR position(lower($4) in lower(d.nickname))>0 OR position(lower($4) in r.id::text)>0)
      AND ($5='all' OR r.kind=$5)
      AND ($6='' OR to_char(coalesce(r.submitted_at,r.started_at) AT TIME ZONE $7,'YYYY-MM')=$6)
      AND (NOT $9::boolean OR p.amount>p.paid_amount)
      AND ($10='' OR r.deputy_id=$10)
      AND (($8='deferred' AND r.status='submitted' AND r.review_after>now())
        OR ($8='ready' AND ($2<>'submitted' OR $1 IS NOT NULL OR r.review_after IS NULL OR r.review_after<=now())))
      ORDER BY CASE WHEN $2='submitted' AND $8='ready' THEN r.review_after END DESC NULLS LAST,
        CASE WHEN $2='submitted' THEN r.submitted_at END ASC,r.started_at DESC,r.id LIMIT 21 OFFSET $3`,
      [scope,filter,page*20,search,kind,month,settings.timezone,queue,unpaid,deputy]),
    db.query(reportSelect + " WHERE r.deputy_id=$1 AND r.status='active'", [scope]),
    db.query(`SELECT count(*)::int AS count,
      (count(*) FILTER (WHERE review_after>now()))::int AS deferred
      FROM reports WHERE status='submitted' AND ($1::text IS NULL OR deputy_id=$1)`, [scope]),
    db.query(`SELECT d.*, to_jsonb(t) AS training, (SELECT count(*)::int FROM reports r WHERE r.deputy_id=d.telegram_id
      AND date_trunc('week',r.approved_at AT TIME ZONE $2)=date_trunc('week',now() AT TIME ZONE $2)) AS week,
      (SELECT count(*)::int FROM reports r WHERE r.deputy_id=d.telegram_id AND r.status='approved'
        AND r.approved_at>=d.trial_since AND (r.approved_at AT TIME ZONE $2)::date<=d.trial_until) AS trial_done,
      (SELECT coalesce(jsonb_agg(w ORDER BY id DESC),'[]') FROM warnings w WHERE w.deputy_id=d.telegram_id) AS warnings,
      (SELECT coalesce(jsonb_agg(l ORDER BY starts_on DESC),'[]') FROM leaves l WHERE l.deputy_id=d.telegram_id) AS leaves
      FROM deputies d LEFT JOIN deputy_training t ON t.deputy_id=d.telegram_id WHERE d.telegram_id=$1`, [scope, settings.timezone]),
    db.query(reportSelect + ' WHERE p.report_id IS NOT NULL AND ($1::text IS NULL OR r.deputy_id=$1) ORDER BY p.accrued_at DESC,r.id LIMIT 21 OFFSET $2', [scope, page * 20]),
  ]);
  const {high_revenue,medium_revenue,high_accrued,medium_accrued,...totals}=total.rows[0];
  return { actor, company: { name: settings.name, timezone: settings.timezone }, rates:await effectiveRates(db), total:totals, period: period.rows[0],
    announcement:settings.announcement && (!settings.announcement.expiresAt || Date.parse(settings.announcement.expiresAt)>Date.now())
      ?settings.announcement:null,
    rateBreakdown:{high_revenue,medium_revenue,high_accrued,medium_accrued},
    points: points.rows, reports: reportPage.rows.slice(0,20), more: reportPage.rows.length > 20, active: active.rows[0] ?? null,
    reviewCount: reviewCount.rows[0].count, deferredCount: scope===null ? reviewCount.rows[0].deferred : 0, profile: profile.rows[0] ?? null, payments: paymentPage.rows.slice(0,20),
    morePayments: paymentPage.rows.length > 20, serverTime: new Date().toISOString() };
}
