import { prepareReportPhoto, type DownloadScreenshot } from './telegram-evidence.js';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { Problem } from './auth.js';
import { effectiveRates } from './rates.js';
import { actorFor, completedReport, cooldownPattern, transaction, type Kind, type TelegramPhoto } from './domain.js';

export const reportForm = [
  'Отчёт о стройке',
  '1. Nick_Name: ваш игровой ник',
  '2. Банковский счёт: ___',
  '3. Стройка: ___',
  '4. Сумма за стройку: рассчитает бот',
  '5. Общая сумма: рассчитает бот',
  '6. Окончание КД: ___',
  '',
  'Впишите свой счёт, тип стройки и время КД в формате ЧЧ:ММ. Добавьте два фото или два JPG-файла до 8 МБ. На обоих должно быть видно /time.',
].join('\n');

type Details = { account: string; kind: Kind; cooldown: string };
type DraftPhoto = TelegramPhoto & { messageId: number };
type GroupInput = {
  chat: string;
  topic: number;
  sender: number;
  messageId: number;
  text?: string;
  photo?: TelegramPhoto;
  albumId?: string;
};
type Draft = { details: Details | null; photos: DraftPhoto[]; album_id: string | null; fresh: boolean };

function reportFields(text:string) {
  const values=text.split('\n').map(line=>line.replace(/^\s*\d+[.)]\s*/,'').trim());
  const field=(pattern:RegExp)=>values.map(value=>pattern.exec(value)).find(match=>match)?.[1]?.trim();
  const account=field(/^(?:ваш\s+)?(?:(?:банковский|банк\.?)[\s-]*)?сч[её]т(?:\s*[:–—-]\s*|\s+)(.*)$/iu);
  const construction=field(/^(?:тип\s+)?стройк[аи](?:\s*[:–—-]\s*|\s+)(.*)$/iu);
  const premium=field(/^(?:премия|сумма)\s+за\s+стройку(?:\s*[:–—-]\s*|\s+)(.*)$/iu);
  const time=field(/^(?:(?:окончание|конец)\s+)?кд(?:\s*[:–—-]\s*|\s+)(.*)$/iu);
  if([account,construction,premium,time].filter(value=>value!==undefined).length<2) return;
  return {account,construction,premium,time};
}

function parseAmount(value:string|undefined) {
  const amount=(value??'').replace(/\s*(?:₽|руб(?:\.|лей)?)$/iu,'').trim();
  if(/^\d+$/u.test(amount)) return Number(amount);
  if(/^\d{1,3}(?:[.,\s]\d{3})+$/u.test(amount)) return Number(amount.replace(/[.,\s]/gu,''));
  if(/^\d+\s*[кk]$/iu.test(amount)) return Number(amount.replace(/[кk]$/iu,''))*1000;
}

async function parseDetails(db:Parameters<typeof effectiveRates>[0],fields:ReturnType<typeof reportFields>):Promise<Details|string|undefined> {
  if(!fields) return;
  const {account,construction,premium,time}=fields;
  if(/^низк/iu.test(construction??'')) return 'Низкие стройки не принимаются. Подайте отчёт по средней или высокой стройке.';
  const cooldown=(time??'').replace(/^(\d):/,'0$1:');
  if(!account || account.length>64 || /^[_—–-]+$/u.test(account) || !cooldownPattern.test(cooldown)) {
    return 'Проверьте банковский счёт и окончание КД. Время укажите в формате ЧЧ:ММ.';
  }
  if(/^высок/iu.test(construction??'')) return {account,kind:'high',cooldown};
  if(/^средн/iu.test(construction??'')) return {account,kind:'medium',cooldown};
  if(!construction) {
    const amount=parseAmount(premium);
    if(amount!==undefined) {
      const current=await effectiveRates(db);
      const matches=(['high','medium'] as const).filter(kind=>current[kind].premium===amount);
      if(matches.length===1) return {account,kind:matches[0],cooldown};
    }
  }
  return 'Укажите «Стройка: Средняя» или «Стройка: Высокая». Если типа нет, премия в форме должна совпадать с одной из действующих ставок.';
}

