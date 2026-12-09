export type Kind = 'high' | 'medium';
export type Status = 'active' | 'submitted' | 'revision' | 'approved' | 'rejected';
export type Totals = { total: number; high: number; medium: number; revenue: string; rent: string; profit: string; accrued: string; paid: string };
export type Report = {
  quoted_rates?:{kind:Kind;premium:number;revenue:number;rent:number}|null; review_after?:string|null; submitted_at?:string|null;
  id: string; kind: Kind; status: Status; nickname: string; deputy_id: string; started_at: string; ended_at: string | null;
  rent?:string; revenue?:string;
  telegram_chat?: string; telegram_message?: number; source_chat?: string; source_message?: number; paid_amount?: string;
  account: string; cooldown: string | null; balance_before: string | null; balance_after: string | null; version: number; review_note: string;
  comment: string; premium: string | null; paid_at: string | null; authorized_at: string | null; has_end: boolean;
  contest_entry?:boolean; contest_verified?:boolean;
};
export type Warning = { id: number; reason: string; created_at: string };
export type Leave = { id: number; starts_on: string; ends_on: string; note: string };
export type TrainingAssignment = {id:string;step:number;assigned_at:string;viewed_at:string|null;completed_at:string|null};
export type Deputy = {
  training?:TrainingAssignment|null;
  account: string; remind_cooldown: boolean;
  availability?:string;
  trial_until?:string;trial_goal?:number;trial_done?:number;
  telegram_id: string; nickname: string; blocked: boolean; weekly_norm: number;
  approved: number; week: number; warnings: Warning[]; leaves: Leave[];
};
export type TransferContext = {id:string;amount:string;account:string;created_at:string;has_proof:boolean};
export type Transfer = TransferContext & {nickname:string;dispute_id:string|null;dispute_closed_at:string|null};
export type AnnouncementAction='reports'|'contest'|'payments';
export type Announcement={title:string;body:string;tone:'notice'|'important'|'contest';action:AnnouncementAction|null;expiresAt:string|null;updatedAt:string};
export type ContestSettings = {
  title:string; intro:string; days:number; budget:number; prizes:[number,number,number];
};
export type Settings = {
  name: string; timezone: string; group_id: string | null; reports_topic: number | null;
  group_invite_url: string;
  contest_settings: ContestSettings;
  payments_topic: number | null; stats_topic: number | null; stats_hour: number;
};
export type Dashboard = {
  announcement?:Announcement|null;
  actor: { id: string; name: string; role: 'owner' | 'deputy'; reviewer?:boolean };
  company: { name: string; timezone: string };
  rates: Record<Kind, { label: string; revenue: number; rent: number; premium: number }>;
  total: Totals; period: Totals; points: { day: string; value: string; profit: string; premium: string; rent?:string; count?:number }[];
  rateBreakdown?:{high_revenue:string;medium_revenue:string;high_accrued:string;medium_accrued:string};
  active: Report | null; profile: Deputy | null; reports: Report[]; more: boolean; payments: Report[];
  morePayments: boolean; reviewCount: number; serverTime: string;
};
export type Audit = { rows: { id: string; actor: string; action: string; detail: Record<string, unknown>; created_at: string }[]; more: boolean };
type TelegramWebApp = { initData: string; ready: () => void; expand: () => void; setHeaderColor?: (color: string) => void; setBackgroundColor?: (color: string) => void;
  HapticFeedback?:{impactOccurred?:(kind:'light')=>void;notificationOccurred?:(kind:'success')=>void} };
export const telegram = (window as Window & { Telegram?: { WebApp?: TelegramWebApp } }).Telegram?.WebApp;
export const initData = telegram?.initData ?? '';
export const botUrl = 'https://t.me/BlackConstructionManagerBot';
export function haptic(kind:'light'|'success') {
  try {
    if(kind==='success') telegram?.HapticFeedback?.notificationOccurred?.('success');
    else telegram?.HapticFeedback?.impactOccurred?.('light');
  } catch { /* Older Telegram webviews may reject unsupported feedback. */ }
}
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
export function uploadEvidence(stage:'start'|'end',key:string,file:File,progress:(percent:number)=>void,signal:AbortSignal) {
  return new Promise<void>((resolve,reject)=>{
    if(signal.aborted) {reject(signal.reason);return;}
    const request=new XMLHttpRequest();
    const stop=()=>request.abort();
    const retry=()=>reject(new Error('Связь прервалась. Повторите отправку, уже загруженные файлы сохранятся.'));
    request.open('POST','/api/evidence/stage/'+stage+'/'+key);
    request.setRequestHeader('Authorization','tma '+initData);
    request.timeout=60_000;
    request.upload.onprogress=event=>{if(event.lengthComputable) progress(Math.min(99,Math.round(event.loaded/event.total*100)));};
    request.onload=()=>{
      if(request.status>=200 && request.status<300) {progress(100);resolve();return;}
      let message='Не удалось загрузить файл.';
      try {message=JSON.parse(request.responseText).error??message;} catch { /* Non-JSON gateway error. */ }
      reject(new ApiError(request.status,message));
    };
    request.onerror=retry;request.ontimeout=retry;
    request.onabort=()=>reject(signal.reason);
    request.onloadend=()=>signal.removeEventListener('abort',stop);
    signal.addEventListener('abort',stop,{once:true});
    const form=new FormData();form.set('file',file);request.send(form);
  });
}
const amount = new Intl.NumberFormat('ru-RU');
export const rub = (value: string | number) => amount.format(Number(value)) + ' ₽';
export function localDateTime(value:string|null|undefined,timezone:string) {
  return value?new Intl.DateTimeFormat('sv-SE',{
    timeZone:timezone,dateStyle:'short',timeStyle:'short',hourCycle:'h23',
  }).format(new Date(value)).replace(' ','T'):'';
}
export const kindLabels: Record<Kind,string> = { high: 'Высокая', medium: 'Средняя' };
export const labels: Record<Status,string> = { active: 'В работе', submitted: 'На проверке', revision: 'Доработка', approved: 'Одобрен', rejected: 'Отклонён' };
export function dt(value: string, timezone?: string) {
  return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).format(new Date(value));
}
