import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Banknote, Camera, Check, Clock3, FileCheck2, Wallet } from 'lucide-react';
import { api, haptic, kindLabels, rub, uploadEvidence, type Dashboard, type Kind, type Report } from './api.js';
import { ActionForm, motion, Notice, Photo } from './ui.js';
import { finishDraft, readDraft, saveDraft, type ReportDraft } from './report-drafts.js';
import { useLoad } from './resources.js';
import { siteIllustrations } from './site-illustrations.js';
import { EvidenceExamples } from './evidence-examples.js';
import './construction.css';

const imageTypes = 'image/png,image/jpeg,image/webp,.jpg,.jpeg';
const steps = ['Тип стройки', 'Игровой счёт', 'Два скриншота', 'Окончание КД', 'Проверка отчёта'];
type Refresh = (message?: string) => Promise<void>;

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
        <span className="construction-count">{step}/{steps.length}</span>
      </header>
      <ol className="construction-steps" aria-label="Шаги отчёта"
        style={{'--step-progress':(step - 1) / (steps.length - 1)} as CSSProperties}>
        {steps.map((label,i)=><li key={label} aria-current={step===i+1?'step':undefined} aria-label={label}
          className={step>i+1?'done':step===i+1?'current':''}><span>{step>i+1?<Check size={15}/>:i+1}</span><small>{['Объект','Счёт','Фото','КД','Проверка'][i]}</small></li>)}
      </ol>
      <motion.div key={step} initial={{opacity:0,y:8}} animate={{opacity:1,y:0}}
        transition={{duration:.26,ease:[.22,1,.36,1]}} className="construction-stage">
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
function RevisionFeedback({id,version}:{id:string;version:number}) {
  const {value}=useLoad<{notes:{version:number;stage:'start'|'end';note:string}[]}>('/reports/'+id+'/history');
  return <>{value?.notes.filter(note=>note.version===version).map(note=><Notice key={note.stage}>
    {note.stage==='start'?'Скриншот начала: ':'Скриншот завершения: '}{note.note}
  </Notice>)}</>;
}

