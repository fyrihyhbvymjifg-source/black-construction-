import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Banknote, Camera, Check, Clock3, FileCheck2, Wallet } from 'lucide-react';
import { api, dt, kindLabels, rub, type Dashboard, type Kind, type Report } from './api.js';
import { ActionForm, motion, Photo, Timer } from './ui.js';
import './construction.css';

const imageTypes = 'image/png,image/jpeg,image/webp';
const steps = ['Тип стройки', 'Игровой счёт', 'Начало стройки', 'Завершение стройки', 'Проверка отчёта'];
type Refresh = (message?: string) => Promise<void>;

export function LaunchScreen() {
  return <section className="launch-screen" role="status" aria-label="Загрузка данных">
    <div className="launch-content">
      <div className="launch-mark" aria-hidden="true"><i/><i/><i/><i/></div>
      <div className="launch-brand" aria-label="BLACK CONSTRUCTION"><strong>BLACK</strong><span>CONSTRUCTION</span></div>
      <p>Строительная компания Kristvave</p>
      <div className="launch-progress" aria-hidden="true"><span/></div>
      <small>Загрузка данных…</small>
    </div>
  </section>;
}

function Crane() {
  return <span className="tower-crane" aria-hidden="true"><i/><i/><i/><i/></span>;
}

function ConstructionFrame({ step, close, back, children }: {step:number;close:()=>void;back?:()=>void;children:ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} className="construction-dialog" aria-label="Новая стройка"
    onCancel={event => {event.preventDefault();close();}} onClick={event => { if (event.target===event.currentTarget) close(); }}>
    <div className="construction-sheet">
      <header className="construction-header">
        <button type="button" className="construction-back" aria-label={back?'Предыдущий шаг':'Закрыть'} onClick={back ?? close}><ArrowLeft size={22}/></button>
        <div><h2>Новая стройка</h2><p>Подача отчёта о выполнении</p></div>
        <span className="construction-count">{step}/5</span>
      </header>
      <ol className="construction-steps" aria-label="Шаги отчёта">
        {steps.map((label,i)=><li key={label} aria-current={step===i+1?'step':undefined} aria-label={label}
          className={step>i+1?'done':step===i+1?'current':''}>{step>i+1?<Check size={15}/>:i+1}</li>)}
      </ol>
      <motion.div key={step} initial={{ opacity:0, y:5 }} animate={{ opacity:1, y:0 }} transition={{ duration:.2 }} className="construction-stage">
        <h3>{steps[step-1]}</h3>
        {children}
      </motion.div>
    </div>
  </dialog>;
}

export function fileValues(form: FormData) {
  for (const [name,value] of [...form]) {
    if (value instanceof File && !value.size) form.delete(name);
    if (value instanceof File && value.size > 8*1024*1024) throw new Error('Размер скриншота превышает 8 МБ.');
  }
  return form;
}

export function TakeDialog({ data, close, refresh }: {data:Dashboard;close:()=>void;refresh:Refresh}) {
  const requestId = useRef(crypto.randomUUID());
  const [step,setStep] = useState(1);
  const [kind,setKind] = useState<Kind>('high');
  const [account,setAccount] = useState('');
  const [balance,setBalance] = useState('');
  const [photo,setPhoto] = useState<File>();
  return <ConstructionFrame step={step} close={close} back={step>1?()=>setStep(step-1):undefined}>
    {step===1 && <>
      <div className="construction-types">
        {(['high','medium'] as const).map(item=><button type="button" key={item} onClick={()=>setKind(item)}
          aria-pressed={kind===item} className={kind===item?'selected':''}>
          <Crane/><strong>{kindLabels[item]} стройка</strong><span>Доход: {rub(data.rates[item].revenue)}</span><span>Премия: {rub(data.rates[item].premium)}</span>
        </button>)}
      </div>
      <button type="button" className="construction-primary" onClick={()=>setStep(2)}>Далее <ArrowRight size={22}/></button>
    </>}
    {step===2 && <ActionForm valueClass="construction-primary" label="Далее" submit={async form=>{
      const enteredAccount = String(form.get('account')).trim();
      if (!enteredAccount) throw new Error('Введите игровой банковский счёт.');
      setAccount(enteredAccount); setBalance(String(form.get('balanceBefore'))); setStep(3);
    }}>
      <div className="construction-info"><Wallet size={19}/><span>Укажи счёт и баланс перед началом работ.</span></div>
      <label>Игровой банковский счёт<input name="account" required maxLength={64} defaultValue={account}/></label>
      <label>Баланс до начала, ₽<input name="balanceBefore" inputMode="numeric" pattern="[0-9]{1,12}" required defaultValue={balance}/></label>
    </ActionForm>}
    {step===3 && <ActionForm valueClass="construction-primary" label="Начать стройку" submit={async form=>{
      form.set('requestId',requestId.current); form.set('kind',kind); form.set('account',account); form.set('balanceBefore',balance);
      if (photo) form.set('start',photo);
      await api('/reports','POST',fileValues(form)); await refresh('Стройка начата'); close();
    }}>
      <div className="construction-info"><Clock3 size={19}/><span>Таймер запустится после сохранения скриншота.</span></div>
      <label className="construction-upload"><Camera size={24}/><span>Скриншот начала</span>
        <input name="start" type="file" accept={imageTypes} required={!photo} onChange={event=>setPhoto(event.target.files?.[0])}/>
        {photo && <small>{photo.name}</small>}
      </label>
    </ActionForm>}
  </ConstructionFrame>;
}

