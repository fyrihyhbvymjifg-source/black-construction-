import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { Problem } from './auth.js';
import { schema } from './schema.js';

export const rates = {
  high: { label: 'Высокая', revenue: 1_000_000, rent: 150_000, premium: 450_000 },
  medium: { label: 'Средняя', revenue: 500_000, rent: 100_000, premium: 250_000 },
} as const;
export type Kind = keyof typeof rates;
export type Actor = { id: string; name: string; role: 'owner' | 'deputy' };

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
  });
}

export async function actorFor(db: Pool | PoolClient, identity: { id: string; name: string }, owner: string, lock = false): Promise<Actor> {
  if (identity.id === owner) return { ...identity, role: 'owner' };
  const deputy = (await db.query('SELECT nickname,blocked,removed_at FROM deputies WHERE telegram_id=$1' + (lock ? ' FOR UPDATE' : ''), [identity.id])).rows[0];
  if (!deputy || deputy.blocked || deputy.removed_at) {
    throw new Problem(403, deputy ? 'Доступ заблокирован владельцем.' : 'Владелец ещё не добавил ваш Telegram ID.');
  }
  return { id: identity.id, name: deputy.nickname, role: 'deputy' };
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
  await db.query(`INSERT INTO evidence(report_id,stage,mime,sha256,telegram_file_id) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(report_id,stage) DO UPDATE SET mime=excluded.mime, sha256=excluded.sha256, bytes=NULL,
    telegram_file_id=excluded.telegram_file_id`, [id, stage, image.mime, hash, fileId]);
}

