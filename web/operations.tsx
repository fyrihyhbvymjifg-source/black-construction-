import { Broadcasts } from './broadcasts.js';
import { useEffect, useRef, useState } from 'react';
import { Bell, BookOpen, CalendarDays, ClipboardList, Clock3, Eye, Search, Settings2, Trophy, Users, Wallet } from 'lucide-react';
import { api, dt, kindLabels, labels, rub, type Dashboard, type Report, type Status } from './api.js';
import { ActionForm, Empty, Modal, Notice, Panel, PriorityCard, ReportList } from './ui.js';
import { useLoad } from './resources.js';
import './operations.css';

type Settings = {
  reviewAfter:number;revisionAfter:number;reviewMode:'instant'|'hourly';quietFrom:number|null;quietTo:number|null;
  weeklyDigest:boolean;normNotice:boolean;onboarding:string;trialDays:number;trialGoal:number;questions:string[];
  cashReserve:number;rentReserve:number;prizeReserve:number;monthlyTarget:number;oneUseInvite:boolean;contestReminders:boolean;
  standardApplicationQuestions:boolean;
};
type Person = {telegram_id:string;nickname:string;reviewer:boolean;trial_until:string|null;trial_goal:number;trial_done:number;availability:string;brigade:string};
type Assignment = {id:string;title:string;deputy_id:string;nickname:string;report_id:string|null;history:{nickname:string;created_at:string}[]};
type Activity = {telegram_id:string;name:string;starts:number;app:number;latest:string;day:string};
type Delivery = {id:string;kind:string;attempts:number;available_at:string;delivered_at:string|null;last_error:string|null;delivery_result:string|null};
type Rates = Record<'high'|'medium',{revenue:number;rent:number;premium:number}>;
type Figures = {approved:number;revenue:string;rent:string;premiums:string;profit:string;transfers:string;bonuses:string};
type Finance = {month:string;current:Figures;closing:{snapshot:Figures;closed_at:string}|null;estimated:number;reserves:number[];
  plan:{nickname:string;due:string;bonus:string}[];
  entries:{id:string;amount:string;kind:'bonus'|'balance';nickname:string|null;note:string;comparison:string|null;paid_at:string|null;created_at:string}[]};

function feedback(status?:string) {
  return status ? <p className="ops-status" role="status">{status}</p> : null;
}

function ActivityPanel({timezone}:{timezone:string}) {
  const [day,setDay]=useState('');
  const [page,setPage]=useState(0);
  const activity=useLoad<Activity[]>('/owner/activity?page='+page+(day?'&day='+day:''));
  return <Panel title="Кто запускает бота" action={<Users size={20}/>}>
    <div className="ops-tools"><label>День <input type="date" value={day} onChange={event=>{setDay(event.target.value);setPage(0);}}/></label>
      <button className="secondary" onClick={activity.reload}>Обновить</button></div>
    <p className="muted">Учитываются команда /start и входы в Mini App. Обычное открытие чата Telegram боту не передаёт.</p>
    {activity.error&&<Notice>{activity.error}</Notice>}
    {activity.value?.length===0&&<Empty title="Запусков пока нет"/>}
    <div className="ops-rows">{activity.value?.slice(0,50).map(row=><article className="list-row" key={row.telegram_id}>
      <span className="row-label"><strong>{row.name}</strong><small>#{row.telegram_id} · Последний вход {dt(row.latest,timezone)}</small></span>
      <strong>Бот {row.starts} · Кабинет {row.app}</strong>
    </article>)}</div>
    <div className="ops-tools">{page>0&&<button className="secondary" onClick={()=>setPage(value=>value-1)}>Назад</button>}
      {(activity.value?.length??0)>50&&<button className="secondary" onClick={()=>setPage(value=>value+1)}>Дальше</button>}</div>
  </Panel>;
}