export function FinishDialog({ report, data, close, refresh, offset }: {
  report:Report;data:Dashboard;close:()=>void;refresh:Refresh;offset:number;
}) {
  const [finish,setFinish] = useState<{balance:string;comment:string;photo:File}>();
  const [step,setStep] = useState(4);
  return <ConstructionFrame step={step} close={close} back={step===5?()=>setStep(4):undefined}>
    {step===4 && <ActionForm valueClass="construction-primary" label="Далее" submit={async form=>{
      const photo = fileValues(form).get('end') ?? finish?.photo;
      if (!(photo instanceof File)) throw new Error('Добавь скриншот завершения.');
      setFinish({ balance:String(form.get('balanceAfter')), comment:String(form.get('comment')), photo });
      setStep(5);
    }}>
      <div className="construction-info construction-time"><Clock3 size={19}/><span>Время в работе</span><Timer start={report.started_at} offset={offset}/></div>
      <label>Баланс после стройки, ₽<input name="balanceAfter" inputMode="numeric" pattern="[0-9]{1,12}" required defaultValue={finish?.balance}/></label>
      <label className="construction-upload"><Camera size={24}/><span>Скриншот завершения</span>
        <input name="end" type="file" accept={imageTypes} required={!finish}/>
        {finish && <small>Выбран: {finish.photo.name}</small>}
      </label>
      <label>Комментарий<textarea name="comment" rows={2} maxLength={750} defaultValue={finish?.comment}/></label>
    </ActionForm>}
    {step===5 && finish && <ActionForm valueClass="construction-primary" label="Отправить на проверку" submit={async form=>{
      form.set('version',String(report.version)); form.set('balanceAfter',finish.balance); form.set('comment',finish.comment); form.set('end',finish.photo);
      await api('/reports/'+report.id+'/submit','POST',fileValues(form));
      await refresh('Отчёт отправлен');close();
    }}>
      <div className="construction-info"><FileCheck2 size={19}/><span>{kindLabels[report.kind]} стройка</span></div>
      <dl className="details construction-summary">
        <div><dt>Начало</dt><dd>{dt(report.started_at,data.company.timezone)}</dd></div>
        <div><dt>Игровой счёт</dt><dd>{report.account}</dd></div>
        <div><dt>Баланс до начала</dt><dd>{rub(report.balance_before)}</dd></div>
        <div><dt>Баланс после стройки</dt><dd>{rub(finish.balance)}</dd></div>
        <div><dt>Премия после одобрения</dt><dd><Banknote size={15}/> {rub(data.rates[report.kind].premium)}</dd></div>
      </dl>
      <div className="construction-evidence"><Photo id={report.id} stage="start"/><div><Check size={18}/><span>Скриншот завершения<span className="evidence-name">{finish.photo.name}</span></span></div></div>
      {finish.comment && <p className="report-note">{finish.comment}</p>}
    </ActionForm>}
  </ConstructionFrame>;
}