export function TakeDialog({ data, report, initialKind, close, refresh }: {data:Dashboard;report?:Report;initialKind?:Kind;close:()=>void;refresh:Refresh}) {
  const draftKey=data.actor.id+':'+(report?.id??'new');
  const [draft,setDraft]=useState<ReportDraft>(()=>({
    requestId:crypto.randomUUID(),reportVersion:report?.version,step:1,kind:report?.kind??initialKind??'medium',
    account:report?.account??data.profile?.account??'',cooldown:report?.cooldown??'',assignment:'',photos:{},
  }));
  const current=useRef(draft);
  const [storage,setStorage]=useState<'loading'|'ready'|'saving'|'saved'|'unavailable'>('loading');
  const [online,setOnline]=useState(navigator.onLine);
  const [sending,setSending]=useState(false);
  const [conflict,setConflict]=useState(false);
  const [confirmDiscard,setConfirmDiscard]=useState(false);
  const [fileError,setFileError]=useState('');
  const closing=useRef(false);
  const controller=useRef<AbortController|null>(null);
  const [progress,setProgress]=useState<Record<string,number>>({});
  const {value:assignments}=useLoad<{id:string;title:string;report_id:string|null}[]>('/assignments');
  useEffect(()=>{
    let mounted=true;
    void readDraft(draftKey).then(saved=>{
      if(!mounted) return;
      if(saved&&saved.reportVersion===report?.version) {
        current.current=saved;setDraft(saved);setStorage('saved');
        setConflict(!report && Boolean(initialKind && initialKind!==saved.kind));
      } else setStorage('ready');
    }).catch(()=>{if(mounted)setStorage('unavailable');});
    function updateConnection() {setOnline(navigator.onLine);}
    window.addEventListener('online',updateConnection);
    window.addEventListener('offline',updateConnection);
    return ()=>{
      mounted=false;
      controller.current?.abort();
      window.removeEventListener('online',updateConnection);
      window.removeEventListener('offline',updateConnection);
    };
  },[draftKey,report?.version,initialKind]);

  function update(patch:Partial<ReportDraft>) {
    const next={...current.current,...patch};
    current.current=next;
    setDraft(next);
    setStorage('saving');
    return saveDraft(draftKey,next).then(()=>{
      if(current.current===next)setStorage('saved');
    }).catch(()=>{
      if(current.current===next)setStorage('unavailable');
    });
  }
  function changeStep(step:number) {void update({step});}
  function chooseFile(stage:'start'|'end',file?:File) {
    if(!file) return;
    if(!file.size || file.size>8*1024*1024) {
      setFileError('Выберите непустое изображение размером до 8 МБ.');
      return;
    }
    setFileError('');
    haptic('light');
    void update({photos:{...current.current.photos,[stage]:{file,key:crypto.randomUUID()}}});
  }
  async function sendScreenshot(stage:'start'|'end',signal:AbortSignal) {
    const photo=current.current.photos[stage];
    if(!photo) return undefined;
    if(photo.uploadedAt&&Date.now()-photo.uploadedAt<23*60*60*1000) return photo.key;
    try {
      await uploadEvidence(stage,photo.key,photo.file,percent=>setProgress(previous=>({...previous,[stage]:percent})),signal);
      await update({photos:{...current.current.photos,[stage]:{...photo,uploadedAt:Date.now()}}});
    } catch(error) {
      if(!signal.aborted) setProgress(previous=>({...previous,[stage]:-1}));
      throw error;
    }
    return photo.key;
  }
  async function sendReport() {
    if(!navigator.onLine) throw new Error('Связь пропала. Черновик можно отправить после подключения.');
    if(controller.current) return;
    const request=new AbortController();
    controller.current=request;
    setSending(true);
    try {
      const [start,end]=await Promise.allSettled([sendScreenshot('start',request.signal),sendScreenshot('end',request.signal)]);
      if(start.status==='rejected') throw start.reason;
      if(end.status==='rejected') throw end.reason;
      await api(report ? '/reports/'+report.id+'/complete' : '/reports/complete','POST',{
        requestId:draft.requestId,kind,account,cooldown,startKey:start.value,endKey:end.value,
        ...(report?{version:report.version}:assignment?{assignment}:{}),
      },request.signal);
      await finishDraft(draftKey,draft.requestId).catch(()=>undefined);
      closing.current=true;
      close();
      await refresh('Отчёт отправлен на проверку');
    } finally {
      controller.current=null;
      if(!closing.current)setSending(false);
    }
  }

  const {step,kind,account,cooldown,assignment,photos}=draft;
  const first=photos.start?.file;
  const second=photos.end?.file;
  if(storage==='loading') return <ConstructionFrame step={1} close={close}><p role="status">Открываем черновик…</p></ConstructionFrame>;
  if(conflict&&initialKind) return <ConstructionFrame step={step} close={close}>
    <div className="draft-conflict">
      <strong>Сохранён другой тип стройки</strong>
      <p>Вы выбрали «{kindLabels[initialKind]}». На устройстве есть черновик «{kindLabels[kind]}», шаг {step} из {steps.length}.</p>
      <button type="button" className="primary" onClick={()=>setConflict(false)}>Продолжить черновик</button>
      <button type="button" className="secondary" onClick={()=>{setConflict(false);changeStep(1);}}>Вернуться к выбору типа</button>
      <small>При смене типа счёт и фото сохранятся. Проверьте их перед отправкой.</small>
    </div>
  </ConstructionFrame>;
  return <ConstructionFrame step={step} close={()=>{if(!sending)close();}} back={!sending&&step>1?()=>changeStep(step-1):undefined}>
    <div className="draft-status" role="status">
      <span>{storage==='unavailable'?'Память устройства недоступна. Оставьте форму открытой до отправки.':
        storage==='saved'?'Черновик сохранён на устройстве':storage==='saving'?'Сохраняем на устройстве…':'Черновик сохраняется на устройстве'}</span>
      {!online&&<strong>Нет сети</strong>}
    </div>
    {storage==='saved'&&!sending&&<div className="draft-controls">
      {confirmDiscard?<><p>Удалить локальный черновик этого отчёта?</p>
        <button type="button" className="secondary" onClick={async()=>{
          try {await finishDraft(draftKey,draft.requestId);close();}
          catch {setStorage('unavailable');}
        }}>Да, удалить</button>
        <button type="button" className="text-button" onClick={()=>setConfirmDiscard(false)}>Оставить черновик</button></>
        :<button type="button" className="text-button" onClick={()=>setConfirmDiscard(true)}>Удалить черновик</button>}
    </div>}
    {step===1 && <>
      {report?.review_note && <Notice>{report.review_note}</Notice>}
      {report?.status==='revision'&&<RevisionFeedback id={report.id} version={report.version}/>}
      {!report&&assignments?.some(item=>!item.report_id)&&<label className="search-field">Назначенная стройка
        <select value={assignment} onChange={event=>void update({assignment:event.target.value})}><option value="">Без назначения</option>
          {assignments.filter(item=>!item.report_id).map(item=><option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>}
      <div className="construction-types">
        {(['high','medium'] as const).map(item=><button type="button" key={item} onClick={()=>{haptic('light');void update({kind:item});}}
          aria-pressed={kind===item} className={'construction-type'+(kind===item?' selected':'')}>
          <img src={siteIllustrations[item]} alt="" decoding="async"/>
          <span className="construction-selected" aria-hidden="true">{kind===item&&<Check size={15}/>}</span>
          <span className="construction-type-copy"><strong>{kindLabels[item]} стройка</strong><small>Премия {rub(data.rates[item].premium)}</small></span>
        </button>)}
      </div>
      {report&&kind!==report.kind&&<p className="construction-hint">Премия изменится с {rub(report.quoted_rates?.premium??data.rates[report.kind].premium)} до {rub(data.rates[kind].premium)}.</p>}
      <button type="button" className="construction-primary" onClick={()=>changeStep(2)}>Далее <ArrowRight size={22}/></button>
    </>}
    {step===2 && <ActionForm valueClass="construction-primary" label="Далее" submit={async form=>{
      const entered = String(form.get('account')).trim();
      if (!entered || /^[_—–-]+$/u.test(entered)) throw new Error('Укажите игровой банковский счёт.');
      await update({account:entered,step:3});
    }}>
      <div className="construction-info"><Wallet size={19}/><span>Nick_Name: <strong>{data.actor.name}</strong></span></div>
      <label>Игровой банковский счёт<input name="account" required maxLength={64} placeholder="Ваш игровой счёт" value={account} onChange={event=>void update({account:event.target.value})}/></label>
      {!report&&data.profile?.account&&<p className="construction-hint">Подставлен счёт из личного кабинета. Его можно изменить здесь или в профиле.</p>}
    </ActionForm>}
    {step===3 && <ActionForm valueClass="construction-primary" label="Далее" submit={async ()=>{
      if ((!first && !report) || (!second && !report?.has_end)) throw new Error('Добавьте оба скриншота.');
      changeStep(4);
    }}>
      <p className="construction-hint">Добавьте оба скриншота. Они сохранятся на устройстве вместе с черновиком.</p>
      <details className="construction-location"><summary>Примеры двух скриншотов</summary>
        <EvidenceExamples/>
      </details>
      <p className="muted" role="status">Прикреплено {Number(Boolean(first||report))+Number(Boolean(second||report?.has_end))} из 2</p>
      {fileError&&<Notice>{fileError}</Notice>}
      <div className="construction-pickers">
        <ScreenshotPicker existing={!!report} number={1} file={first} choose={file=>chooseFile('start',file)}/>
        <ScreenshotPicker existing={!!report?.has_end} number={2} file={second} choose={file=>chooseFile('end',file)}/>
      </div>
      {first&&second&&<button type="button" className="secondary" onClick={()=>{
        setProgress({});
        void update({photos:{start:{file:second,key:crypto.randomUUID()},end:{file:first,key:crypto.randomUUID()}}});
      }}>Поменять скриншоты местами</button>}
    </ActionForm>}
    {step===4 && <ActionForm valueClass="construction-primary" label="Далее" submit={async form=>{
      const entered = String(form.get('cooldown')).trim().replace(/^(\d):/,'0$1:');
      if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(entered)) throw new Error('Укажите время в формате ЧЧ:ММ.');
      await update({cooldown:entered,step:5});
    }}>
      <div className="construction-info"><Clock3 size={19}/><span>Часовой пояс компании: {data.company.timezone}.</span></div>
      <label>Окончание КД<input name="cooldown" required maxLength={5} placeholder="ЧЧ:ММ" value={cooldown} onChange={event=>void update({cooldown:event.target.value})}/></label>
    </ActionForm>}
    {step===5 && (report || (first && second)) && <ActionForm valueClass="construction-primary" label="Отправить в Telegram"
      disabled={!online} submit={sendReport}>
      {!online&&<p className="construction-hint">Как только связь вернётся, нажмите «Отправить в Telegram».</p>}
      <div className="construction-info"><FileCheck2 size={19}/><span>{kindLabels[kind]} стройка</span></div>
      <dl className="details construction-summary">
        <div><dt>Nick_Name</dt><dd>{data.actor.name}</dd></div>
        <div><dt>Банковский счёт</dt><dd>{account}</dd></div>
        <div><dt>Сумма за стройку</dt><dd><Banknote size={15}/> {rub(data.rates[kind].premium)}</dd></div>
        <div><dt>К выплате по принятым отчётам</dt><dd>{rub(Number(data.total.accrued)-Number(data.total.paid))}</dd></div>
        <div><dt>Окончание КД</dt><dd>{cooldown}</dd></div>
      </dl>
      {(['start','end'] as const).map((stage,index)=>progress[stage]!==undefined&&<label className="file-progress" key={stage}>
        Скриншот {index+1} · {progress[stage]<0?'нужен повтор':progress[stage]+'%'} <progress value={Math.max(0,progress[stage])} max={100}/>
      </label>)}
      <div className="photos">{[first,second].map((file,i)=>file?<FilePreview key={i} file={file} number={i+1}/>:report?<Photo key={i} id={report.id} stage={i===0?'start':'end'}/>:null)}</div>
    </ActionForm>}
  </ConstructionFrame>;
}