const deliveryTitles:Record<string,string>={report:'Карточка отчёта в группе',review_alert:'Новый отчёт',report_overdue:'Напоминание об отчёте',
  support_request:'Новое обращение',
  decision:'Решение по отчёту',team_notice:'Личная сводка или норма',payout:'Выплата',transfer:'Перевод',
  personal:'Личное сообщение',stats:'Сводка компании',contest_started:'Старт конкурса',contest_deadline:'Финиш конкурса',contest_results:'Итоги конкурса'};

function DeliveryPanel({timezone}:{timezone:string}) {
  const history=useLoad<Delivery[]>('/owner/delivery');
  return <Panel title="Доставка сообщений" action={<button className="secondary" onClick={history.reload}>Обновить</button>}>
    {history.error&&<Notice>{history.error}</Notice>}
    {history.value?.length===0&&<Empty title="Сообщений пока нет"/>}
    <div className="ops-rows">{history.value?.map(row=><article key={row.id} className="list-row">
      <span className="row-label"><strong>{deliveryTitles[row.kind]??row.kind}</strong><small>{dt(row.delivered_at??row.available_at,timezone)}
        {row.last_error?' · '+row.last_error:''}</small></span>
      <strong>{row.delivery_result==='invite_failed'?'Ссылка не создана':row.delivery_result==='unreachable'?'Личный чат недоступен':row.delivered_at?
        (row.delivery_result==='sent'?'Отправлено':'Обработано'):row.attempts?'Повтор '+row.attempts:'В очереди'}</strong>
    </article>)}</div>
  </Panel>;
}

function OpsSettings() {
  const resource=useLoad<Settings>('/owner/operations');
  const [status,setStatus]=useState('');
  const value=resource.value;
  return <Panel title="Уведомления и правила" action={<Settings2 size={20}/>}>
    {resource.error&&<Notice>{resource.error}</Notice>}
    {value&&<ActionForm submit={async form=>{
      const read=(key:string)=>String(form.get(key)??'').trim();
      const quiet=(key:string)=>read(key)===''?null:Number(read(key));
      await api('/owner/operations','PUT',{
        reviewAfter:Number(read('reviewAfter')),revisionAfter:Number(read('revisionAfter')),reviewMode:read('reviewMode'),
        quietFrom:quiet('quietFrom'),quietTo:quiet('quietTo'),weeklyDigest:form.has('weeklyDigest'),normNotice:form.has('normNotice'),
        onboarding:read('onboarding'),trialDays:Number(read('trialDays')),trialGoal:Number(read('trialGoal')),
        questions:read('questions').split('\n').map(question=>question.trim()).filter(Boolean),
        cashReserve:Number(read('cashReserve')),rentReserve:Number(read('rentReserve')),prizeReserve:Number(read('prizeReserve')),
        monthlyTarget:Number(read('monthlyTarget')),oneUseInvite:form.has('oneUseInvite'),contestReminders:form.has('contestReminders'),
        standardApplicationQuestions:form.has('standardApplicationQuestions'),
      });
      setStatus('Настройки сохранены');
    }}>
      <label>Новые отчёты владельцу<select name="reviewMode" defaultValue={value.reviewMode}><option value="instant">Каждый отчёт сразу</option><option value="hourly">Сводка раз в час</option></select></label>
      <div className="form-grid">
        <label>Напомнить о проверке через, ч<input type="number" min={0} max={168} name="reviewAfter" defaultValue={value.reviewAfter}/></label>
        <label>Напомнить о доработке через, ч<input type="number" min={0} max={168} name="revisionAfter" defaultValue={value.revisionAfter}/></label>
        <label>Тихие часы с<input type="number" min={0} max={23} name="quietFrom" defaultValue={value.quietFrom??''}/></label>
        <label>Тихие часы до<input type="number" min={0} max={23} name="quietTo" defaultValue={value.quietTo??''}/></label>
      </div>
      <p className="muted">0 отключает напоминание. Часы рассчитываются по часовому поясу компании.</p>
      <label className="checkbox"><input type="checkbox" name="weeklyDigest" defaultChecked={value.weeklyDigest}/> Недельная сводка заместителям</label>
      <label className="checkbox"><input type="checkbox" name="normNotice" defaultChecked={value.normNotice}/> Поздравление с выполнением нормы</label>
      <label className="checkbox"><input type="checkbox" name="contestReminders" defaultChecked={value.contestReminders}/> Напоминания о финише конкурса</label>
      <label className="checkbox"><input type="checkbox" name="oneUseInvite" defaultChecked={value.oneUseInvite}/> Индивидуальное приглашение на 24 часа с отзывом после вступления</label>
      <p className="muted">Для индивидуальных ссылок боту нужно право приглашать участников. Если Telegram не выдаст такую ссылку, бот отправит ссылку из настроек компании.</p>
      <label>Памятка новому заместителю<textarea name="onboarding" maxLength={1200} defaultValue={value.onboarding}/></label>
      <label className="checkbox"><input type="checkbox" name="standardApplicationQuestions" defaultChecked={value.standardApplicationQuestions}/> Задавать стандартные вопросы об опыте и графике</label>
      <label>Свои вопросы анкеты, до 4 строк<textarea name="questions" maxLength={484} defaultValue={value.questions.join('\n')}/></label>
      <p className="muted">Начните строку со знака ?, чтобы кандидат мог пропустить вопрос.</p>
      <div className="form-grid">
        <label>Испытательный срок при приёме, дней<input type="number" min={0} max={90} name="trialDays" defaultValue={value.trialDays}/></label>
        <label>Строек за испытательный срок<input type="number" min={1} max={1000} name="trialGoal" defaultValue={value.trialGoal}/></label>
        <label>Цель на месяц, строек<input type="number" min={0} max={10000} name="monthlyTarget" defaultValue={value.monthlyTarget}/></label>
        <label>Резерв для выплат, ₽<input type="number" min={0} max={999999999} name="cashReserve" defaultValue={value.cashReserve}/></label>
        <label>Резерв для аренды, ₽<input type="number" min={0} max={999999999} name="rentReserve" defaultValue={value.rentReserve}/></label>
        <label>Резерв для призов, ₽<input type="number" min={0} max={999999999} name="prizeReserve" defaultValue={value.prizeReserve}/></label>
      </div>
    </ActionForm>}
    {feedback(status)}
  </Panel>;
}

