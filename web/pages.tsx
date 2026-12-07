import { ActivityCalendar, Applications, Bonuses, CopyValue, DebtBoard, EvidenceGallery, Ranking, TransferHistory } from './workbench.js';
import { ContestSettingsPanel } from './contest.js';
import { ReportHistoryPanel } from './operations.js';
import { useEffect, useState } from 'react';
import { ArrowRight, Banknote, Building2, ClipboardList, Clock3, Landmark, Settings2, TrendingUp, Users, Wallet } from 'lucide-react';
import { api, dt, kindLabels, rub, type Audit, type Dashboard, type Deputy, type Kind, type Report, type Settings } from './api.js';
import { ActionForm, BuildSummary, Chart, Empty, Metric, Modal, Notice, Pagination, Panel, Photo, ReportList, StatusChip } from './ui.js';

type Refresh = (message?: string) => Promise<void>;
type SelectReport = (report: Report) => void;

type FinanceMetric = 'profit'|'revenue'|'treasury'|'owed'|'accrued'|'paid';

export function Overview({ data, days, setDays, select, openReports, openApproved, openPayments, take }: {
  data?: Dashboard; days: number; setDays: (n:number)=>void; select:SelectReport; openReports:()=>void;
  openApproved:()=>void;openPayments:()=>void;take:()=>void;
}) {
  const personal = data?.actor.role === 'deputy';
  const [detail,setDetail] = useState<FinanceMetric|null>(null);
  const total = data?.total;
  const active = data?.active;
  const revenue = Number(total?.revenue ?? 0);
  const rent = Number(total?.rent ?? 0);
  const accrued = Number(total?.accrued ?? 0);
  const paid = Number(total?.paid ?? 0);
  const metrics = {
    profit:{icon:TrendingUp,label:'Общая прибыль',note:'Доход минус аренда и премии',value:revenue-rent-accrued,tone:'gold',
      rows:[['Оборот',revenue],['Аренда',rent],['Начислено премий',accrued]]},
    revenue:{icon:Landmark,label:'Оборот компании',note:'Доход по одобренным стройкам',value:revenue,tone:'blue',
      rows:[['Высокие стройки',Number(data?.rateBreakdown?.high_revenue??0)],['Средние стройки',Number(data?.rateBreakdown?.medium_revenue??0)]]},
    treasury:{icon:Wallet,label:'Казна компании',note:'Доход минус аренда и выплаты',value:revenue-rent-paid,tone:'green',
      rows:[['Оборот',revenue],['Аренда',rent],['Выплачено в игре',paid],['Осталось выплатить',accrued-paid]]},
    owed:{icon:Banknote,label:personal?'Ожидает выплаты':'К выплате',note:personal?'Начисленные премии к выплате':'Долг перед заместителями',value:accrued-paid,tone:'blue',
      rows:[['Начислено премий',accrued],['Выплачено в игре',paid]]},
    accrued:{icon:TrendingUp,label:'Начислено премий',note:'По одобренным отчётам',value:accrued,tone:'gold',
      rows:[['Высокие стройки',Number(data?.rateBreakdown?.high_accrued??0)],['Средние стройки',Number(data?.rateBreakdown?.medium_accrued??0)]]},
    paid:{icon:Banknote,label:'Выплачено',note:'Подтверждено в игре',value:paid,tone:'green',
      rows:[['Начислено премий',accrued],['Осталось выплатить',accrued-paid]]},
  } satisfies Record<FinanceMetric,{icon:typeof TrendingUp;label:string;note:string;value:number;tone:string;rows:[string,number][]}>;
  const selected = detail && metrics[detail];
  return <>
    <div className={personal ? 'metrics' : 'metrics metrics-company'}>
      {(personal ? ['accrued','paid','owed'] as const : ['profit','revenue','treasury','owed'] as const).map(key=>{
        const {icon,label,note,value,tone} = metrics[key];
        return <Metric key={key} icon={icon} label={label} note={note} tone={tone} value={total?value:undefined}
          onOpen={total?()=>setDetail(key):undefined}/>;
      })}
    </div>
    {selected && <Modal title={selected.label} close={()=>setDetail(null)}>
      <div className="finance-total"><small>За всё время</small><strong>{rub(selected.value)}</strong><span>{selected.note}</span></div>
      <dl className="details finance-details">{selected.rows.map(([label,amount])=><div key={label}><dt>{label}</dt><dd>{rub(amount)}</dd></div>)}</dl>
      <div className="finance-links">
        <button className="secondary" onClick={()=>{setDetail(null);openApproved();}}>Одобренные отчёты</button>
        <button className="primary" onClick={()=>{setDetail(null);openPayments();}}>Выплаты <ArrowRight size={17}/></button>
      </div>
    </Modal>}
    {personal && <Panel title={active ? 'Черновик отчёта' : 'Отчёт о стройке'} subtitle={active ? 'Черновик можно отправить с двумя скриншотами' : 'После стройки приложите два скриншота'}
      action={<button className="primary" onClick={take}>{active ? 'Продолжить отчёт' : 'Подать отчёт'}<ArrowRight size={17}/></button>}>
    </Panel>}
    <div className="analytics"><Chart data={data} days={days} setDays={setDays}/><BuildSummary data={data}/></div>
    <Panel title="Последние отчёты" subtitle="Статусы и история строительных работ" action={<button className="text-button" onClick={openReports}>Все отчёты <ArrowRight size={17}/></button>}>
      {data ? <ReportList reports={data.reports.slice(0,4)} timezone={data.company.timezone} select={select}/> :
        <Empty title="Войдите, чтобы просмотреть отчёты" icon={ClipboardList}/>}
    </Panel>
    {data?.profile && <Panel title="Моя норма" subtitle="Одобренные стройки за текущую неделю"><DeputyRecords deputy={data.profile} timezone={data.company.timezone}/></Panel>}
  </>;
}

