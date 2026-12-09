import { DailyProfit, ReportAmounts, ReportInsights } from './report-insights.js';
import { ProfitComparison } from './profit-comparison.js';
import { DeputyRecords } from './overview.js';
import { ActivityCalendar, Applications, Bonuses, CopyValue, DebtBoard, EvidenceGallery, Ranking, TransferHistory } from './workbench.js';
import { ContestSettingsPanel } from './contest.js';
import { ReportHistoryPanel } from './operations.js';
import { TrainingAssignmentControl } from './training.js';
import { TeamInactivity } from './team-inactivity.js';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Banknote, Building2, Clock3, Settings2, Users, Wallet } from 'lucide-react';
import { api, dt, kindLabels, rub, type Audit, type Dashboard, type Deputy, type Kind, type Report, type Settings } from './api.js';
import { ActionForm, BuildSummary, Chart, Empty, Modal, Notice, Pagination, Panel, Photo, ReportList, StatusChip } from './ui.js';

type Refresh = (message?: string) => Promise<void>;
type SelectReport = (report: Report) => void;

export function ReportDialog({ report, data, close, refresh, next, edit, openReport, openTransfer }: {
  report:Report;data:Dashboard;close:()=>void;refresh:Refresh;next?:()=>Promise<void>;edit?:()=>void;openReport?:(id:string)=>void;openTransfer?:(id:string)=>void;
}) {
  const owner = data.actor.role === 'owner';
  const canReview=owner || Boolean(data.actor.reviewer && data.actor.id!==report.deputy_id);
  const [decision,setDecision] = useState('approved');
  const [note,setNote]=useState('');
  const [undo,setUndo]=useState(false);
  const [advance,setAdvance]=useState(false);
  const [amounts,setAmounts]=useState(false);
  const [defer,setDefer]=useState(false);
  const rate=report.quoted_rates??data.rates[report.kind];
  const waitingMinutes=report.submitted_at?Math.max(0,Math.floor((Date.parse(data.serverTime)-Date.parse(report.submitted_at))/60000)):0;
  return <Modal title={kindLabels[report.kind]+' стройка'} close={close}>
    <div className="report-meta"><StatusChip report={report}/><span>#{report.id.slice(0,8).toUpperCase()} · {report.nickname}</span></div>
    <ol className="report-timeline" aria-label="Статус отчёта"><li className="done">Создан</li><li className={report.ended_at?'done':''}>Отправлен</li><li className={['approved','rejected','revision'].includes(report.status)?'done':''}>{report.status==='rejected'?'Отклонён':report.status==='revision'?'Доработка':'Проверен'}</li><li className={report.paid_at?'done':''}>Выплачен</li></ol><dl className="details">
      {report.ended_at && <div><dt>Дата отчёта</dt><dd>{dt(report.ended_at,data.company.timezone)}</dd></div>}
      <div><dt>Игровой счёт</dt><dd>{report.account}</dd></div>
      {owner&&<><div><dt>Доход</dt><dd>{rub(report.revenue??rate.revenue)}</dd></div><div><dt>Аренда</dt><dd>{rub(report.rent??rate.rent)}</dd></div><div><dt>{report.status==='approved'?'Учтённая чистая прибыль':'Прибыль после одобрения'}</dt><dd>{rub(Number(report.revenue??rate.revenue)-Number(report.rent??rate.rent)-Number(report.premium??rate.premium))}</dd></div></>}
      {report.status==='submitted'&&report.submitted_at&&<div><dt>В очереди</dt><dd>{waitingMinutes>=60?Math.floor(waitingMinutes/60)+' ч ':''}{waitingMinutes%60} мин</dd></div>}
      {report.review_after&&Date.parse(report.review_after)>Date.now()&&<div><dt>Отложен до</dt><dd>{dt(report.review_after,data.company.timezone)}</dd></div>}
      {report.cooldown && <div><dt>Окончание КД</dt><dd>{report.cooldown}</dd></div>}
      <div><dt>{report.premium ? 'Начисленная премия' : 'Премия после одобрения'}</dt><dd>{rub(report.premium ?? rate.premium)}</dd></div>
      {report.quoted_rates&&<div><dt>Премия по ставке при подаче</dt><dd>{rub(report.quoted_rates.premium)}</dd></div>}
      {report.contest_entry && report.status==='approved' && <div><dt>Баллы конкурса</dt><dd>{report.contest_verified?(report.kind==='high'?2:1):0}</dd></div>}
    </dl>
    {(owner||data.actor.id===report.deputy_id)&&<details className="history-item" onToggle={event=>setAmounts(event.currentTarget.open)}>
      <summary>Как посчитана сумма</summary>{amounts&&<ReportAmounts report={report} timezone={data.company.timezone} openTransfer={openTransfer}/>}
    </details>}
    <EvidenceGallery id={report.id} hasEnd={report.has_end}/>
    <div className="finance-links"><CopyValue value={report.account} label="Копировать счёт"/>{(report.source_chat||report.telegram_chat)?.startsWith('-100') && (report.source_message||report.telegram_message) && <a className="secondary" href={'https://t.me/c/'+(report.source_chat||report.telegram_chat)!.slice(4)+'/'+(report.source_message||report.telegram_message)} target="_blank" rel="noreferrer">Открыть в группе ↗</a>}</div>
    {!canReview && report.status==='submitted' && <button className="primary" onClick={edit}>Исправить до проверки</button>}
    {report.comment && <p className="report-note">{report.comment}</p>}
    {report.review_note && <Notice>{report.review_note}</Notice>}
    <ReportHistoryPanel report={report} timezone={data.company.timezone} open={canReview?openReport:undefined}/>
    {canReview && report.status === 'submitted' && <ActionForm label={decision==='approved'?'Одобрить и начислить премию':'Сохранить решение'} submit={async form => {
      const result = await api<{message:string}>('/reports/'+report.id+'/review','POST',{
        decision,version:report.version,note:String(form.get('note')),contestVerified:form.has('contestVerified'),
        photoNotes:{start:String(form.get('startNote')??''),end:String(form.get('endNote')??'')},
      });
      await refresh(result.message);if(advance&&next)await next();else close();
    }}>
      <label>Решение<select value={decision} onChange={event=>setDecision(event.target.value)}><option value="approved">Одобрить</option><option value="revision">На доработку</option><option value="rejected">Отклонить</option></select></label>
      <div className="reason-buttons">{['Не видно завершения','Неверный счёт','Нечитаемый скрин'].map(reason=><button type="button" className="secondary" key={reason} onClick={()=>{setDecision('revision');setNote(reason);}}>{reason}</button>)}</div>
      <label>Комментарий заместителю<textarea name="note" value={note} onChange={e=>setNote(e.target.value)} maxLength={500} rows={2}/></label>
      <details className="history-item"><summary>Замечания к скриншотам</summary>
        <label>К фото начала<textarea name="startNote" maxLength={350} rows={2}/></label>
        <label>К фото завершения<textarea name="endNote" maxLength={350} rows={2}/></label>
      </details>
      {report.contest_entry && decision==='approved' && <label className="checkbox"><input type="checkbox" name="contestVerified"/>
        На обоих скриншотах видно /time. Начислить {report.kind==='high'?2:1} б. в зачёт конкурса
      </label>}
      {next&&<label className="checkbox"><input type="checkbox" checked={advance} onChange={e=>setAdvance(e.target.checked)}/> После решения открыть следующий отчёт</label>}
    </ActionForm>}
    {owner&&report.status==='submitted'&&<>
      <button className="text-button" type="button" onClick={()=>setDefer(!defer)}>Отложить до вечера</button>
      {defer&&<ActionForm label="Отложить проверку" submit={async form=>{
        await api('/reports/'+report.id+'/defer','POST',{version:report.version,date:String(form.get('date')||'')||undefined});
        await refresh('Отчёт отложен');close();
      }}><label>Выбрать дату (по умолчанию ближайшие 22:00)<input name="date" type="date"/></label></ActionForm>}
    </>}
    {owner && report.status==='approved' && !Number(report.paid_amount??0) && !report.paid_at && <>
      <button className="text-button" onClick={()=>setUndo(!undo)}>Отменить ошибочное одобрение</button>
      {undo&&<ActionForm label="Отменить начисление и вернуть на проверку" submit={async form=>{await api('/reports/'+report.id+'/undo','POST',{version:report.version,note:String(form.get('note'))});await refresh('Одобрение отменено');close();}}><label>Причина отмены<textarea name="note" required maxLength={500}/></label><p className="muted">Премия и прибыль по этому отчёту будут убраны из учёта.</p></ActionForm>}
    </>}
  </Modal>;
}