function PeoplePanel({timezone}:{timezone:string}) {
  const people=useLoad<Person[]>('/owner/people');
  const work=useLoad<Assignment[]>('/assignments');
  const [selected,setSelected]=useState<Person>();
  const [assignment,setAssignment]=useState<Assignment>();
  return <>
    <Panel title="Проверяющие, бригады и график">
      {people.error&&<Notice>{people.error}</Notice>}
      <div className="ops-rows">{people.value?.map(person=><button type="button" className="list-row" key={person.telegram_id} onClick={()=>setSelected(person)}>
        <span className="row-label"><strong>{person.nickname}{person.reviewer?' · проверяющий':''}</strong>
          <small>{[person.brigade,person.availability,person.trial_until?`Испытательный срок до ${person.trial_until} · ${person.trial_done}/${person.trial_goal}`:''].filter(Boolean).join(' · ')||'График не указан'}</small></span>
        <Eye size={16}/>
      </button>)}</div>
      {selected&&<Modal title={selected.nickname} close={()=>setSelected(undefined)}>
        <ActionForm submit={async form=>{
          await api('/owner/people/'+selected.telegram_id,'PUT',{
            reviewer:form.has('reviewer'),trialUntil:String(form.get('trialUntil'))||null,trialGoal:Number(form.get('trialGoal')),
            brigade:String(form.get('brigade')),availability:String(form.get('availability')),
          });
          setSelected(undefined);people.reload();
        }}>
          <label className="checkbox"><input type="checkbox" name="reviewer" defaultChecked={selected.reviewer}/> Может проверять чужие отчёты</label>
          <label>Бригада<input name="brigade" maxLength={40} defaultValue={selected.brigade}/></label>
          <label>Доступность<textarea name="availability" maxLength={250} defaultValue={selected.availability}/></label>
          <label>Испытательный срок до<input type="date" name="trialUntil" defaultValue={selected.trial_until??''}/></label>
          <label>Цель на испытательный срок<input type="number" name="trialGoal" min={1} max={1000} defaultValue={selected.trial_goal}/></label>
        </ActionForm>
      </Modal>}
    </Panel>
    <Panel title="Назначения строек">
      {work.error&&<Notice>{work.error}</Notice>}
      {people.value?.length && <ActionForm key={assignment?.id??'new'} label={assignment?'Переназначить':'Назначить стройку'} submit={async form=>{
        await api('/owner/assignments','POST',{id:assignment?.id,title:String(form.get('title')),deputy:String(form.get('deputy'))});
        setAssignment(undefined);work.reload();
      }}>
        <label>Объект<input name="title" required maxLength={100} defaultValue={assignment?.title}/></label>
        <label>Ответственный<select name="deputy" defaultValue={assignment?.deputy_id}>
          {people.value.map(person=><option value={person.telegram_id} key={person.telegram_id}>{person.nickname}</option>)}
        </select></label>
        {assignment&&<button type="button" className="text-button" onClick={()=>setAssignment(undefined)}>Отмена</button>}
      </ActionForm>}
      <div className="ops-rows">{work.value?.map(item=><article className="list-row" key={item.id}>
        <span className="row-label"><strong>{item.title} · {item.nickname}</strong>
          <small>{item.report_id?'Отчёт подан':item.history?.map(event=>event.nickname+' '+dt(event.created_at,timezone)).join(' → ')}</small></span>
        {!item.report_id&&<button className="secondary" onClick={()=>setAssignment(item)}>Передать</button>}
      </article>)}</div>
    </Panel>
  </>;
}

