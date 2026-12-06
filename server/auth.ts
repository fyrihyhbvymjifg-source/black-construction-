import { createHmac, timingSafeEqual } from 'node:crypto';

export class Problem extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function telegramIdentity(raw: string, token: string, now = Date.now()) {
  const invalid = () => new Problem(401, 'Откройте приложение через Telegram.');
  if (!raw || raw.length > 8192) throw invalid();
  const data = new URLSearchParams(raw);
  if (new Set(data.keys()).size !== [...data.keys()].length) throw invalid();
  const hash = data.get('hash') ?? '';
  if (!/^[\da-f]{64}$/i.test(hash)) throw invalid();
  data.delete('hash');
  const canonical = [...data].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`).join('\n');
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  const expected = createHmac('sha256', key).update(canonical).digest();
  if (!timingSafeEqual(Buffer.from(hash, 'hex'), expected)) throw invalid();
  const stamp = data.get('auth_date') ?? '';
  const age = Math.floor(now / 1000) - Number(stamp);
  if (!/^\d+$/.test(stamp) || age < -30 || age > 3600) {
    throw new Problem(401, 'Сессия истекла. Закройте Mini App и откройте снова.');
  }
  try {
    const user = JSON.parse(data.get('user') ?? 'null');
    if (!Number.isSafeInteger(user?.id) || user.id <= 0) throw invalid();
    return { id: String(user.id), name: String(user.first_name ?? '').slice(0, 100) };
  } catch { throw invalid(); }
}
