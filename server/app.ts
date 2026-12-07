import { createHash } from 'node:crypto';
import express, { type Request } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { resolve } from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { Problem, telegramIdentity } from './auth.js';
import { authenticWebhook, handleUpdate, telegramApi, telegramScreenshots, TelegramError, type ScreenshotStore, type TelegramCall } from './bot.js';
import type { Config } from './config.js';
import { actorFor, audit, company, completedReport, cooldownPattern, imageFrom, payout, requireRole, review, snapshot, submit, take, transaction, type Actor } from './domain.js';

const text = (length: number) => z.string().trim().min(1).max(length);
const optionalText = (length: number) => z.string().trim().max(length).default('');
const id = z.uuid();
const version = z.coerce.number().int().min(0).max(1_000_000);
const money = z.union([z.number(), z.string().regex(/^\d+$/)]).pipe(z.coerce.number<string | number>().int().min(0).max(999_999_999_999));
const telegramId = z.string().regex(/^[1-9]\d{0,15}$/);
const day = z.iso.date();
const topics = z.number().int().positive().max(2147483647).nullable();
const uploads = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 2, fields: 8, fieldSize: 4096, parts: 10 } });

async function screenshot(req: Request, name: string, required: true): Promise<ReturnType<typeof imageFrom>>;
async function screenshot(req: Request, name: string, required?: false): Promise<ReturnType<typeof imageFrom> | undefined>;
async function screenshot(req: Request, name: string, required = false): Promise<ReturnType<typeof imageFrom> | undefined> {
  const file = (req.files as Record<string, Express.Multer.File[]> | undefined)?.[name]?.[0];
  if (!file) {
    if (required) throw new Problem(400, name === 'end' ? 'Добавьте второй скриншот.' : 'Добавьте первый скриншот.');
    return undefined;
  }
  imageFrom(file.buffer);
  try {
    const bytes = await sharp(file.buffer, { limitInputPixels: 30_000_000 }).rotate()
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toBuffer();
    return { bytes, mime: 'image/jpeg' };
  } catch { throw new Problem(400, 'Не удалось прочитать скриншот. Попробуйте другой файл.'); }
}