function Tariffs() {
  const tariff=useLoad<{current:Rates;history:{starts_on:string;rates:Rates}[]}>('/owner/tariffs');
  const [calculator,setCalculator]=useState<'high'|'medium'>('high');
  const value=tariff.value;
  const rate=value?.current[calculator];
  return <Panel title="Тарифы и калькулятор стройки">
    {tariff.error&&<Notice>{tariff.error}</Notice>}
    {value&&rate&&<>
      <label>Тип стройки <select value={calculator} onChange={event=>setCalculator(event.target.value==='medium'?'medium':'high')}>
        <option value="high">Высокая</option><option value="medium">Средняя</option></select></label>
      <dl className="details">{([['Оборот',rate.revenue],['Аренда',rate.rent],['Премия',rate.premium],
        ['Чистая прибыль',rate.revenue-rate.rent-rate.premium]] as const).map(([label,amount])=><div key={label}><dt>{label}</dt><dd>{rub(amount)}</dd></div>)}</dl>
      <ActionForm label="Запланировать тариф" submit={async form=>{
        const values=(kind:'high'|'medium')=>({revenue:Number(form.get(kind+'-revenue')),rent:Number(form.get(kind+'-rent')),premium:Number(form.get(kind+'-premium'))});
        await api('/owner/tariffs','PUT',{startsOn:String(form.get('startsOn')),rates:{high:values('high'),medium:values('medium')}});
        tariff.reload();
      }}>
        <label>Дата действия<input type="date" name="startsOn" required/></label>
        {(['high','medium'] as const).map(kind=><div className="ops-money-row" key={kind}><strong>{kindLabels[kind]} стройка</strong>
          {([['revenue','Оборот'],['rent','Аренда'],['premium','Премия']] as const).map(([field,label])=><label key={field}>{label}
            <input type="number" name={kind+'-'+field} required min={field==='premium'?1:0} max={999999999} defaultValue={value.current[kind][field]}/>
          </label>)}
        </div>)}
      </ActionForm>
      {value.history.length>0&&<details><summary>История тарифов</summary><div className="ops-rows">{value.history.map(row=><div key={row.starts_on}>
        {row.starts_on} · Высокая {rub(row.rates.high.premium)} · Средняя {rub(row.rates.medium.premium)}
      </div>)}</div></details>}
    </>}
  </Panel>;
}

