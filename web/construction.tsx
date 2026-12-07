import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Banknote, Camera, Check, Clock3, FileCheck2, Wallet } from 'lucide-react';
import { api, kindLabels, rub, type Dashboard, type Kind, type Report } from './api.js';
import { ActionForm, motion, Notice, Photo } from './ui.js';
import './construction.css';

const imageTypes = 'image/png,image/jpeg,image/webp';
const steps = ['Тип стройки', 'Игровой счёт', 'Два скриншота', 'Окончание КД', 'Проверка отчёта'];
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
  return <dialog ref={ref} className="construction-dialog" aria-label="Отчёт о стройке"
    onCancel={event => {event.preventDefault();close();}} onClick={event => { if (event.target===event.currentTarget) close(); }}>
    <div className="construction-sheet">
      <header className="construction-header">
        <button type="button" className="construction-back" aria-label={back?'Предыдущий шаг':'Закрыть'} onClick={back ?? close}><ArrowLeft size={22}/></button>
        <div><h2>Отчёт о стройке</h2><p>Строительная компания Kristvave</p></div>
        <span className="construction-count">{step}/5</span>
      </header>
      <ol className="construction-steps" aria-label="Шаги отчёта">
        {steps.map((label,i)=><li key={label} aria-current={step===i+1?'step':undefined} aria-label={label}
          className={step>i+1?'done':step===i+1?'current':''}>{step>i+1?<Check size={15}/>:i+1}</li>)}
      </ol>
      <motion.div key={step} initial={{ opacity:0 }} animate={{ opacity:1 }} transition={{ duration:.19 }} className="construction-stage">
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

function ScreenshotPicker({number,file,existing,choose}: {number:1|2;file?:File;existing?:boolean;choose:(file?:File)=>void}) {
  const [preview,setPreview] = useState('');
  useEffect(() => {
    if (!file) {setPreview('');return;}
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  },[file]);
  const label = `Скриншот ${number}`;
  return <label className="construction-upload construction-picker">
    {preview ? <img src={preview} alt=""/> : <Camera size={24}/>}
    <span>{label}</span>
    <small>{file?.name ?? (existing?'Скриншот сохранён · нажмите для замены':'Нажмите, чтобы выбрать')}</small>
    <input aria-label={label} type="file" accept={imageTypes} required={!file&&!existing} onChange={event=>choose(event.target.files?.[0])}/>
  </label>;
}

function FilePreview({file,number}:{file:File;number:number}) {
  const [url,setUrl]=useState('');
  useEffect(()=>{const url=URL.createObjectURL(file);setUrl(url);return()=>URL.revokeObjectURL(url);},[file]);
  return <figure className="photo"><img src={url} alt={'Скриншот '+number+' перед отправкой'}/><figcaption>{file.name}</figcaption></figure>;
}

export function TakeDialog({ data, report, close, refresh }: {data:Dashboard;report?:Report;close:()=>void;refresh:Refresh}) {
  const requestId = useRef(crypto.randomUUID());
  const [step,setStep] = useState(1);
  const [kind,setKind] = useState<Kind>(report?.kind ?? 'medium');
  const [account,setAccount] = useState(report?.account ?? data.profile?.account ?? '');
  const [first,setFirst] = useState<File>();
  const [second,setSecond] = useState<File>();
  const [cooldown,setCooldown] = useState(report?.cooldown ?? '');
  return <ConstructionFrame step={step} close={close} back={step>1?()=>setStep(step-1):undefined}>
    {step===1 && <>
      {report?.review_note && <Notice>{report.review_note}</Notice>}
      <div className="construction-types">
        {(['high','medium'] as const).map(item=><button type="button" key={item} onClick={()=>setKind(item)}
          aria-pressed={kind===item} className={kind===item?'selected':''}>
          <Crane/><strong>{kindLabels[item]} стройка</strong><span>Доход: {rub(data.rates[item].revenue)}</span><span>Премия: {rub(data.rates[item].premium)}</span>
        </button>)}
      </div>
      <button type="button" className="construction-primary" onClick={()=>setStep(2)}>Далее <ArrowRight size={22}/></button>
    </>}
    {step===2 && <ActionForm valueClass="construction-primary" label="Далее" submit={async form=>{
      setAccount(String(form.get('account')));setStep(3);
    }}>
      <div className="construction-info"><Wallet size={19}/><span>Nick_Name: <strong>{data.actor.name}</strong></span></div>
      <label>Игровой банковский счёт<input name="account" required maxLength={64} placeholder="Ваш игровой счёт" defaultValue={account}/></label>
    </ActionForm>}
    {step===3 && <ActionForm valueClass="construction-primary" label="Далее" submit={async ()=>{
      if ((!first || !second)&&!report) throw new Error('Добавьте оба скриншота.');
      if ([first,second].some(file=>file && file.size>8*1024*1024)) throw new Error('Максимальный размер одного скриншота — 8 МБ.');
      setStep(4);
    }}>
      <p className="construction-hint">Загрузите оба скриншота за один раз.</p>
      <div className="construction-pickers">
        <ScreenshotPicker existing={!!report} number={1} file={first} choose={setFirst}/>
        <ScreenshotPicker existing={!!report?.has_end} number={2} file={second} choose={setSecond}/>
      </div>
    </ActionForm>}
    {step===4 && <ActionForm valueClass="construction-primary" label="Далее" submit={async form=>{
      const entered = String(form.get('cooldown')).trim().replace(/^(\d):/,'0$1:');
      if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(entered)) throw new Error('Укажите время в формате ЧЧ:ММ.');
      setCooldown(entered);setStep(5);
    }}>
      <div className="construction-info"><Clock3 size={19}/><span>Часовой пояс компании: {data.company.timezone}.</span></div>
      <label>Окончание КД<input name="cooldown" required maxLength={5} placeholder="ЧЧ:ММ" defaultValue={cooldown}/></label>
    </ActionForm>}
    {step===5 && (report || (first && second)) && <ActionForm valueClass="construction-primary" label="Отправить в Telegram" submit={async form=>{
      form.set('requestId',requestId.current);form.set('kind',kind);form.set('account',account);
      form.set('cooldown',cooldown);if(first)form.set('start',first);if(second)form.set('end',second);
      if (report) form.set('version',String(report.version));
      await api(report ? '/reports/'+report.id+'/complete' : '/reports/complete','POST',fileValues(form));
      await refresh('Отчёт отправлен в Telegram');close();
    }}>
      <div className="construction-info"><FileCheck2 size={19}/><span>{kindLabels[kind]} стройка</span></div>
      <dl className="details construction-summary">
        <div><dt>Nick_Name</dt><dd>{data.actor.name}</dd></div>
        <div><dt>Банковский счёт</dt><dd>{account}</dd></div>
        <div><dt>Сумма за стройку</dt><dd><Banknote size={15}/> {rub(data.rates[kind].premium)}</dd></div>
        <div><dt>К выплате по принятым отчётам</dt><dd>{rub(Number(data.total.accrued)-Number(data.total.paid))}</dd></div>
        <div><dt>Окончание КД</dt><dd>{cooldown}</dd></div>
      </dl>
      <div className="photos">{[first,second].map((file,i)=>file?<FilePreview key={i} file={file} number={i+1}/>:report?<Photo key={i} id={report.id} stage={i===0?'start':'end'}/>:null)}</div>
    </ActionForm>}
  </ConstructionFrame>;
}
