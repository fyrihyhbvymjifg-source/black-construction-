import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Banknote, Building2, ClipboardList, Clock3, Landmark, Settings2, TrendingUp, Users, Wallet } from 'lucide-react';
import { api, dt, kindLabels, rub, type Audit, type Dashboard, type Deputy, type Kind, type Report, type Settings } from './api.js';
import { ActionForm, BuildSummary, Chart, Empty, Metric, Modal, Notice, Pagination, Panel, Photo, ReportList, StatusChip, Timer } from './ui.js';

type Refresh = (message?: string) => Promise<void>;
type SelectReport = (report: Report) => void;

export function Overview({ data, days, setDays, select, openReports, take, offset }: {
  data?: Dashboard; days: number; setDays: (n:number)=>void; select:SelectReport; openReports:()=>void; take:()=>void; offset:number;
}) {
  const personal = data?.actor.role === 'deputy';
  const total = data?.total;
  const active = data?.active;
  return <>
    <div className="metrics">
      {personal ? <>
        <Metric icon={TrendingUp} label="Начислено премий" value={Number(total?.accrued)} note="По одобренным отчётам"/>
        <Metric icon={Banknote} label="Выплачено" value={Number(total?.paid)} note="Подтверждено в игре" tone="blue"/>
        <Metric icon={Wallet} label="Ожидает выплаты" value={Number(total?.accrued)-Number(total?.paid)} note="Начисленные премии к выплате" tone="green"/>
      </> : <>
        <Metric icon={TrendingUp} label="Общая прибыль" value={total && Number(total.revenue)-Number(total.accrued)} note="Оборот за вычетом премий"/>
        <Metric icon={Landmark} label="Оборот компании" value={total && Number(total.revenue)} note="Доход по одобренным стройкам" tone="blue"/>
        <Metric icon={Wallet} label="Казна компании" value={total && Number(total.revenue)-Number(total.paid)} note="Оборот за вычетом выплат" tone="green"/>
      </>}
    </div>
    {personal && <Panel title={active ? 'Текущая стройка' : 'Новая стройка'} subtitle={active ? kindLabels[active.kind] + ' · ' + dt(active.started_at,data?.company.timezone) : 'Выберите тип и загрузите скриншот начала'}
      action={<button className="primary" onClick={active ? () => select(active) : take}>{active ? 'Подать отчёт' : 'Взять стройку'}<ArrowRight size={17}/></button>}>
      {active && <div className="active-timer"><Clock3 size={21}/><Timer start={active.started_at} offset={offset}/></div>}
    </Panel>}
    <div className="analytics"><Chart data={data} days={days} setDays={setDays}/><BuildSummary data={data}/></div>
    <Panel title="Последние отчёты" subtitle="Статусы и история строительных работ" action={<button className="text-button" onClick={openReports}>Все отчёты <ArrowRight size={17}/></button>}>
      {data ? <ReportList reports={data.reports.slice(0,4)} timezone={data.company.timezone} select={select}/> :
        <Empty title="Войдите, чтобы просмотреть отчёты" icon={ClipboardList}/>}
    </Panel>
    {data?.profile && <Panel title="Моя норма" subtitle="Одобренные стройки за текущую неделю"><DeputyRecords deputy={data.profile} timezone={data.company.timezone}/></Panel>}
  </>;
}

function fileValues(form: FormData) {
  for (const [name,value] of [...form]) {
    if (value instanceof File && !value.size) form.delete(name);
    if (value instanceof File && value.size > 8*1024*1024) throw new Error('Размер скриншота превышает 8 МБ.');
  }
  return form;
}
export function TakeDialog({ data, close, refresh }: {data:Dashboard;close:()=>void;refresh:Refresh}) {
  const requestId = useRef(crypto.randomUUID());
  const [kind,setKind] = useState<Kind>('high');
  return <Modal title="Взять стройку" close={close}><ActionForm label="Начать стройку" submit={async form => {
    form.set('requestId',requestId.current); form.set('kind',kind);
    await api('/reports','POST',fileValues(form)); await refresh('Стройка начата'); close();
  }}>
    <div className="kind-picker">{(['high','medium'] as const).map(item => <button type="button" className={kind===item?'selected':''} key={item} onClick={() => setKind(item)} aria-pressed={kind===item}>
      <Building2 size={19}/><strong>{kindLabels[item]}</strong><small>Премия {rub(data.rates[item].premium)}</small>
    </button>)}</div>
    <label>Игровой банковский счёт<input name="account" required maxLength={64}/></label>
    <label>Баланс до начала, ₽<input name="balanceBefore" inputMode="numeric" pattern="[0-9]{1,12}" required/></label>
    <label>Скриншот начала<input name="start" type="file" accept="image/png,image/jpeg,image/webp" required/></label>
  </ActionForm></Modal>;
}