function FinanceTools() {
  const [month,setMonth]=useState('');
  const [status,setStatus]=useState('');
  const [kind,setKind]=useState<'balance'|'bonus'>('balance');
  const requestId=useRef(crypto.randomUUID());
  const financial=useLoad<Finance>('/owner/finance-tools'+(month?'?month='+month:''));
  const people=useLoad<Person[]>('/owner/people');
  const value=financial.value;
  const labels={approved:'Одобрено',revenue:'Оборот',rent:'Аренда',premiums:'Премии',profit:'Прибыль по стройкам',transfers:'Банковские переводы',bonuses:'Бонусы'};
  const plan=value?.plan.filter(row=>Number(row.due)+Number(row.bonus)>0)??[];
  const actual=value?.entries.find(row=>row.kind==='balance');
  return <>
    <Panel title="Казна и сверка">
      {financial.error&&<Notice>{financial.error}</Notice>}
      {value&&<>
        <dl className="details">
          <div><dt>Расчётный остаток</dt><dd>{rub(value.estimated)}</dd></div>
          {actual&&<><div><dt>Фактический остаток</dt><dd>{rub(actual.amount)}</dd></div>
          <div><dt>Расхождение на дату сверки</dt><dd>{rub(Number(actual.amount)-Number(actual.comparison??value.estimated))}</dd></div></>}
          {['Резерв на выплаты','Резерв на аренду','Резерв на призы'].map((label,index)=><div key={label}><dt>{label}</dt><dd>{rub(value.reserves[index])}</dd></div>)}
        </dl>
        <ActionForm label="Записать" submit={async form=>{
          await api('/owner/finance-tools/entries','POST',{
            id:requestId.current,kind,amount:Number(form.get('amount')),
            note:String(form.get('note')),
            ...(kind==='bonus'?{deputy:String(form.get('deputy'))}:{}),
          });
          requestId.current=crypto.randomUUID();setStatus('Запись сохранена');financial.reload();
        }}>
          <label>Операция<select value={kind} onChange={event=>setKind(event.target.value==='bonus'?'bonus':'balance')}>
            <option value="balance">Сверить остаток в игре</option><option value="bonus">Начислить разовый бонус</option></select></label>
          {kind==='bonus'&&<label>Заместитель<select name="deputy" required>{people.value?.map(person=><option value={person.telegram_id} key={person.telegram_id}>{person.nickname}</option>)}</select></label>}
          <label>Сумма, ₽<input name="amount" type="number" min={kind==='bonus'?1:0} max={999999999} required/></label>
          <label>Примечание<input name="note" maxLength={450} required/></label>
        </ActionForm>
        {feedback(status)}
        <div className="ops-rows">{value.entries.filter(row=>row.kind==='bonus').map(row=><article className="list-row" key={row.id}>
          <span className="row-label"><strong>{row.nickname} · {rub(row.amount)}</strong><small>{row.note}</small></span>
          {row.paid_at?<span>Переведено</span>:<ActionForm label="Подтвердить перевод бонуса" submit={async form=>{
            if(!form.has('confirmed')) return;
            await api('/owner/finance-tools/bonus/'+row.id+'/paid','POST');financial.reload();
          }}><label className="checkbox"><input type="checkbox" name="confirmed" required/> Уже перевёл в игре</label></ActionForm>}
        </article>)}</div>
      </>}
    </Panel>
    <Panel title="План выплат на неделю" subtitle="Текущая задолженность и доплаты к ближайшей выплате">
      <strong>{rub(plan.reduce((total,row)=>total+Number(row.due)+Number(row.bonus),0))}</strong>
      <div className="ops-rows">{plan.map(row=><article className="list-row" key={row.nickname}>
        <span className="row-label"><strong>{row.nickname}</strong><small>{rub(row.due)} за стройки · {rub(row.bonus)} бонусы</small></span>
        <strong>{rub(Number(row.due)+Number(row.bonus))}</strong>
      </article>)}</div>
    </Panel>
    <Panel title="Закрытие месяца">
      <label>Месяц <input type="month" value={month||value?.month||''} onChange={event=>setMonth(event.target.value)}/></label>
      {value&&<>
        <dl className="details">{(Object.keys(labels) as (keyof Figures)[]).map(key=>{
          const before=value.closing?.snapshot[key];
          const delta=before===undefined?0:Number(value.current[key])-Number(before);
          return <div key={key}><dt>{labels[key]}</dt><dd>{key==='approved'?value.current[key]:rub(value.current[key])}
            {delta!==0&&<small> · Корректировка {delta>0?'+':''}{key==='approved'?delta:rub(delta)}</small>}</dd></div>;
        })}</dl>
        {value.closing ? <p className="muted">Снимок закрытого месяца сохранён.</p> :
          <ActionForm key={value.month} label="Закрыть месяц" submit={async()=>{
            await api('/owner/finance-tools/close','POST',{month:value.month});financial.reload();
          }}><label className="checkbox"><input type="checkbox" required/> Зафиксировать итоговый снимок</label></ActionForm>}
      </>}
    </Panel>
    <Tariffs/>
  </>;
}

