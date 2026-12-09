import { SupportForm } from './support.js';
import { useLoad } from './resources.js';
import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Trophy, UserRound, X } from 'lucide-react';
import { api, dt, evidence, rub, type Dashboard, type Report, type Transfer } from './api.js';
import { ActionForm, Empty, Modal, Notice, Panel, ReportList } from './ui.js';
import { TrainingAssignmentControl } from './training.js';
export function CopyValue({value,label}:{value:string;label:string}) {
  const [message,setMessage]=useState('');
  return <button type="button" className="secondary" onClick={async()=>{try{await navigator.clipboard.writeText(value);setMessage('Скопировано');}catch{setMessage('Выделите и скопируйте: '+value);}}}><Copy size={15}/>{message||label}</button>;
}
type Balance={telegram_id:string;nickname:string;account:string;pending:string;accrued:string;paid:string;owed:string};
export function DebtBoard({data,refresh}:{data:Dashboard;refresh:(message?:string)=>Promise<void>}) {
  const {value,error,reload}=useLoad<Balance[]>('/balances');
  const [pay,setPay]=useState<Balance>();
  return <Panel title={data.actor.role==='owner'?'Расчёты с заместителями':'Мои начисления'} subtitle="На проверке — ещё не долг. К выплате — только одобренные премии.">
    {error&&<Notice>{error}</Notice>}{value?.length===0&&<Empty title="Начислений пока нет"/>}
    <div className="debt-grid">{value?.map(person=><article className="debt-card" key={person.telegram_id}><h3>{person.nickname}</h3><dl className="details"><div><dt>На проверке</dt><dd>{rub(person.pending)}</dd></div><div><dt>Начислено</dt><dd>{rub(person.accrued)}</dd></div><div><dt>Выплачено</dt><dd>{rub(person.paid)}</dd></div><div><dt>К выплате</dt><dd className="owed">{rub(person.owed)}</dd></div></dl>{data.actor.role==='owner'&&Number(person.owed)>0&&<button className="primary" onClick={()=>setPay(person)}>Оформить перевод</button>}</article>)}</div>
    {pay&&<TransferDialog person={pay} close={()=>setPay(undefined)} done={async()=>{setPay(undefined);reload();await refresh('Перевод записан');}}/>}
  </Panel>;
}
function TransferDialog({person,close,done}:{person:Balance;close:()=>void;done:()=>Promise<void>}) {
  const {value,error}=useLoad<Report[]>('/payable?deputy='+person.telegram_id);
  const [selected,setSelected]=useState<string[]>([]),[amount,setAmount]=useState('');
  const requestId=useRef(crypto.randomUUID());
  const chosen=value?.filter(r=>selected.includes(r.id))??[];
  const debt=chosen.reduce((n,r)=>n+Number(r.premium)-Number(r.paid_amount??0),0);
  const accounts=[...new Set(chosen.map(r=>r.account))];
  function pick(id:string,checked:boolean){setSelected(s=>checked?[...s,id]:s.filter(v=>v!==id));setAmount('');}
  if(!value) return <Modal title={'Перевод · '+person.nickname} close={close}>{error?<Notice>{error}</Notice>:<p role="status">Загружаем начисления…</p>}</Modal>;
  if(!value.length) return <Modal title={'Перевод · '+person.nickname} close={close}><Empty title="Нет неоплаченных отчётов" note="Обновите список выплат."/></Modal>;
  return <Modal title={'Перевод · '+person.nickname} close={close}>{error&&<Notice>{error}</Notice>}
    <ActionForm label="Записать фактический перевод" submit={async form=>{
      if(!selected.length)throw new Error('Выберите отчёты.');if(accounts.length!==1)throw new Error('Выберите отчёты с одним банковским счётом.');
      form.set('requestId',requestId.current);form.set('deputy',person.telegram_id);form.set('ids',selected.join(','));form.set('amount',amount||String(debt));form.set('confirmed','true');
      if(form.has('allowDuplicate'))form.set('allowDuplicate','true');
      const file=form.get('proof');if(file instanceof File&&!file.size)form.delete('proof');await api('/transfers','POST',form);await done();
    }}>
      <p className="muted">Выберите до 100 одобренных отчётов. Можно записать часть долга. Перевод в игре выполняете вы.</p>
      {value?.map(r=><label className="checkbox payment-choice" key={r.id}><input type="checkbox" checked={selected.includes(r.id)} onChange={e=>pick(r.id,e.target.checked)}/><span>#{r.id.slice(0,8)} · {rub(Number(r.premium)-Number(r.paid_amount??0))}<small>Счёт: {r.account}</small></span></label>)}
      {accounts.length===1&&<><p>Банковский счёт: <strong>{accounts[0]}</strong></p><CopyValue value={accounts[0]} label="Копировать счёт"/></>}
      <label>Сумма перевода<input type="number" min="1" max={debt||1} step="1" required value={amount|| (debt?String(debt):'')} onChange={e=>setAmount(e.target.value)}/></label>
      <CopyValue value={amount||String(debt)} label="Копировать сумму"/>
      <label>Скриншот перевода (необязательно)<input name="proof" type="file" accept="image/png,image/jpeg,image/webp"/></label>
      <label className="checkbox"><input required type="checkbox"/> Я уже перевёл указанную сумму в игре</label>
      <label className="checkbox"><input type="checkbox" name="allowDuplicate"/> Подтверждаю повтор, если на этот счёт недавно уже записали такую сумму</label>
    </ActionForm>
  </Modal>;
}
function TransferDispute({transfer,start}:{transfer:Transfer;start:()=>void}) {
  if (transfer.dispute_id) return <small className="transfer-dispute-status">
    {transfer.dispute_closed_at?'Обращение закрыто':'Обращение отправлено'} · #{transfer.dispute_id.slice(0,8).toUpperCase()}
  </small>;
  return <button type="button" className="secondary" onClick={start}>Не получил перевод</button>;
}

export function TransferLookup({id,close,timezone,canDispute,startDispute=false,onDispute}:{
  id:string;close:()=>void;timezone:string;canDispute:boolean;startDispute?:boolean;onDispute:()=>void;
}) {
  const {value,error,reload}=useLoad<Transfer>('/transfers/'+encodeURIComponent(id));
  const [proof,setProof]=useState(false);
  const [dispute,setDispute]=useState(startDispute);
  const [submitted,setSubmitted]=useState(false);
  if(proof) return <Proof id={id} close={()=>setProof(false)}/>;
  if(dispute&&canDispute&&value&&(!value.dispute_id||submitted)) return <SupportForm screen="payments" transfer={value} timezone={timezone}
    close={()=>{setDispute(false);if(submitted)reload();}} onSubmitted={()=>{setSubmitted(true);onDispute();}}/>;
  return <Modal title="Перевод" close={close}>{error&&<Notice>{error}</Notice>}{value&&<>
    <dl className="details"><div><dt>Заместитель</dt><dd>{value.nickname}</dd></div><div><dt>Перевод</dt><dd>{rub(value.amount)}</dd></div>
      <div><dt>Счёт</dt><dd>{value.account}</dd></div><div><dt>Записан</dt><dd>{dt(value.created_at,timezone)}</dd></div></dl>
    <div className="transfer-actions">
      {value.has_proof&&<button className="secondary" onClick={()=>setProof(true)}>Открыть скриншот перевода</button>}
      {canDispute&&<TransferDispute transfer={value} start={()=>setDispute(true)}/>}
    </div>
  </>}</Modal>;
}
export function TransferHistory({timezone,canDispute,updated}:{timezone:string;canDispute:boolean;updated:string}) {
  const {value,error,reload}=useLoad<Transfer[]>('/transfers',updated);
  const [proof,setProof]=useState<string>();
  const [dispute,setDispute]=useState<Transfer>();
  return <Panel title="История переводов" subtitle="Последние 100 записей">
    {error&&<Notice>{error}</Notice>}{value?.length===0&&<Empty title="Переводов пока нет"/>}
    {value?.map(row=><div className="list-row transfer-row" key={row.id}><span className="row-label">
      <strong>{row.nickname} · {rub(row.amount)}</strong><small>{dt(row.created_at,timezone)} · счёт {row.account}</small>
    </span><div className="transfer-actions">
      {row.has_proof&&<button className="secondary" onClick={()=>setProof(row.id)}>Скрин</button>}
      {canDispute&&<TransferDispute transfer={row} start={()=>setDispute(row)}/>}
    </div></div>)}
    {proof&&<Proof id={proof} close={()=>setProof(undefined)}/>}
    {dispute&&<SupportForm screen="payments" transfer={dispute} timezone={timezone} close={()=>setDispute(undefined)} onSubmitted={reload}/>}
  </Panel>;
}
export function Bonuses({timezone}:{timezone:string}) {
  const {value,error}=useLoad<{id:string;amount:string;note:string;nickname:string;created_at:string;paid_at:string|null}[]>('/bonuses');
  if(!error&&!value?.length) return null;
  return <Panel title="Разовые бонусы">{error&&<Notice>{error}</Notice>}
    {value?.map(row=><article className="list-row" key={row.id}><span className="row-label"><strong>{row.nickname} · {rub(row.amount)}</strong>
      <small>{row.note} · {dt(row.created_at,timezone)}</small></span><strong>{row.paid_at?'Переведён':'К выплате'}</strong></article>)}
  </Panel>;
}
function Proof({id,close}:{id:string;close:()=>void}) {
  const [url,setUrl]=useState(''),[error,setError]=useState('');
  useEffect(()=>{const ctrl=new AbortController();let local='';evidence('/transfers/'+id+'/proof',ctrl.signal).then(blob=>{if(!ctrl.signal.aborted){local=URL.createObjectURL(blob);setUrl(local);}}).catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});return()=>{ctrl.abort();if(local)URL.revokeObjectURL(local);};},[id]);
  return <Modal title="Подтверждение перевода" close={close}>{error?<Notice>{error}</Notice>:url?<img className="proof-image" src={url} alt="Скриншот перевода"/>:<p>Загрузка…</p>}</Modal>;
}
export function ProfilePage({data,refresh}:{data:Dashboard;refresh:(message?:string)=>Promise<void>}) {
  const profile=data.profile;
  if(!profile)return null;
  return <><Panel title={data.actor.name} subtitle="Личный кабинет заместителя" action={<UserRound/>}>
    <dl className="details"><div><dt>Telegram ID</dt><dd>{data.actor.id}</dd></div><div><dt>Норма недели</dt><dd>{profile.week} / {profile.weekly_norm}</dd></div></dl>
    {profile.trial_until&&<p className="muted">Испытательный срок до {profile.trial_until.slice(0,10)} · {profile.trial_done??0} из {profile.trial_goal} строек</p>}
    <div className="progress"><span className="blue-fill" style={{width:Math.min(100,profile.week/Math.max(1,profile.weekly_norm)*100)+'%'}}/></div>
    <ActionForm submit={async form=>{await api('/profile','PATCH',{account:String(form.get('account')),remindCooldown:form.has('remind')});await refresh('Профиль сохранён');}}>
      <label>Сохранённый игровой счёт<input name="account" defaultValue={profile.account} maxLength={64}/></label>
      <p className="muted">Счёт подставляется в новые отчёты. Номер в уже отправленных отчётах сохраняется.</p>
      <label className="checkbox"><input name="remind" type="checkbox" defaultChecked={profile.remind_cooldown}/> Напоминать об окончании КД в личном чате</label>
      <p className="muted">Часовой пояс: {data.company.timezone}. Время, которое уже прошло, относится к следующему дню. При спящем сервере уведомление может задержаться.</p>
    </ActionForm>
  </Panel><Panel title="Доступность" subtitle="Укажите, в какие дни и часы можете брать стройки">
    <ActionForm label="Сохранить график" submit={async form=>{await api('/availability','PUT',{availability:String(form.get('availability'))});await refresh('График сохранён');}}>
      <label>Дни и время<textarea name="availability" maxLength={250} defaultValue={profile.availability}/></label>
    </ActionForm>
  </Panel><Panel title="Предупреждения">{profile.warnings.length?profile.warnings.map(w=><div className="history-item" key={w.id}>{w.reason}<small> · {dt(w.created_at,data.company.timezone)}</small></div>):<Empty title="Нет предупреждений"/>}</Panel></>;
}
export function Ranking({showProfit}:{showProfit:boolean}) {
  const [days,setDays]=useState(7),[sort,setSort]=useState('count');
  const {value,error}=useLoad<{telegram_id:string;nickname:string;count:number;profit:string}[]>('/ranking?days='+days);
  return <Panel title="Рейтинг заместителей" subtitle="По одобренным стройкам" action={<Trophy/>}><div className="segments">{[7,30,90].map(n=><button key={n} className={n===days?'current':''} onClick={()=>setDays(n)}>{n} дн.</button>)}</div>{showProfit&&<label className="ranking-sort">Сортировать<select value={sort} onChange={e=>setSort(e.target.value)}><option value="count">По стройкам</option><option value="profit">По прибыли компании</option></select></label>}{error&&<Notice>{error}</Notice>}{value?.slice().sort((a,b)=>Number(b[sort as 'count'|'profit'])-Number(a[sort as 'count'|'profit'])).map((r,i)=><div className="list-row" key={r.telegram_id}><span className="rank">{i+1}</span><span className="row-label"><strong>{r.nickname}</strong><small>{r.count} строек</small></span>{showProfit&&<strong>{rub(r.profit)}</strong>}</div>)}</Panel>;
}
export function Applications({timezone,onAccepted}:{timezone:string;onAccepted:()=>void}) {
  const {value,error,reload}=useLoad<{id:string;telegram_id:string;nickname:string;experience:string;availability:string;status:string;owner_note:string;answers:{question:string;answer:string}[]}[]>('/owner/applications');
  const [chosen,setChosen]=useState<string>();
  const [approved,setApproved]=useState<{id:string;telegram_id:string;nickname:string}>();
  const row=value?.find(r=>r.id===chosen);
  return <Panel title="Заявки на заместителя" subtitle="Кандидат заполняет анкету через /start в боте">{error&&<Notice>{error}</Notice>}{value?.filter(r=>r.status==='pending').map(r=><button className="list-row" key={r.id} onClick={()=>setChosen(r.id)}><span className="row-label"><strong>{r.nickname}</strong><small>{r.availability}</small></span><span>Рассмотреть →</span></button>)}{value&&!value.some(r=>r.status==='pending')&&<Empty title="Новых заявок нет"/>}
    {row&&<Modal title={'Заявка · '+row.nickname} close={()=>setChosen(undefined)}><p className="report-note">Опыт: {row.experience}</p><p className="report-note">Активность: {row.availability}</p><p className="muted">Telegram ID: {row.telegram_id}</p>
      {row.answers?.map((item,index)=><p key={index} className="report-note"><strong>{item.question}</strong> {item.answer}</p>)}
      <ActionForm label="Сохранить заметку" submit={async form=>{await api('/owner/applications/'+row.id+'/note','PUT',{note:String(form.get('note'))});reload();}}>
        <label>Личная заметка о кандидате<textarea name="note" maxLength={1000} defaultValue={row.owner_note}/></label>
      </ActionForm>
      <ActionForm label="Сохранить решение" submit={async form=>{
        const accept=form.get('decision')==='yes';
        await api('/owner/applications/'+row.id,'POST',{accept});
        if(accept) {setApproved(row);onAccepted();}
        setChosen(undefined);reload();
      }}><label>Решение<select name="decision"><option value="yes">Принять в команду</option><option value="no">Отклонить заявку</option></select></label></ActionForm></Modal>}
    {approved&&<Modal title={'Заявка принята · '+approved.nickname} close={()=>setApproved(undefined)}>
      <p>Заместителю открыт доступ к кабинету.</p>
      <TrainingAssignmentControl key={approved.id} deputy={approved.telegram_id} initial={null} timezone={timezone} onAssigned={onAccepted}/>
    </Modal>}
  </Panel>;
}
type Day={day:string;count:number;approved:number;profit:string;premium:string};
export function ActivityCalendar({data,select}:{data:Dashboard;select:(r:Report)=>void}) {
  const [month,setMonth]=useState(()=>new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',timeZone:data.company.timezone}).format(new Date()));
  const {value,error}=useLoad<Day[]>('/calendar?month='+month);
  const [selected,setSelected]=useState('');
  const [reports,setReports]=useState<Report[]>(),[issue,setIssue]=useState('');
  useEffect(()=>{if(!selected)return;const ctrl=new AbortController();setReports(undefined);setIssue('');api<Report[]>('/calendar/'+selected,'GET',undefined,ctrl.signal).then(setReports).catch(e=>{if(!ctrl.signal.aborted)setIssue(e.message);});return()=>ctrl.abort();},[selected]);
  const n=new Date(Number(month.slice(0,4)),Number(month.slice(5)),0).getDate();
  const offset=(new Date(month+'-01T12:00:00').getDay()+6)%7;
  return <Panel title="Календарь активности" subtitle="По дате подачи отчёта"><label className="month-picker">Месяц<input type="month" required value={month} onChange={e=>{if(e.target.value){setMonth(e.target.value);setSelected('');}}}/></label>{error&&<Notice>{error}</Notice>}
    <div className="activity-calendar">{['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d=><small key={d}>{d}</small>)}{Array.from({length:offset},(_,i)=><span key={'blank'+i}/>)}{Array.from({length:n},(_,i)=>{const date=month+'-'+String(i+1).padStart(2,'0'),row=value?.find(r=>r.day===date);return <button key={date} className={row?'active-day':''} aria-label={date+': '+(row?.count??0)+' отчётов'} onClick={()=>setSelected(date)}>{i+1}<small>{row?row.count+' шт.':'—'}</small></button>;})}</div>
    {selected&&<Modal title={'Отчёты за '+selected} close={()=>setSelected('')}>{issue&&<Notice>{issue}</Notice>}{reports?<ReportList reports={reports} timezone={data.company.timezone} select={r=>{setSelected('');select(r);}}/>:<p>Загрузка…</p>}</Modal>}
  </Panel>;
}
export function EvidenceGallery({id,hasEnd}:{id:string;hasEnd:boolean}) {
  const [urls,setUrls]=useState<string[]>([]),[error,setError]=useState(''),[index,setIndex]=useState<number|null>(null),[zoom,setZoom]=useState(false);
  const pointer=useRef(0);
  useEffect(()=>{const ctrl=new AbortController();const local:string[]=[];Promise.all((hasEnd?['start','end']:['start']).map(async stage=>{const blob=await evidence('/reports/'+id+'/evidence/'+stage,ctrl.signal);if(ctrl.signal.aborted)return '';const url=URL.createObjectURL(blob);local.push(url);return url;})).then(urls=>{if(!ctrl.signal.aborted)setUrls(urls);}).catch(e=>{if(!ctrl.signal.aborted)setError(e.message);});return()=>{ctrl.abort();local.forEach(URL.revokeObjectURL);};},[id,hasEnd]);
  const labels=['Начало стройки','Завершение стройки'];
  return <>{error&&<Notice>{error}</Notice>}<div className="photos">{urls.map((url,i)=><button type="button" className="gallery-thumb" key={url} onClick={()=>{setIndex(i);setZoom(false);}}><img src={url} alt={labels[i]}/><span>{labels[i]} ↗</span></button>)}</div>
    {index!==null&&<Modal fullscreen title={labels[index]} close={()=>setIndex(null)}><div className="gallery-view" onTouchStart={e=>{pointer.current=e.touches[0].clientX;}} onTouchEnd={e=>{const delta=e.changedTouches[0].clientX-pointer.current;if(Math.abs(delta)>50&&!zoom)setIndex((index+(delta<0?1:urls.length-1))%urls.length);}}><img className={zoom?'zoomed':''} src={urls[index]} alt={labels[index]} onClick={()=>setZoom(!zoom)}/></div><div className="gallery-controls"><button className="secondary" onClick={()=>{setZoom(false);setIndex((index+urls.length-1)%urls.length);}}>←</button><button className="secondary" onClick={()=>setZoom(!zoom)}>{zoom?'Уменьшить':'Увеличить'}</button><button className="secondary" onClick={()=>{setZoom(false);setIndex((index+1)%urls.length);}}>→</button></div></Modal>}
  </>;
}