export function Payments({ data, select, refresh, page, setPage }: {data:Dashboard;select:SelectReport;refresh:Refresh;page:number;setPage:(page:number)=>void}) {
  const [payment,setPayment] = useState<Report|null>(null);
  const owner = data.actor.role==='owner';
  return <><DebtBoard key={data.serverTime} data={data} refresh={refresh}/><Panel title={owner?'Выплаты заместителям':'Мои выплаты'} subtitle="Начисления появляются после одобрения отчёта">
    {!data.payments.length && <Empty icon={Banknote} title="Начислений пока нет"/>}
    <div className="report-list">{data.payments.map(report => <div className="list-row payment" key={report.id}>
      <button className="payment-name" onClick={()=>select(report)}><span className="metric-icon green"><Banknote size={18}/></span>
        <span className="row-label"><strong>{report.nickname} · {kindLabels[report.kind]}</strong>
        <small>{report.paid_at ? 'Выплачено '+dt(report.paid_at,data.company.timezone) : report.authorized_at ? 'Разрешена, ожидает перевода' : 'Начислено'}</small></span></button>
      <strong className="money">{rub(report.paid_at?Number(report.premium):Number(report.premium)-Number(report.paid_amount??0))}</strong>
      {owner && !report.paid_at && <button className="secondary" onClick={()=>setPayment(report)}>{report.authorized_at?'Подтвердить':'Разрешить'}</button>}
    </div>)}</div>
    <Pagination page={page} more={data.morePayments} onChange={setPage}/>
    {payment && <Modal title={payment.authorized_at?'Подтвердить выплату':'Разрешить выплату'} close={()=>setPayment(null)}>
      <p className="report-note">{payment.nickname} · {rub(payment.premium!)}</p>
      <ActionForm label={payment.authorized_at?'Подтвердить перевод':'Разрешить выплату'} submit={async () => {
        await api(`/payouts/${payment.id}/${payment.authorized_at?'pay':'authorize'}`,'POST',{});
        await refresh(payment.authorized_at?'Выплата подтверждена':'Выплата разрешена');setPayment(null);
      }}>{payment.authorized_at && <label className="checkbox"><input type="checkbox" required/> Деньги переведены заместителю в игре</label>}</ActionForm>
    </Modal>}
  </Panel><Bonuses timezone={data.company.timezone}/><TransferHistory updated={data.serverTime} timezone={data.company.timezone} canDispute={!owner}/></>;
}

