export type Kind = 'high' | 'medium';
export type Status = 'active' | 'submitted' | 'revision' | 'approved' | 'rejected';
export type Totals = { total: number; high: number; medium: number; revenue: string; rent: string; profit: string; accrued: string; paid: string };
export type Report = {
  id: string; kind: Kind; status: Status; nickname: string; deputy_id: string; started_at: string; ended_at: string | null;
  rent?:string; revenue?:string;
  telegram_chat?: string; telegram_message?: number; source_chat?: string; source_message?: number; paid_amount?: string;
  account: string; cooldown: string | null; balance_before: string | null; balance_after: string | null; version: number; review_note: string;
  comment: string; premium: string | null; paid_at: string | null; authorized_at: string | null; has_end: boolean;
};
export type Warning = { id: number; reason: string; created_at: string };
export type Leave = { id: number; starts_on: string; ends_on: string; note: string };
export type Deputy = {
  account: string; remind_cooldown: boolean;
  telegram_id: string; nickname: string; blocked: boolean; weekly_norm: number;
  approved: number; week: number; warnings: Warning[]; leaves: Leave[];
};
export type Settings = {
  name: string; timezone: string; group_id: string | null; reports_topic: number | null;
  payments_topic: number | null; stats_topic: number | null; stats_hour: number;
};
export type Dashboard = {
  actor: { id: string; name: string; role: 'owner' | 'deputy' };
  company: { name: string; timezone: string };
  rates: Record<Kind, { label: string; revenue: number; rent: number; premium: number }>;
  total: Totals; period: Totals; points: { day: string; value: string; profit: string; premium: string }[];
  active: Report | null; profile: Deputy | null; reports: Report[]; more: boolean; payments: Report[];
  morePayments: boolean; reviewCount: number; serverTime: string;
};
export type Audit = { rows: { id: string; actor: string; action: string; detail: Record<string, unknown>; created_at: string }[]; more: boolean };
type TelegramWebApp = { initData: string; ready: () => void; expand: () => void; setHeaderColor?: (color: string) => void; setBackgroundColor?: (color: string) => void };
export const telegram = (window as Window & { Telegram?: { WebApp?: TelegramWebApp } }).Telegram?.WebApp;
export const initData = telegram?.initData ?? '';
export const botUrl = 'https://t.me/BlackConstructionManagerBot';
export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
async function request(path: string, method: string, values?: object, signal?: AbortSignal) {
  const headers: Record<string,string> = { Authorization: 'tma ' + initData };
  if (values && !(values instanceof FormData)) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api' + path, { method, headers, signal,
    body: values instanceof FormData ? values : values ? JSON.stringify(values) : undefined });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(response.status, body.error ?? 'Ошибка соединения с сервером.');
  }
  return response;
}
export async function api<T = { ok: true }>(path: string, method = 'GET', values?: object, signal?: AbortSignal): Promise<T> {
  return (await request(path, method, values, signal)).json() as Promise<T>;
}
export async function evidence(path: string, signal?: AbortSignal) {
  return (await request(path, 'GET', undefined, signal)).blob();
}
const amount = new Intl.NumberFormat('ru-RU');
export const rub = (value: string | number) => amount.format(Number(value)) + ' ₽';
export const kindLabels: Record<Kind,string> = { high: 'Высокая', medium: 'Средняя' };
export const labels: Record<Status,string> = { active: 'В работе', submitted: 'На проверке', revision: 'Доработка', approved: 'Одобрен', rejected: 'Отклонён' };
export function dt(value: string, timezone?: string) {
  return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).format(new Date(value));
}