const tabs=[{id:'activity',label:'Активность',icon:Users},{id:'delivery',label:'Сообщения',icon:Bell},{id:'broadcasts',label:'Рассылки',icon:Bell},
  {id:'people',label:'Команда',icon:BookOpen},{id:'finance',label:'Финансы',icon:Wallet},{id:'settings',label:'Настройки',icon:Settings2}] as const;
export function OperationsPage({data}:{data:Dashboard}) {
  const [tab,setTab]=useState<typeof tabs[number]['id']>('activity');
  return <>
    <nav className="ops-tabs" aria-label="Управление компанией">{tabs.map(item=><button type="button" key={item.id}
      className={tab===item.id?'secondary current':'secondary'} aria-pressed={tab===item.id} onClick={()=>setTab(item.id)}><item.icon size={16}/>{item.label}</button>)}</nav>
    {tab==='activity'&&<ActivityPanel timezone={data.company.timezone}/>}
    {tab==='delivery'&&<DeliveryPanel timezone={data.company.timezone}/>}
    {tab==='broadcasts'&&<Broadcasts timezone={data.company.timezone}/>}
    {tab==='people'&&<PeoplePanel timezone={data.company.timezone}/>}
    {tab==='finance'&&<FinanceTools/>}
    {tab==='settings'&&<OpsSettings/>}
  </>;
}

type Today = {review:number;revision:number;drafts:number;owed:string;cooldown:string|null;contest:string|null;monthly:number|null;target:number|null;
  reports:Pick<Report,'id'|'status'|'kind'|'nickname'>[]};