function useResource<T>(path: string) {
  const [value,setValue] = useState<T>();
  const [error,setError] = useState('');
  async function reload() { setValue(await api<T>(path)); }
  useEffect(() => {
    const ctrl = new AbortController();
    setError('');
    api<T>(path,'GET',undefined,ctrl.signal).then(setValue).catch(error => { if (!ctrl.signal.aborted) setError(error.message); });
    return () => ctrl.abort();
  },[path]);
  return {value,error,reload};
}
function ResourceState({ error }: {error:string}) { return error ? <Notice>{error}</Notice> : <p className="muted" role="status">Загрузка…</p>; }
export function Team({ timezone, notify, previewTraining, section }: {
  timezone:string;notify:(message:string)=>void;previewTraining:()=>void;section?:string|null;
}) {
  const {value,error,reload:reloadTeam} = useResource<Deputy[]>('/owner/team');
  const [revision,setRevision]=useState(0);
  const applications=useRef<HTMLDivElement>(null);
  const inactivity=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const target=section==='applications'?applications.current:section==='inactivity'?inactivity.current:null;
    target?.scrollIntoView({block:'start'});
  },[section]);
  const [deleting,setDeleting]=useState(false);
  const [editing,setEditing] = useState<string|null>(null);
  const [tab,setTab] = useState<'profile'|'warning'|'leave'>('profile');
  const [remove,setRemove] = useState<{table:string;id:number}|null>(null);
  const deputy = value?.find(item=>item.telegram_id===editing);
  const base = deputy && '/owner/team/'+deputy.telegram_id;
  async function reload() {
    await reloadTeam();
    setRevision(current=>current+1);
  }
  function edit(id: string) {
    setDeleting(false);setTab('profile');setRemove(null);setEditing(id);
    if(id!=='new') void reload().catch(error=>notify(error.message));
  }
  return <><div ref={applications} className="deep-linked-panel"><Applications timezone={timezone} onAccepted={()=>void reload()}/></div>
    <div ref={inactivity} className="deep-linked-panel"><TeamInactivity timezone={timezone} open={edit} revision={revision}/></div>
    <Panel title="Заместители" subtitle="Рейтинг по числу одобренных строек"
    action={<div className="broadcast-buttons"><button className="secondary" onClick={previewTraining}>Посмотреть обучение</button>
      <button className="primary" onClick={()=>edit('new')}>Добавить</button></div>}>
    {!value && <ResourceState error={error}/>}
    {value?.length===0 && <Empty icon={Users} title="Заместителей пока нет" note="Добавьте сотрудника по его Telegram ID."/>}
    <div className="report-list">{value?.map((item,i)=><button className="list-row" key={item.telegram_id} onClick={()=>edit(item.telegram_id)}>
      <span className="rank">{i+1}</span><span className="row-label"><strong>{item.nickname}</strong><small>{item.blocked?'Заблокирован':`Неделя: ${item.week} / ${item.weekly_norm}`}</small></span>
      <strong>{item.approved}</strong><ArrowRight size={17} className="muted"/>
    </button>)}</div>
    {editing && <Modal title={deputy?.nickname ?? 'Добавить заместителя'} close={()=>setEditing(null)}>
      {deputy && <div className="segments form-tabs">{([['profile','Профиль'],['warning','Предупреждение'],['leave','Отпуск']] as const).map(([id,label])=><button key={id} className={tab===id?'current':''} onClick={()=>{setTab(id);setRemove(null);}}>{label}</button>)}</div>}
      {tab==='profile' && !remove && <ActionForm key={editing} submit={async form=>{
        await api(base||'/owner/team',deputy?'PATCH':'POST',{telegramId:String(form.get('telegramId')??''),nickname:String(form.get('nickname')),weeklyNorm:Number(form.get('norm')),blocked:form.has('blocked')});
        await reload();notify(deputy?'Профиль сохранён':'Заместитель добавлен');setEditing(null);
      }}>
        <label>Telegram ID<input name="telegramId" inputMode="numeric" pattern="[1-9][0-9]{0,15}" required disabled={!!deputy} defaultValue={deputy?.telegram_id}/></label>
        <label>Игровой ник<input name="nickname" required maxLength={40} defaultValue={deputy?.nickname}/></label>
        <label>Норма в неделю<input name="norm" type="number" min="0" max="1000" required defaultValue={deputy?.weekly_norm ?? 5}/></label>
        {deputy&&<label className="checkbox"><input type="checkbox" name="blocked" defaultChecked={deputy.blocked}/> Заблокировать доступ</label>}
      </ActionForm>}
      {tab==='profile'&&!remove&&deputy&&!deputy.blocked&&<TrainingAssignmentControl
        key={deputy.telegram_id} deputy={deputy.telegram_id} initial={deputy.training??null} timezone={timezone}
        onAssigned={()=>void reload().catch(error=>notify(error.message))}/>}
      {tab==='warning' && base && <ActionForm key="warning" label="Добавить предупреждение" submit={async form=>{
        await api(base+'/warning','POST',{reason:String(form.get('reason'))});await reload();setTab('profile');notify('Предупреждение добавлено');
      }}><label>Причина<textarea name="reason" required maxLength={500} rows={3}/></label></ActionForm>}
      {tab==='leave' && base && <ActionForm key="leave" label="Добавить отпуск" submit={async form=>{
        await api(base+'/leave','POST',{start:String(form.get('start')),end:String(form.get('end')),note:String(form.get('note'))});await reload();setTab('profile');notify('Отпуск добавлен');
      }}><label>Дата начала<input type="date" name="start" required/></label><label>Дата окончания<input type="date" name="end" required/></label><label>Примечание<input name="note" maxLength={250}/></label></ActionForm>}
      {remove && base && <ActionForm key={remove.table+remove.id} label={remove.table==='warnings'?'Снять предупреждение':'Отменить отпуск'} submit={async()=>{
        await api(`${base}/${remove.table}/${remove.id}`,'DELETE');await reload();setRemove(null);notify('Запись удалена');
      }}><button type="button" className="secondary" onClick={()=>setRemove(null)}>Назад</button></ActionForm>}
      {deputy && <><button className="danger-button" onClick={()=>setDeleting(!deleting)}>Удалить сотрудника</button>{deleting&&<ActionForm label="Удалить из команды" submit={async()=>{await api(base!,'DELETE');await reload();setEditing(null);notify('Доступ закрыт. История сохранена.');}}><p>Удалить {deputy.nickname}? Доступ будет закрыт. Отчёты и задолженность сохранятся.</p><label className="checkbox"><input type="checkbox" required/> Подтверждаю удаление из команды</label></ActionForm>}</>}
      {deputy && <DeputyRecords deputy={deputy} timezone={timezone} remove={(table,id)=>{setTab('profile');setRemove({table,id});}}/>}
    </Modal>}
  </Panel></>;
}