export async function collectGroupReport(pool: Pool, owner: string, input: GroupInput,download?:DownloadScreenshot): Promise<string | undefined> {
  const fields = input.text ? reportFields(input.text) : undefined;
  if (!fields && !input.photo) return;
  return transaction(pool, async db => {
    const company = (await db.query('SELECT group_id,reports_topic FROM company')).rows[0];
    if (company.group_id !== input.chat || (company.reports_topic ?? 0) !== input.topic) return;
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 847))', [String(input.sender)]);
    let actor;
    try {
      actor = await actorFor(db, { id: String(input.sender), name: '' }, owner, true);
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      return fields ? error.message : undefined;
    }
    if (actor.role !== 'deputy') return fields ? 'Отчёт отправляет заместитель с добавленным игровым ником.' : undefined;

    const receipt = await db.query(`INSERT INTO telegram_report_inputs(chat_id,message_id,album_id)
      VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [input.chat,input.messageId,input.albumId ?? null]);
    if (!receipt.rowCount) return;
    if (input.albumId) {
      const completed = await db.query('SELECT 1 FROM telegram_report_inputs WHERE chat_id=$1 AND album_id=$2 AND consumed LIMIT 1', [input.chat,input.albumId]);
      if (completed.rowCount) return;
    }

    const parsed=await parseDetails(db,fields);
    const key = [input.chat,input.topic,actor.id] as const;
    const draft: Draft | undefined = (await db.query(`SELECT details,photos,album_id,
      updated_at > now() - interval '30 minutes' AS fresh
      FROM telegram_report_drafts WHERE chat_id=$1 AND topic_id=$2 AND deputy_id=$3`, [...key])).rows[0];
    const current = draft?.fresh ? draft : undefined;
    const details = typeof parsed === 'string' ? null : parsed ?? current?.details ?? null;
    const album = input.albumId ?? current?.album_id ?? null;
    const newAlbum = input.albumId && current?.album_id && input.albumId !== current.album_id;
    const photos = newAlbum ? [] : current?.photos ?? [];
    if (input.photo) {
      if((input.photo.fileSize??0)>8*1024*1024) return 'JPG-файл должен быть не больше 8 МБ.';
      if (photos.some(photo=>photo.uniqueId===input.photo!.uniqueId)) return 'Нужны два разных скриншота.';
      photos.push({ ...input.photo, messageId:input.messageId });
    }
    photos.sort((first,second)=>first.messageId-second.messageId);
    if (typeof parsed === 'string' || !details || photos.length < 2) {
      await db.query(`INSERT INTO telegram_report_drafts(chat_id,topic_id,deputy_id,details,photos,album_id)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(chat_id,topic_id,deputy_id)
        DO UPDATE SET details=excluded.details,photos=excluded.photos,album_id=excluded.album_id,updated_at=now()`,
        [...key,details,JSON.stringify(photos.slice(0,2)),album]);
      if (typeof parsed === 'string') return parsed;
      if (details && parsed) return 'Форма получена. Пришлите два разных скриншота в эту тему: взятие стройки в офисе и завершение. На обоих должно быть видно /time.';
      if (!details && photos.length === 2) return 'Два скриншота получены. Отправьте текст с банковским счётом, типом стройки или суммой премии и временем КД.';
      return;
    }

    await db.query('SAVEPOINT group_report');
    try {
      await completedReport(db,actor,{ ...details, requestId:randomUUID() }, async()=>Promise.all([prepareReportPhoto(photos[0],download),prepareReportPhoto(photos[1],download)]), {
        sourceChat:input.chat,sourceTopic:input.topic,sourceMessage:photos[0].messageId,
      });
    } catch (error) {
      if (!(error instanceof Problem) || error.status>=500) throw error;
      await db.query('ROLLBACK TO SAVEPOINT group_report');
      await db.query('DELETE FROM telegram_report_drafts WHERE chat_id=$1 AND topic_id=$2 AND deputy_id=$3', [...key]);
      return error.message + ' Отправьте форму и два новых скриншота.';
    }
    if (album) await db.query('UPDATE telegram_report_inputs SET consumed=true WHERE chat_id=$1 AND album_id=$2', [input.chat,album]);
    await db.query('DELETE FROM telegram_report_drafts WHERE chat_id=$1 AND topic_id=$2 AND deputy_id=$3', [...key]);
  });
}