export function createApp(pool: Pool | null, config: (Pick<Config, 'BOT_TOKEN' | 'OWNER_ID'> & Partial<Pick<Config,'PUBLIC_URL' | 'TELEGRAM_WEBHOOK'>>) | null,
  screenshots?: ScreenshotStore, telegramTransport?: TelegramCall) {
  const storage = screenshots ?? (config && telegramScreenshots(config.BOT_TOKEN));
  const app = express();
  const api = express.Router();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'" });
    next();
  });
  app.get('/api/health', async (_req, res) => {
    if (pool) await pool.query('SELECT 1');
    res.json({ ok: true, mode: pool ? 'telegram' : 'preview' });
  });
  app.post('/telegram/webhook', express.json({ limit:'128kb' }), async (req,res) => {
    if (!pool || !config?.PUBLIC_URL || !config.TELEGRAM_WEBHOOK ||
      !authenticWebhook(config.BOT_TOKEN,req.get('X-Telegram-Bot-Api-Secret-Token'))) {
      throw new Problem(403,'Доступ закрыт.');
    }
    if (!Number.isSafeInteger(req.body?.update_id)) throw new Problem(400,'Некорректное обновление Telegram.');
    try {
      await handleUpdate(pool,telegramTransport ?? telegramApi(config.BOT_TOKEN),
        { OWNER_ID:config.OWNER_ID,PUBLIC_URL:config.PUBLIC_URL },req.body);
    } catch (error) {
      if (!(error instanceof TelegramError) || ![400,403].includes(error.apiCode)) throw error;
    }
    res.sendStatus(204);
  });
  app.use('/api', api);
  api.use(express.json({ limit: '32kb' }));
  api.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!pool || !config) throw new Problem(401, 'Откройте приложение через Telegram.');
    const auth = req.get('Authorization') ?? '';
    const identity = telegramIdentity(auth.startsWith('tma ') ? auth.slice(4) : '', config.BOT_TOKEN);
    res.locals.actor = await actorFor(pool, identity, config.OWNER_ID);
    next();
  });

  function change<T>(actor: Actor, action: (db: PoolClient, current: Actor) => Promise<T>) {
    return transaction(pool!, async db => action(db, await actorFor(db, actor, config!.OWNER_ID, true)));
  }

  api.get('/dashboard', async (req, res) => {
    const query = z.object({
      days: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])).default(7),
      page: z.coerce.number().int().min(0).max(100_000).default(0),
      filter: z.enum(['all','active','submitted','revision','rejected','approved']).default('all'),
      search: z.string().trim().max(64).default(''),
      kind: z.enum(['all','high','medium']).default('all'),
    }).parse(req.query);
    res.json(await snapshot(pool!, res.locals.actor, query.days, query.page, query.filter, query.search, query.kind));
  });
  api.get('/reports/:id/evidence/:stage', async (req, res) => {
    const report = id.parse(req.params.id);
    const stage = z.enum(['start','end']).parse(req.params.stage);
    const actor: Actor = res.locals.actor;
    const row = (await pool!.query(`SELECT e.bytes,e.mime,e.telegram_file_id FROM evidence e JOIN reports r ON r.id=e.report_id
      WHERE e.report_id=$1 AND e.stage=$2 AND ($3::text IS NULL OR r.deputy_id=$3)`,
      [report, stage, actor.role === 'owner' ? null : actor.id])).rows[0];
    if (!row) throw new Problem(404, 'Скриншот не найден.');
    const bytes = row.telegram_file_id ? await storage!.download(row.telegram_file_id) : row.bytes;
    res.type(row.mime).send(bytes);
  });
  api.post('/reports', (_req, res, next) => { requireRole(res.locals.actor, 'deputy'); next(); },
    uploads.fields([{ name: 'start', maxCount: 1 }]), async (req, res) => {
      const data = z.object({ requestId: id, kind: z.enum(['high','medium']), account: text(64), balanceBefore: money }).parse(req.body);
      const photo = await screenshot(req, 'start', true);
      res.json({ id: await change(res.locals.actor, (db, actor) => take(db, actor, data, photo, (stage,image) => storage!.upload(actor.id,stage,image).then(photo=>photo.fileId))) });
    });
  api.post(['/reports/complete','/reports/:id/complete'], (_req,res,next) => { requireRole(res.locals.actor,'deputy');next(); },
    uploads.fields([{name:'start',maxCount:1},{name:'end',maxCount:1}]), async (req,res) => {
      const data = z.object({requestId:id,kind:z.enum(['high','medium']),
        account:text(64).refine(value=>!/^[_—–-]+$/u.test(value)),cooldown:z.string().regex(cooldownPattern)}).parse(req.body);
      const previous = req.params.id === undefined ? undefined : {id:id.parse(req.params.id),version:version.parse(req.body.version)};
      const [first,second] = await Promise.all([screenshot(req,'start',true),screenshot(req,'end',true)]);
      const firstHash = createHash('sha256').update(first.bytes).digest('hex');
      const secondHash = createHash('sha256').update(second.bytes).digest('hex');
      if (firstHash === secondHash) throw new Problem(409,'Добавьте два разных скриншота.');
      const report = await change(res.locals.actor,(db,actor)=>completedReport(db,actor,data,async()=>[
        {...await storage!.upload(actor.id,'start',first),uploadHash:firstHash},
        {...await storage!.upload(actor.id,'end',second),uploadHash:secondHash},
      ],undefined,previous));
      res.json({id:report});
    });
  api.post('/reports/:id/submit', (_req, res, next) => { requireRole(res.locals.actor, 'deputy'); next(); },
    uploads.fields([{ name: 'start', maxCount: 1 }, { name: 'end', maxCount: 1 }]), async (req, res) => {
      const report = id.parse(req.params.id);
      const data = z.object({ version, balanceAfter: money, comment: optionalText(750) }).parse(req.body);
      const [end, start] = await Promise.all([screenshot(req, 'end'), screenshot(req, 'start')]);
      await change(res.locals.actor, (db, actor) => submit(db, actor, report, data, end, start, (stage,image) => storage!.upload(actor.id,stage,image).then(photo=>photo.fileId)));
      res.json({ ok: true });
    });
  api.post('/reports/:id/review', async (req, res) => {
    const report = id.parse(req.params.id);
    const data = z.object({ version, decision: z.enum(['approved','rejected','revision']), note: optionalText(500) }).parse(req.body);
    const message = await change(res.locals.actor, (db, actor) => review(db, actor, report, data.version, data.decision, data.note));
    res.json({ message });
  });
  api.post('/payouts/:id/:step', async (req, res) => {
    const report = id.parse(req.params.id);
    const step = z.enum(['authorize','pay']).parse(req.params.step);
    await change(res.locals.actor, (db, actor) => payout(db, actor, report, step));
    res.json({ ok: true });
  });

  const owner = express.Router();
  api.use('/owner', owner);
  owner.use((_req, res, next) => { requireRole(res.locals.actor, 'owner'); next(); });
  owner.get('/team', async (_req, res) => {
    const data = await pool!.query(`SELECT d.*,count(r.id)::int AS approved,
      count(r.id) FILTER(WHERE date_trunc('week',r.approved_at AT TIME ZONE c.timezone)=date_trunc('week',now() AT TIME ZONE c.timezone))::int AS week,
      (SELECT coalesce(jsonb_agg(w ORDER BY id DESC),'[]') FROM warnings w WHERE w.deputy_id=d.telegram_id) AS warnings,
      (SELECT coalesce(jsonb_agg(l ORDER BY starts_on DESC),'[]') FROM leaves l WHERE l.deputy_id=d.telegram_id) AS leaves
      FROM deputies d CROSS JOIN company c LEFT JOIN reports r ON r.deputy_id=d.telegram_id AND r.status='approved'
      GROUP BY d.telegram_id ORDER BY approved DESC,d.nickname`);
    res.json(data.rows);
  });
  const deputyFields = { nickname: text(40), weeklyNorm: z.number().int().min(0).max(1000) };
  owner.post('/team', async (req, res) => {
    const data = z.object({ telegramId, ...deputyFields }).parse(req.body);
    if (data.telegramId === config!.OWNER_ID) throw new Problem(400, 'Telegram ID владельца уже назначен.');
    await change(res.locals.actor, async (db, actor) => {
      await db.query('INSERT INTO deputies(telegram_id,nickname,weekly_norm) VALUES($1,$2,$3)', [data.telegramId,data.nickname,data.weeklyNorm]);
      await audit(db, actor.id, 'Заместитель добавлен', { deputy: data.telegramId, nickname: data.nickname });
    });
    res.json({ ok: true });
  });
  owner.patch('/team/:id', async (req, res) => {
    const deputy = telegramId.parse(req.params.id);
    const data = z.object({ ...deputyFields, blocked: z.boolean() }).parse(req.body);
    await change(res.locals.actor, async (db, actor) => {
      const updated = await db.query('UPDATE deputies SET nickname=$2,weekly_norm=$3,blocked=$4 WHERE telegram_id=$1', [deputy,data.nickname,data.weeklyNorm,data.blocked]);
      if (!updated.rowCount) throw new Problem(404, 'Заместитель не найден.');
      await audit(db, actor.id, 'Данные заместителя обновлены', { deputy, ...data });
    });
    res.json({ ok: true });
  });
  owner.post('/team/:id/:record', async (req, res) => {
    const deputy = telegramId.parse(req.params.id);
    const record = z.enum(['warning','leave']).parse(req.params.record);
    await change(res.locals.actor, async (db, actor) => {
      if (record === 'warning') {
        const { reason } = z.object({ reason: text(500) }).parse(req.body);
        await db.query('INSERT INTO warnings(deputy_id,reason) VALUES($1,$2)', [deputy, reason]);
        await audit(db, actor.id, 'Предупреждение добавлено', { deputy, reason });
      } else {
        const data = z.object({ start: day, end: day, note: optionalText(250) }).parse(req.body);
        if (data.end < data.start) throw new Problem(400, 'Дата окончания раньше даты начала.');
        await db.query('INSERT INTO leaves(deputy_id,starts_on,ends_on,note) VALUES($1,$2,$3,$4)', [deputy,data.start,data.end,data.note]);
        await audit(db, actor.id, 'Отпуск добавлен', { deputy, ...data });
      }
    });
    res.json({ ok: true });
  });
  owner.delete('/team/:id/:record/:recordId', async (req, res) => {
    const deputy = telegramId.parse(req.params.id);
    const table = z.enum(['warnings','leaves']).parse(req.params.record);
    const record = z.string().regex(/^\d{1,15}$/).parse(req.params.recordId);
    await change(res.locals.actor, async (db, actor) => {
      const removed = await db.query(`DELETE FROM ${table} WHERE deputy_id=$1 AND id=$2`, [deputy,record]);
      if (!removed.rowCount) throw new Problem(404, 'Запись не найдена.');
      await audit(db, actor.id, table === 'warnings' ? 'Предупреждение снято' : 'Отпуск отменён', { deputy, record });
    });
    res.json({ ok: true });
  });
  owner.get('/settings', async (_req, res) => res.json(await company(pool!)));
  owner.put('/settings', async (req, res) => {
    const data = z.object({
      name: text(60), timezone: text(80), groupId: z.string().regex(/^-\d{1,16}$/).nullable(),
      reportsTopic: topics, paymentsTopic: topics, statsTopic: topics, statsHour: z.number().int().min(0).max(23),
    }).parse(req.body);
    await change(res.locals.actor, async (db, actor) => {
      if (!(await db.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [data.timezone])).rowCount) {
        throw new Problem(400, 'Укажите часовой пояс IANA, например Europe/Moscow.');
      }
      await db.query(`UPDATE company SET name=$1,timezone=$2,group_id=$3,reports_topic=$4,payments_topic=$5,stats_topic=$6,stats_hour=$7`,
        [data.name,data.timezone,data.groupId,data.reportsTopic,data.paymentsTopic,data.statsTopic,data.statsHour]);
      await audit(db, actor.id, 'Настройки компании изменены', data);
    });
    res.json({ ok: true });
  });
  owner.get('/audit', async (req, res) => {
    const page = z.coerce.number().int().min(0).max(100_000).default(0).parse(req.query.page);
    const result = await pool!.query('SELECT * FROM audit ORDER BY id DESC LIMIT 31 OFFSET $1', [page * 30]);
    res.json({ rows: result.rows.slice(0,30), more: result.rows.length > 30 });
  });
  api.use((_req, _res, next) => next(new Problem(404, 'Запрос не найден.')));
  app.use(express.static(resolve('dist/web'), { index: 'index.html' }));
  app.use((req, res, next) => {
    if (req.method === 'GET' && req.accepts('html')) res.sendFile(resolve('dist/web/index.html'));
    else next();
  });
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof Problem) { res.status(error.status).json({ error: error.message }); return; }
    if (error instanceof z.ZodError) { res.status(400).json({ error: 'Проверьте поля: ' + error.issues.map(i => i.path.join('.')).join(', ') }); return; }
    if (error instanceof multer.MulterError) { res.status(400).json({ error: 'Проверьте вложения. Максимум 8 МБ на изображение.' }); return; }
    const pgError = error as { code?: string; constraint?: string; status?: number };
    if (pgError.code === '23505') {
      const messages: Record<string,string> = {
        active_report_per_deputy: 'Сначала завершите текущую стройку.',
        evidence_sha256_key: 'Этот скриншот уже использован.',
        deputy_nickname: 'Этот игровой ник уже используется.',
      };
      res.status(409).json({ error: messages[pgError.constraint ?? ''] ?? 'Эта запись уже существует.' }); return;
    }
    if (pgError.code === '23503') { res.status(404).json({ error: 'Запись не найдена.' }); return; }
    if (pgError.status === 400 || pgError.status === 413) { res.status(pgError.status).json({ error: 'Не удалось прочитать запрос.' }); return; }
    console.error('HTTP request failed', pgError.code ?? 'internal');
    res.status(500).json({ error: 'Ошибка сервера. Попробуйте ещё раз.' });
  });
  return app;
}