export function ReportDialog({ report, data, close, refresh, next, edit, openReport }: {
  report:Report;data:Dashboard;close:()=>void;refresh:Refresh;next?:()=>Promise<void>;edit?:()=>void;openReport?:(id:string)=>void;
}) {
  const owner = data.actor.role === 'owner';
  const canReview=owner || Boolean(data.actor.reviewer && data.actor.id!==report.deputy_id);
  const [decision,setDecision] = useState('approved');
  const [note,setNote]=useState('');
  const [undo,setUndo]=useState(false);
  const [advance,setAdvance]=useState(false);
  return <Modal title={kindLabels[report.kind]+' стройка'} close={close}>
    <div className="report-meta"><StatusChip report={report}/><span>#{report.id.slice(0,8).toUpperCase()} · {report.nickname}</span></div>
    <ol className="report-timeline" aria-label="Статус отчёта"><li className="done">Создан</li><li className={report.ended_at?'done':''}>Отправлен</li><li className={['approved','rejected','revision'].includes(report.status)?'done':''}>{report.status==='rejected'?'Отклонён':report.status==='revision'?'Доработка':'Проверен'}</li><li className={report.paid_at?'done':''}>Выплачен</li></ol><dl className="details">
      {report.ended_at && <div><dt>Дата отчёта</dt><dd>{dt(report.ended_at,data.company.timezone)}</dd></div>}
      <div><dt>Игровой счёт</dt><dd>{report.account}</dd></div>
      {owner&&<><div><dt>Доход</dt><dd>{rub(report.revenue??data.rates[report.kind].revenue)}</dd></div><div><dt>Аренда</dt><dd>{rub(report.rent??data.rates[report.kind].rent)}</dd></div><div><dt>{report.status==='approved'?'Учтённая чистая прибыль':'Прибыль после одобрения'}</dt><dd>{rub(Number(report.revenue??data.rates[report.kind].revenue)-Number(report.rent??data.rates[report.kind].rent)-Number(report.premium??data.rates[report.kind].premium))}</dd></div></>}
      {report.cooldown && <div><dt>Окончание КД</dt><dd>{report.cooldown}</dd></div>}
      <div><dt>{report.premium ? 'Начисленная премия' : 'Премия после одобрения'}</dt><dd>{rub(report.premium ?? data.rates[report.kind].premium)}</dd></div>
      {report.contest_entry && report.status==='approved' && <div><dt>Баллы конкурса</dt><dd>{report.contest_verified?(report.kind==='high'?2:1):0}</dd></div>}
    </dl>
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
  </Panel><Bonuses timezone={data.company.timezone}/><TransferHistory key={data.serverTime} timezone={data.company.timezone}/></>;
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
  const [deleting,setDeleting]=useState(false);
  const [editing,setEditing] = useState<string|null>(null);
  const [tab,setTab] = useState<'profile'|'warning'|'leave'>('profile');
  const [remove,setRemove] = useState<{table:string;id:number}|null>(null);
  const deputy = value?.find(item=>item.telegram_id===editing);
  const base = deputy && '/owner/team/'+deputy.telegram_id;
  function edit(id: string) { setDeleting(false);setTab('profile');setRemove(null);setEditing(id); }
  return <><Applications/><Panel title="Заместители" subtitle="Рейтинг по числу одобренных строек"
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
      <p className="muted">Бот отправит ссылку в личном сообщении после одобрения заявки. Пустое поле отключает приглашения.</p>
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
    <Panel title={personal?'Моя статистика':'Результаты компании'} subtitle={`За последние ${days} дней · по одобренным отчётам`} action={<div className="segments">{[7,30,90].map(n=><button key={n} className={n===days?'current':''} aria-pressed={n===days} onClick={()=>setDays(n)}>{n} дн.</button>)}</div>}>
      <div className="analytics-highlight"><span>{personal?'Начислено премий':'Прибыль владельца'}</span><strong>{rub(personal?premium:revenue-rent-premium)}</strong><small>{data.period.total} одобренных строек за период</small></div>
      <dl className="details finance-details"><div><dt>Оборот</dt><dd>{rub(revenue)}</dd></div><div><dt>Аренда</dt><dd>{rub(rent)}</dd></div><div><dt>Начислено премий</dt><dd>{rub(premium)}</dd></div><div><dt>Средняя {personal?'премия':'прибыль'} за стройку</dt><dd>{rub(data.period.total?Math.round((personal?premium:revenue-rent-premium)/data.period.total):0)}</dd></div><div><dt>Ожидает проверки сейчас</dt><dd>{data.reviewCount}</dd></div></dl>
    </Panel>
    <div className="analytics"><Chart data={data} days={days} setDays={setDays}/><BuildSummary data={data}/></div>
    <ActivityCalendar data={data} select={select}/><Ranking/>
    <Panel title="Экономика строек" subtitle="Фиксированные ставки компании"><div className="rate-grid">{(['high','medium'] as const).map(kind=><div className="rate-card" key={kind}><Building2 size={25}/><h3>{kindLabels[kind]} стройка</h3><dl className="details"><div><dt>Доход</dt><dd>{rub(data.rates[kind].revenue)}</dd></div><div><dt>Аренда</dt><dd>{rub(data.rates[kind].rent)}</dd></div><div><dt>Премия заму</dt><dd>{rub(data.rates[kind].premium)}</dd></div><div><dt>Прибыль владельца</dt><dd>{rub(data.rates[kind].revenue-data.rates[kind].rent-data.rates[kind].premium)}</dd></div></dl></div>)}</div></Panel>
  </>;
}