export function SettingsPage({ refresh }: {refresh:Refresh}) {
  const {value,error,reload} = useResource<Settings>('/owner/settings');
  if (!value) return <ResourceState error={error}/>;
  return <><Panel title="Компания и Telegram" subtitle="Приглашения, темы группы и расписание сводок" action={<Settings2 size={20} className="muted"/>}>
    <ActionForm key={[value.group_id,value.reports_topic,value.payments_topic,value.stats_topic].join(':')} submit={async form => {
      const read = (key:string)=>String(form.get(key)??'').trim();
      const topic = (key:string)=>read(key)?Number(read(key)):null;
      await api('/owner/settings','PUT',{name:read('name'),timezone:read('timezone'),groupId:read('group')||null,groupInviteUrl:read('invite'),
        reportsTopic:topic('reports'),paymentsTopic:topic('payments'),statsTopic:topic('stats'),statsHour:Number(read('hour'))});
      await refresh('Настройки сохранены');
    }}>
      <label>Название компании<input name="name" defaultValue={value.name} maxLength={60} required/></label>
      <label>Часовой пояс<input name="timezone" defaultValue={value.timezone} required placeholder="Europe/Moscow"/></label>
      <label>ID группы<input name="group" defaultValue={value.group_id??''} placeholder="-100…" pattern="-[0-9]{1,16}"/></label>
      <label>Ссылка-приглашение в группу<input name="invite" type="url" defaultValue={value.group_invite_url} placeholder="https://t.me/+…" maxLength={155}/></label>
      <p className="muted">Ссылка для личного сообщения после одобрения заявки. Если включены индивидуальные приглашения, эта ссылка используется, когда Telegram не может выдать индивидуальную.</p>
      <p className="muted">Отправьте /id боту в нужной теме. Для автоматического создания выдайте боту право «Управление темами». Сводки и выплаты не отправляются в General.</p>
      <div className="form-grid">{([['reports','Отчёты',value.reports_topic],['payments','Выплаты',value.payments_topic],['stats','Сводки',value.stats_topic]] as const).map(([key,title,topic])=>
        <label key={key}>Тема «{title}»<input name={key} type="number" min="1" defaultValue={topic??''}/></label>)}</div>
      <label>Час сводки (0–23)<input name="hour" type="number" min="0" max="23" required defaultValue={value.stats_hour}/></label>
    </ActionForm>
    <div className="topic-setup"><ActionForm label="Создать и подключить темы Telegram" submit={async()=>{await api('/owner/topics','POST',{});await reload();await refresh('Темы подключены');}}><p className="muted">Сначала сохраните ID группы. Бот создаст только недостающие темы, уже назначенные сохранит.</p></ActionForm></div>
  </Panel><ContestSettingsPanel settings={value.contest_settings} refresh={refresh}/></>;
}