export function ReportDialog({ report, data, close, refresh, offset }: {report:Report;data:Dashboard;close:()=>void;refresh:Refresh;offset:number}) {
  const owner = data.actor.role === 'owner';
  const canSubmit = !owner && ['revision','active'].includes(report.status);
  const revise = report.status === 'revision';
  const [decision,setDecision] = useState('approved');
  return <Modal title={kindLabels[report.kind]+' стройка'} close={close}>
    <div className="report-meta"><StatusChip report={report}/><span>#{report.id.slice(0,8).toUpperCase()} · {report.nickname}</span></div>
    <dl className="details">
      <div><dt>Начало</dt><dd>{dt(report.started_at,data.company.timezone)}</dd></div>
      <div><dt>{report.ended_at ? 'Завершение' : 'Таймер'}</dt><dd>{report.ended_at ? dt(report.ended_at,data.company.timezone) : <Timer start={report.started_at} offset={offset}/>}</dd></div>
      <div><dt>Игровой счёт</dt><dd>{report.account}</dd></div>
      <div><dt>Баланс до начала</dt><dd>{rub(report.balance_before)}</dd></div>
      {report.balance_after !== null && <div><dt>Баланс после</dt><dd>{rub(report.balance_after)}</dd></div>}
      <div><dt>{report.premium ? 'Начисленная премия' : 'Премия после одобрения'}</dt><dd>{rub(report.premium ?? data.rates[report.kind].premium)}</dd></div>
    </dl>
    <div className="photos"><Photo id={report.id} stage="start"/>{report.has_end && <Photo id={report.id} stage="end"/>}</div>
    {report.comment && <p className="report-note">{report.comment}</p>}
    {report.review_note && <Notice>{report.review_note}</Notice>}
    {canSubmit && <ActionForm label="Отправить на проверку" submit={async form => {
      form.set('version', String(report.version));
      await api('/reports/'+report.id+'/submit','POST',fileValues(form));
      await refresh('Отчёт отправлен');close();
    }}>
      {revise && <label>Новый скриншот начала<input type="file" name="start" accept="image/png,image/jpeg,image/webp"/></label>}
      <label>{revise ? 'Новый скриншот завершения' : 'Скриншот завершения'}<input type="file" name="end" accept="image/png,image/jpeg,image/webp" required={!revise}/></label>
      <label>Баланс после стройки, ₽<input name="balanceAfter" inputMode="numeric" pattern="[0-9]{1,12}" required defaultValue={report.balance_after ?? ''}/></label>
      <label>Комментарий<textarea name="comment" rows={2} maxLength={750} defaultValue={report.comment}/></label>
    </ActionForm>}
    {owner && report.status === 'submitted' && <ActionForm label={decision==='approved'?'Одобрить и начислить премию':'Сохранить решение'} submit={async form => {
      const result = await api<{message:string}>('/reports/'+report.id+'/review','POST',{decision,version:report.version,note:String(form.get('note'))});
      await refresh(result.message);close();
    }}>
      <label>Решение<select value={decision} onChange={event=>setDecision(event.target.value)}><option value="approved">Одобрить</option><option value="revision">На доработку</option><option value="rejected">Отклонить</option></select></label>
      <label>Комментарий заместителю<textarea name="note" maxLength={500} rows={2}/></label>
    </ActionForm>}
  </Modal>;
}