export function TodayPage({data,navigate,openReport,take}: {
  data:Dashboard;navigate:(view:'reports'|'payments'|'contest'|'profile',filter?:Status|'all')=>void;
  openReport:(id:string)=>void;take:()=>void;
}) {
  const {value,error,reload}=useLoad<Today>('/today');
  const assignments=useLoad<Assignment[]>('/assignments');
  const timezone=data.company.timezone;
  const owner=data.actor.role==='owner';
  const date=new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',timeZone:timezone}).format(new Date());
  const revision=value?.reports.find(report=>report.status==='revision');
  const draft=value?.reports.find(report=>report.status==='active');
  return <div className="today-workspace">
    <p className="today-date"><CalendarDays size={16}/> {date}</p>
    {error&&<Notice>{error} <button type="button" className="text-button" onClick={reload}>Повторить</button></Notice>}
    {!value&&!error&&<p className="page-loading" role="status">Загружаем задачи…</p>}
    {value&&(owner&&value.review>0
      ? <PriorityCard icon={ClipboardList} title="Отчёты ждут проверки" note={'В очереди: '+value.review} label="Открыть очередь" run={()=>navigate('reports','submitted')}/>
      : !owner&&value.revision>0
      ? <PriorityCard icon={ClipboardList} title="Нужно исправить отчёт" note="Откройте замечания проверяющего и отправьте отчёт повторно."
        label="К доработке" run={()=>revision?openReport(revision.id):navigate('reports','revision')}/>
      : !owner&&value.drafts>0
      ? <PriorityCard icon={ClipboardList} title="Есть незавершённый отчёт" note="Добавьте скриншоты начала и конца стройки."
        label="Продолжить отчёт" run={()=>draft?openReport(draft.id):take()}/>
      : owner&&Number(value.owed)>0
      ? <PriorityCard icon={Wallet} title="Команда ждёт выплаты" note={'Осталось выплатить '+rub(value.owed)} label="Открыть выплаты" run={()=>navigate('payments')}/>
      : <PriorityCard icon={owner?CalendarDays:ClipboardList} title="Срочных задач нет" note={owner?'В очереди проверки пусто.':'После стройки можно отправить новый отчёт.'}
        label={owner?undefined:'Подать отчёт'} run={owner?undefined:take}/>)}
    {value&&<Panel title="Сводка на сегодня">
      <div className="today-cards">
        <button className="card section-card" onClick={()=>navigate('reports')}><ClipboardList size={22}/><small>Отчёты</small><strong>{value.review} на проверке</strong><small>На доработке: {value.revision} · Черновики: {value.drafts}</small></button>
        <button className="card section-card" onClick={()=>navigate('payments')}><Wallet size={22}/><small>К выплате</small><strong>{rub(value.owed)}</strong></button>
        {value.cooldown&&<article className="card section-card"><Clock3 size={22}/><small>Ближайший КД</small><strong>{dt(value.cooldown,timezone)}</strong></article>}
        {value.contest&&<button className="card section-card" onClick={()=>navigate('contest')}><Trophy size={22}/><small>Конкурс</small><strong>Приём до {dt(value.contest,timezone)}</strong></button>}
        {!owner&&<button className="card section-card" onClick={()=>navigate('profile')}><Wallet size={22}/><small>Мой счёт</small><strong>{data.profile?.account||'Сохраните игровой счёт'}</strong></button>}
      </div>
      {!!value.target&&<div className="ops-goal"><strong>Цель на месяц · {value.monthly} из {value.target}</strong>
        <progress value={value.monthly??0} max={value.target} aria-label="Цель компании"/></div>}
    </Panel>}
    {!!value?.reports.length&&<Panel title="Отчёты, требующие внимания"><div className="ops-rows">{value.reports.map(report=><button
      className="list-row" onClick={()=>openReport(report.id)} key={report.id}><span className="row-label"><strong>{report.nickname} · {kindLabels[report.kind]}</strong>
        <small>#{report.id.slice(0,8)}</small></span><strong>{labels[report.status]}</strong>
    </button>)}</div></Panel>}
    <Panel title="Назначенные стройки">
      {assignments.error&&<Notice>{assignments.error} <button type="button" className="text-button" onClick={assignments.reload}>Повторить</button></Notice>}
      {!assignments.value&&!assignments.error&&<p className="muted" role="status">Загружаем назначения…</p>}
      {assignments.value?.length===0&&<Empty title="Назначений пока нет"/>}
      <div className="ops-rows">{assignments.value?.map(item=><article className="list-row" key={item.id}>
        <span className="row-label"><strong>{item.title}</strong><small>{item.nickname}</small></span>
        {item.report_id&&<button className="secondary" onClick={()=>openReport(item.report_id!)}>Отчёт</button>}
      </article>)}</div>
    </Panel>
  </div>;
}

export function ReviewQueue({timezone,select}:{timezone:string;select:(report:Report)=>void}) {
  const {value,error,reload}=useLoad<Report[]>('/review-queue');
  return <Panel title="Проверка отчётов команды" action={<button className="secondary" onClick={reload}>Обновить</button>}>
    {error&&<Notice>{error}</Notice>}{value&&<ReportList reports={value} timezone={timezone} select={select}/>}
  </Panel>;
}