const detailLabels: Record<string,string> = {
  report:'Отчёт', kind:'Тип', note:'Примечание', amount:'Сумма', deputy:'Заместитель',
  nickname:'Игровой ник', weeklyNorm:'Норма в неделю', blocked:'Доступ заблокирован',
  reason:'Причина', start:'Начало', end:'Окончание', record:'Запись', name:'Компания', timezone:'Часовой пояс',
  groupId:'Группа', reportsTopic:'Тема отчётов', paymentsTopic:'Тема выплат', statsTopic:'Тема сводок', statsHour:'Час сводки',
};
export function History({ timezone }: {timezone:string}) {
  const [page,setPage] = useState(0);
  const {value,error} = useResource<Audit>('/owner/audit?page='+page);
  return <Panel title="История действий" subtitle="Изменения по отчётам, выплатам и команде">
    {!value && <ResourceState error={error}/>}
    {value?.rows.length===0 && <Empty icon={Clock3} title="История пока пуста"/>}
    <div className="report-list">{value?.rows.map(item=><details className="history-item" key={item.id}>
      <summary><strong>{item.action}</strong><small>{dt(item.created_at,timezone)}</small></summary>
      <dl className="details"><div><dt>Telegram ID автора</dt><dd>{item.actor}</dd></div>
        {Object.entries(item.detail).map(([key,value])=><div key={key}><dt>{detailLabels[key]??key}</dt><dd>{key==='amount'?rub(String(value)):key==='kind'?kindLabels[value as Kind]:typeof value==='boolean'?value?'Да':'Нет':String(value??'—')}</dd></div>)}</dl>
    </details>)}</div>
    <Pagination page={page} more={value?.more??false} onChange={setPage}/>
  </Panel>;
}