export function Payments({ data, select, refresh, page, setPage }: {data:Dashboard;select:SelectReport;refresh:Refresh;page:number;setPage:(page:number)=>void}) {
  const [payment,setPayment] = useState<Report|null>(null);
  const owner = data.actor.role==='owner';
  return <Panel title={owner?'Выплаты заместителям':'Мои выплаты'} subtitle="Начисления появляются после одобрения отчёта">
    {!data.payments.length && <Empty icon={Banknote} title="Начислений пока нет"/>}
    <div className="report-list">{data.payments.map(report => <div className="list-row payment" key={report.id}>
      <button className="payment-name" onClick={()=>select(report)}><span className="metric-icon green"><Banknote size={18}/></span>
        <span className="row-label"><strong>{report.nickname} · {kindLabels[report.kind]}</strong>
        <small>{report.paid_at ? 'Выплачено '+dt(report.paid_at,data.company.timezone) : report.authorized_at ? 'Разрешена, ожидает перевода' : 'Начислено'}</small></span></button>
      <strong className="money">{rub(report.premium!)}</strong>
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
  </Panel>;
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
function DeputyRecords({ deputy, timezone, remove }: {deputy:Deputy;timezone:string;remove?:(table:string,id:number)=>void}) {
  return <><div className="team-norm"><span>Норма на неделю</span><strong>{deputy.week} / {deputy.weekly_norm}</strong></div>
    <div className="progress"><span className="gold-fill" style={{width:Math.min(100,deputy.week/Math.max(1,deputy.weekly_norm)*100)+'%'}}/></div>
    <div className="records"><div><h3>Предупреждения</h3>{deputy.warnings.length ? deputy.warnings.map(item=><div className="record" key={item.id}>
      <span>{item.reason}<small>{dt(item.created_at,timezone)}</small></span>{remove && <button className="text-button" onClick={()=>remove('warnings',item.id)}>Снять</button>}</div>) : <p className="muted">Нет предупреждений</p>}</div>
    <div><h3>Отпуска</h3>{deputy.leaves.length ? deputy.leaves.map(item=><div className="record" key={item.id}>
      <span>{item.starts_on} — {item.ends_on}<small>{item.note}</small></span>{remove && <button className="text-button" onClick={()=>remove('leaves',item.id)}>Отменить</button>}</div>) : <p className="muted">Нет записей</p>}</div></div></>;
}

export function Team({ timezone, notify }: {timezone:string;notify:(message:string)=>void}) {
  const {value,error,reload} = useResource<Deputy[]>('/owner/team');
  const [editing,setEditing] = useState<string|null>(null);
  const [tab,setTab] = useState<'profile'|'warning'|'leave'>('profile');
  const [remove,setRemove] = useState<{table:string;id:number}|null>(null);
  const deputy = value?.find(item=>item.telegram_id===editing);
  const base = deputy && '/owner/team/'+deputy.telegram_id;
  function edit(id: string) { setTab('profile');setRemove(null);setEditing(id); }
  return <Panel title="Заместители" subtitle="Рейтинг по числу одобренных строек"
    action={<button className="primary" onClick={()=>edit('new')}>Добавить</button>}>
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
      {tab==='warning' && base && <ActionForm key="warning" label="Добавить предупреждение" submit={async form=>{
        await api(base+'/warning','POST',{reason:String(form.get('reason'))});await reload();setTab('profile');notify('Предупреждение добавлено');
      }}><label>Причина<textarea name="reason" required maxLength={500} rows={3}/></label></ActionForm>}
      {tab==='leave' && base && <ActionForm key="leave" label="Добавить отпуск" submit={async form=>{
        await api(base+'/leave','POST',{start:String(form.get('start')),end:String(form.get('end')),note:String(form.get('note'))});await reload();setTab('profile');notify('Отпуск добавлен');
      }}><label>Дата начала<input type="date" name="start" required/></label><label>Дата окончания<input type="date" name="end" required/></label><label>Примечание<input name="note" maxLength={250}/></label></ActionForm>}
      {remove && base && <ActionForm key={remove.table+remove.id} label={remove.table==='warnings'?'Снять предупреждение':'Отменить отпуск'} submit={async()=>{
        await api(`${base}/${remove.table}/${remove.id}`,'DELETE');await reload();setRemove(null);notify('Запись удалена');
      }}><button type="button" className="secondary" onClick={()=>setRemove(null)}>Назад</button></ActionForm>}
      {deputy && <DeputyRecords deputy={deputy} timezone={timezone} remove={(table,id)=>{setTab('profile');setRemove({table,id});}}/>}
    </Modal>}
  </Panel>;
}

export function SettingsPage({ refresh }: {refresh:Refresh}) {
  const {value,error} = useResource<Settings>('/owner/settings');
  if (!value) return <ResourceState error={error}/>;
  return <Panel title="Компания и Telegram" subtitle="Темы группы и расписание сводок" action={<Settings2 size={20} className="muted"/>}>
    <ActionForm submit={async form => {
      const read = (key:string)=>String(form.get(key)??'').trim();
      const topic = (key:string)=>read(key)?Number(read(key)):null;
      await api('/owner/settings','PUT',{name:read('name'),timezone:read('timezone'),groupId:read('group')||null,
        reportsTopic:topic('reports'),paymentsTopic:topic('payments'),statsTopic:topic('stats'),statsHour:Number(read('hour'))});
      await refresh('Настройки сохранены');
    }}>
      <label>Название компании<input name="name" defaultValue={value.name} maxLength={60} required/></label>
      <label>Часовой пояс<input name="timezone" defaultValue={value.timezone} required placeholder="Europe/Moscow"/></label>
      <label>ID группы<input name="group" defaultValue={value.group_id??''} placeholder="-100…" pattern="-[0-9]{1,16}"/></label>
      <p className="muted">Отправьте /id боту в нужной теме. Пустое поле темы означает общую ленту.</p>
      <div className="form-grid">{([['reports','Отчёты',value.reports_topic],['payments','Выплаты',value.payments_topic],['stats','Сводки',value.stats_topic]] as const).map(([key,title,topic])=>
        <label key={key}>Тема «{title}»<input name={key} type="number" min="1" defaultValue={topic??''}/></label>)}</div>
      <label>Час сводки (0–23)<input name="hour" type="number" min="0" max="23" required defaultValue={value.stats_hour}/></label>
    </ActionForm>
  </Panel>;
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