export function GlobalSearch({close,select}:{close:()=>void;select:(kind:'report'|'transfer',id:string)=>void}) {
  const [query,setQuery]=useState('');
  const [result,setResult]=useState<{kind:'report'|'transfer';id:string;label:string}[]>();
  const [error,setError]=useState('');
  useEffect(()=>{
    const request=new AbortController();
    setResult(undefined);setError('');
    if(query.trim().length<2) return;
    const timer=setTimeout(()=>void api<NonNullable<typeof result>>('/search?q='+encodeURIComponent(query.trim()),'GET',undefined,request.signal)
      .then(rows=>{if(!request.signal.aborted) setResult(rows);}).catch(error=>{if(!request.signal.aborted)setError(error.message);}),250);
    return ()=>{clearTimeout(timer);request.abort();};
  },[query]);
  return <Modal title="Поиск по кабинету" close={close}><label className="search-field">Ник, номер отчёта или перевода
    <input type="search" value={query} maxLength={80} onChange={event=>setQuery(event.target.value)} autoFocus/>
  </label>{error&&<Notice>{error}</Notice>}
  {result?.length===0&&<Empty title="Ничего не найдено"/>}
  <div className="ops-rows">{result?.map(row=><button type="button" className="list-row" key={row.id} onClick={()=>select(row.kind,row.id)}>
    <Search size={17}/><span className="row-label"><strong>{row.label}</strong><small>{row.kind==='report'?'Отчёт':'Перевод'} #{row.id.slice(0,8)}</small></span>
  </button>)}</div></Modal>;
}

type History = {
  decisions:{id:string;action:string;created_at:string;note:string|null;reviewer:string;version:string|null}[];
  revisions:{version:number;created_at:string;changed:string[];photos:string[];fields:Record<string,unknown>}[];
  notes:{version:number;stage:'start'|'end';note:string}[];
  similar:{stage:'start'|'end';report_id:string;other_stage:string;distance:number}[];
};
export function ReportHistoryPanel({report,timezone,open}:{report:Report;timezone:string;open?:(id:string)=>void}) {
  const {value,error}=useLoad<History>('/reports/'+report.id+'/history');
  const labels:Record<string,string>={kind:'Тип',account:'Счёт',cooldown:'КД',comment:'Комментарий',balanceAfter:'Баланс',start:'Начало',end:'Завершение'};
  return <>
    {error&&<Notice>{error}</Notice>}
    {value?.notes.map(note=><p className="report-note" key={note.version+note.stage}><strong>{labels[note.stage]} · версия {note.version}</strong> {note.note}</p>)}
    {!!value?.similar.length&&<details className="history-item"><summary>Возможные похожие скриншоты ({value.similar.length})</summary>
      <div className="ops-rows">{value.similar.map(match=><div key={match.stage+match.report_id+match.other_stage}>
        {labels[match.stage]} · #{match.report_id.slice(0,8)} · {labels[match.other_stage]} {open&&<button className="text-button" onClick={()=>open(match.report_id)}>Открыть</button>}
      </div>)}</div>
    </details>}
    {!!value?.decisions?.length&&<details className="history-item"><summary>Журнал решений ({value.decisions.length})</summary>
      <div className="ops-rows">{value.decisions.map(item=><article key={item.id}>
        <strong>{item.action}</strong><p>{item.reviewer} · {dt(item.created_at,timezone)}{item.version?' · версия '+item.version:''}</p>
        {item.note&&<p>{item.note}</p>}
      </article>)}</div>
    </details>}
    {!!value?.revisions.length&&<details className="history-item"><summary>История версий ({value.revisions.length})</summary>
      <div className="ops-rows">{value.revisions.map(revision=><article key={revision.version}>
        <strong>Версия {revision.version} · {dt(revision.created_at,timezone)}</strong>
        {revision.changed.length>0&&<p>{revision.changed.map(key=>labels[key]??key).join(', ')}</p>}
        {revision.photos.length>0&&<p>Заменены фото: {revision.photos.map(key=>labels[key]).join(', ')}</p>}
        <small>{String(revision.fields.account??'')} · {String(revision.fields.cooldown??'')}</small>
      </article>)}</div>
    </details>}
  </>;
}