export type TelegramPhoto = { fileId: string; uniqueId: string };
export type SubmittedPhoto = TelegramPhoto & { uploadHash?: string };
export const cooldownPattern = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export async function completedReport(db: PoolClient, actor: Actor, data: {
  requestId: string; kind: Kind; account: string; cooldown: string;
}, getPhotos: () => Promise<[SubmittedPhoto,SubmittedPhoto]>, origin?: {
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
    await db.query(`UPDATE reports SET kind=$2,account=$3,cooldown=$4,status='submitted',
      ended_at=coalesce(ended_at,now()),submitted_at=now(),version=$5,review_note='' WHERE id=$1`,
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
  const [first,second] = await getPhotos();
  if(previous) await db.query('DELETE FROM evidence WHERE report_id=$1',[id]);
  for (const [stage,photo] of [['start',first],['end',second]] as const) {
    const hash = createHash('sha256').update('telegram-photo:' + photo.uniqueId).digest('hex');
    const fingerprints = [...new Set([hash, photo.uploadHash ?? hash])];
    for (const key of fingerprints) {
      const result = await db.query(`INSERT INTO evidence_fingerprints(sha256,report_id,stage) VALUES($1,$2,$3)
        ON CONFLICT(sha256) DO UPDATE SET sha256=excluded.sha256
        WHERE evidence_fingerprints.report_id=excluded.report_id AND evidence_fingerprints.stage=excluded.stage`,
      [key,id,stage]);
      if (!result.rowCount) throw new Problem(409, 'Этот скриншот уже использован.');
    }
    await db.query(`INSERT INTO evidence(report_id,stage,mime,sha256,telegram_file_id)
      VALUES($1,$2,'image/jpeg',$3,$4)`, [id,stage,hash,photo.fileId]);
  }
  await db.query('UPDATE deputies SET account=$2 WHERE telegram_id=$1',[actor.id,data.account]);
  if (origin) await db.query('UPDATE reports SET source_chat=$2,source_message=$3 WHERE id=$1',[id,origin.sourceChat,origin.sourceMessage]);
  await db.query(`INSERT INTO cooldown_reminders(report_id,deputy_id,due_at)
    SELECT $1,d.telegram_id, ((now() AT TIME ZONE c.timezone)::date + $2::time +
      CASE WHEN $2::time <= (now() AT TIME ZONE c.timezone)::time THEN interval '1 day' ELSE interval '0 days' END) AT TIME ZONE c.timezone
    FROM deputies d CROSS JOIN company c WHERE d.telegram_id=$3 AND d.remind_cooldown
    ON CONFLICT(report_id) DO UPDATE SET due_at=excluded.due_at,delivered_at=NULL`,[id,data.cooldown,actor.id]);
  await enqueue(db, `report:${id}:${version}`, 'report', { id, version, ...origin });
  await audit(db, actor.id, 'Отчёт отправлен', { report: id });
  return id;
}

export async function deputyDebt(db: Pool | PoolClient, deputy: string) {
  const result = await db.query(`SELECT coalesce(sum(amount-paid_amount),0)::text AS total
    FROM payouts WHERE deputy_id=$1 AND paid_at IS NULL`, [deputy]);
  return result.rows[0].total as string;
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
  if (row.status === 'revision' && start) await evidence(db, id, 'start', start, store);
  if (end) await evidence(db, id, 'end', end, store);
  await db.query(`UPDATE reports SET status='submitted', ended_at=coalesce(ended_at,now()),
    submitted_at=now(), balance_after=$2, comment=$3, review_note='', version=version+1 WHERE id=$1`,
    [id, data.balanceAfter, data.comment]);
  const version = data.version + 1;
  await enqueue(db, `report:${id}:${version}`, 'report', { id, version });
  await audit(db, actor.id, 'Отчёт отправлен', { report: id });
}

export const decisions = { approved: 'Отчёт одобрен', rejected: 'Отчёт отклонён', revision: 'Отчёт на доработке' } as const;
export async function review(db: PoolClient, actor: Actor, id: string, version: number, decision: keyof typeof decisions, note: string) {
  requireRole(actor, 'owner');
  const row = await lockReport(db, id);
  if (row.version !== version) throw new Problem(409, 'Эта версия отчёта устарела.');
  if (row.status === decision) return decisions[decision];
  if (row.status !== 'submitted') throw new Problem(409, 'Отчёт уже рассмотрен.');
  await db.query(`UPDATE reports SET status=$2,review_note=$3,
    approved_at=CASE WHEN $2='approved' THEN now() END WHERE id=$1`, [id, decision, note]);
  if (decision === 'approved') {
    await db.query('INSERT INTO payouts(report_id,deputy_id,amount,revenue,rent) VALUES($1,$2,$3,$4,$5)',
      [id, row.deputy_id, rates[row.kind as Kind].premium, rates[row.kind as Kind].revenue, rates[row.kind as Kind].rent]);
  }
  await enqueue(db, `decision:${id}:${version}`, 'decision', { id, deputy: row.deputy_id, decision, note });
  await audit(db, actor.id, decisions[decision], { report: id, note });
  return decision==='approved' ? `${decisions[decision]} · Чистая прибыль +${(rates[row.kind as Kind].revenue-rates[row.kind as Kind].rent-rates[row.kind as Kind].premium).toLocaleString('ru-RU')} ₽` : decisions[decision];
}

export async function payout(db: PoolClient, actor: Actor, id: string, step: 'authorize' | 'pay') {
  requireRole(actor, 'owner');
  const row = (await db.query('SELECT * FROM payouts WHERE report_id=$1 FOR UPDATE', [id])).rows[0];
  if (!row) throw new Problem(404, 'Начисление не найдено.');
  if (step === 'authorize' && row.authorized_at || step === 'pay' && row.paid_at) return;
  if (step === 'pay' && !row.authorized_at) throw new Problem(409, 'Сначала разрешите выплату.');
  const field = step === 'authorize' ? 'authorized_at' : 'paid_at';
  await db.query(`UPDATE payouts SET ${field}=now()${step === 'pay' ? ',paid_amount=amount' : ''} WHERE report_id=$1`, [id]);
  await enqueue(db, `payout:${id}:${step}`, 'payout', { id, deputy: row.deputy_id, amount: step==='pay'?Number(row.amount)-Number(row.paid_amount):row.amount, step });
  await audit(db, actor.id, step === 'authorize' ? 'Выплата разрешена' : 'Выплата подтверждена', { report: id, amount: row.amount });
}

export const reportSelect = `SELECT r.*,d.nickname, p.amount AS premium,p.revenue AS revenue,p.rent AS rent,p.authorized_at,p.paid_at,p.paid_amount,
  EXISTS(SELECT 1 FROM evidence e WHERE e.report_id=r.id AND e.stage='end') AS has_end
  FROM reports r JOIN deputies d ON d.telegram_id=r.deputy_id LEFT JOIN payouts p ON p.report_id=r.id`;

export function summarySql() {
  return `SELECT count(*)::int AS total,
    count(*) FILTER(WHERE kind='high')::int AS high,
    count(*) FILTER(WHERE kind='medium')::int AS medium,
    coalesce(sum(p.revenue),0)::text AS revenue,
    coalesce(sum(p.rent),0)::text AS rent,
    coalesce(sum(p.revenue-p.rent-p.amount),0)::text AS profit,
    coalesce(sum(p.amount),0)::text AS accrued,
    coalesce(sum(p.paid_amount),0)::text AS paid
    FROM reports r JOIN payouts p ON p.report_id=r.id `;
}

export async function company(db: Pool | PoolClient) {
  return (await db.query('SELECT * FROM company')).rows[0];
}

export async function snapshot(db: Pool | PoolClient, actor: Actor, days: number, page: number, filter: string, search = '', kind = 'all') {
  const settings = await company(db);
  const scope = actor.role === 'owner' ? null : actor.id;
  const summary = summarySql();
  const [total, period, points, reportPage, active, reviewCount, profile, paymentPage] = await Promise.all([
    db.query(summary + 'WHERE ($1::text IS NULL OR r.deputy_id=$1)', [scope]),
    db.query(summary + `WHERE ($1::text IS NULL OR r.deputy_id=$1)
      AND (r.approved_at AT TIME ZONE $2)::date > (now() AT TIME ZONE $2)::date - $3::int`, [scope, settings.timezone, days]),
    db.query(`WITH days AS (SELECT ((now() AT TIME ZONE $2)::date - n) AS day FROM generate_series(0,$3::int-1) n)
      SELECT to_char(day,'YYYY-MM-DD') AS day, coalesce(sum(p.revenue),0)::text AS value,
        coalesce(sum(p.revenue-p.rent-p.amount),0)::text AS profit,
        coalesce(sum(p.amount),0)::text AS premium
      FROM days LEFT JOIN reports r ON (r.approved_at AT TIME ZONE $2)::date=day AND ($1::text IS NULL OR r.deputy_id=$1)
      LEFT JOIN payouts p ON p.report_id=r.id GROUP BY day ORDER BY day`, [scope, settings.timezone, days]),
    db.query(reportSelect + ` WHERE ($1::text IS NULL OR r.deputy_id=$1)
      AND ($2='all' OR r.status=$2)
      AND ($4='' OR position(lower($4) in lower(d.nickname))>0 OR position(lower($4) in r.id::text)>0)
      AND ($5='all' OR r.kind=$5) ORDER BY CASE WHEN $2='submitted' THEN r.submitted_at END ASC,r.started_at DESC,r.id LIMIT 21 OFFSET $3`, [scope, filter, page * 20, search, kind]),
    db.query(reportSelect + " WHERE r.deputy_id=$1 AND r.status='active'", [scope]),
    db.query("SELECT count(*)::int AS count FROM reports WHERE status='submitted' AND ($1::text IS NULL OR deputy_id=$1)", [scope]),
    db.query(`SELECT d.*, (SELECT count(*)::int FROM reports r WHERE r.deputy_id=d.telegram_id
      AND date_trunc('week',r.approved_at AT TIME ZONE $2)=date_trunc('week',now() AT TIME ZONE $2)) AS week,
      (SELECT coalesce(jsonb_agg(w ORDER BY id DESC),'[]') FROM warnings w WHERE w.deputy_id=d.telegram_id) AS warnings,
      (SELECT coalesce(jsonb_agg(l ORDER BY starts_on DESC),'[]') FROM leaves l WHERE l.deputy_id=d.telegram_id) AS leaves
      FROM deputies d WHERE telegram_id=$1`, [scope, settings.timezone]),
    db.query(reportSelect + ' WHERE p.report_id IS NOT NULL AND ($1::text IS NULL OR r.deputy_id=$1) ORDER BY p.accrued_at DESC,r.id LIMIT 21 OFFSET $2', [scope, page * 20]),
  ]);
  return { actor, company: { name: settings.name, timezone: settings.timezone }, rates, total: total.rows[0], period: period.rows[0],
    points: points.rows, reports: reportPage.rows.slice(0,20), more: reportPage.rows.length > 20, active: active.rows[0] ?? null,
    reviewCount: reviewCount.rows[0].count, profile: profile.rows[0] ?? null, payments: paymentPage.rows.slice(0,20),
    morePayments: paymentPage.rows.length > 20, serverTime: new Date().toISOString() };
}