export function AnalyticsPage({data,days,setDays,select}: {data:Dashboard;days:number;setDays:(days:number)=>void;select:(r:Report)=>void}) {
  const personal=data.actor.role==='deputy';
  const revenue=Number(data.period.revenue), premium=Number(data.period.accrued), rent=Number(data.period.rent);
  return <>
    {!personal&&<ProfitComparison data={data}/>}
    <Panel title={personal?'Моя статистика':'Результаты компании'} subtitle={`За последние ${days} дней · по одобренным отчётам`} action={<div className="segments">{[7,30,90].map(n=><button key={n} className={n===days?'current':''} aria-pressed={n===days} onClick={()=>setDays(n)}>{n} дн.</button>)}</div>}>
      <div className="analytics-highlight"><span>{personal?'Начислено премий':'Прибыль владельца'}</span><strong>{rub(personal?premium:revenue-rent-premium)}</strong><small>{data.period.total} одобренных строек за период</small></div>
      <dl className="details finance-details">{!personal&&<><div><dt>Оборот</dt><dd>{rub(revenue)}</dd></div><div><dt>Аренда</dt><dd>{rub(rent)}</dd></div></>}
        <div><dt>Начислено премий</dt><dd>{rub(premium)}</dd></div><div><dt>Средняя {personal?'премия':'прибыль'} за стройку</dt><dd>{rub(data.period.total?Math.round((personal?premium:revenue-rent-premium)/data.period.total):0)}</dd></div><div><dt>Ожидает проверки сейчас</dt><dd>{data.reviewCount}</dd></div></dl>
    </Panel>
    <DailyProfit data={data}/>
    <div className="analytics"><Chart data={data} days={days} setDays={setDays}/><BuildSummary data={data}/></div>
    {!personal&&<ReportInsights data={data}/>}
    <ActivityCalendar data={data} select={select}/><Ranking showProfit={!personal}/>
    <Panel title={personal?'Премии по типам стройки':'Экономика строек'} subtitle="Фиксированные ставки компании"><div className="rate-grid">
      {(['high','medium'] as const).map(kind=>{const rate=data.rates[kind];return <div className="rate-card" key={kind}>
        <Building2 size={25}/><h3>{kindLabels[kind]} стройка</h3><dl className="details">
          {!personal&&<><div><dt>Доход</dt><dd>{rub(rate.revenue)}</dd></div><div><dt>Аренда</dt><dd>{rub(rate.rent)}</dd></div></>}
          <div><dt>Премия</dt><dd>{rub(rate.premium)}</dd></div>
          {!personal&&<div><dt>Прибыль владельца</dt><dd>{rub(rate.revenue-rate.rent-rate.premium)}</dd></div>}
        </dl></div>;})}
    </div></Panel>
  </>;
}
