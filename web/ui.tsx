import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent, type ReactNode } from 'react';
import { AnimatePresence, m as motion, animate, useReducedMotion } from 'motion/react';
import { ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, Building2, ChartNoAxesCombined, CircleAlert,
  FileImage, FileText, HardHat, Layers3, X } from 'lucide-react';
import { dt, evidence, kindLabels, labels, rub, type Dashboard, type Report } from './api.js';

export function Logo({compact=false}:{compact?:boolean}) {
  return <div className={'brand'+(compact?' brand-compact':'')}><div className="brand-mark" aria-hidden="true"><i/><i/></div>
    <div><strong>KRISTVAVE</strong>{!compact&&<span>Строительная компания на BLACK RUSSIA</span>}</div></div>;
}
export function Empty({ title, note, icon: Icon = FileText }: { title: string; note?: string; icon?: typeof FileText }) {
  return <div className="empty"><span className="empty-icon"><Icon size={20}/></span><strong>{title}</strong>{note && <span>{note}</span>}</div>;
}
export function Notice({ children }: { children: ReactNode }) {
  return <div className="notice" role="alert"><CircleAlert size={18}/>{children}</div>;
}
export function Counter({ value }: { value?: number }) {
  const [shown, setShown] = useState(value ?? 0);
  const previous = useRef(value === undefined ? 0 : value);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (value === undefined) return;
    if (reduced || previous.current===value) { previous.current = value; setShown(value); return; }
    const animation = animate(previous.current, value, { duration: .55, onUpdate: current => {
      previous.current = current; setShown(current);
    } });
    return () => animation.stop();
  }, [value,reduced]);
  return value === undefined ? <span className="unknown">—</span> : <>{rub(Math.round(shown))}</>;
}
export function Metric({ icon: Icon, label, value, note, tone = 'gold', onOpen }: {
  icon: typeof FileText; label: string; value?: number; note: string; tone?: string; onOpen?: () => void;
}) {
  const contents = <>
    <span className="metric-top">
      <span className={'metric-icon ' + tone}><Icon size={20}/></span>{onOpen && <ArrowUpRight size={17} className="metric-arrow"/>}
    </span>
    <span className="metric-label">{label}</span><strong><Counter value={value}/></strong><small>{note}</small>
  </>;
  return onOpen
    ? <button type="button" className="card metric metric-action" onClick={onOpen} aria-label={label+' — подробнее'}>{contents}</button>
    : <div className="card metric">{contents}</div>;
}

export function Panel({ title, subtitle, action, children, className = '' }: {
  title: string; subtitle?: string; action?: ReactNode; children?: ReactNode; className?: string;
}) {
  return <section className={'card panel ' + className}><header className="panel-title"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</header>{children}</section>;
}
export function PriorityCard({icon:Icon,title,note,label,run}: {
  icon:typeof FileText;title:string;note:string;label?:string;run?:()=>void;
}) {
  return <section className="priority-card">
    <span className="priority-icon"><Icon size={24}/></span>
    <div><small>В фокусе</small><h2>{title}</h2><p>{note}</p></div>
    {label&&run&&<button type="button" className="primary" onClick={run}>{label}<ArrowRight size={17}/></button>}
  </section>;
}

const axis = new Intl.NumberFormat('ru-RU',{notation:'compact',maximumFractionDigits:1});
const chartDate = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',timeZone:'UTC'});

export function Chart({ data, days, setDays }: { data?: Dashboard; days: number; setDays: (n: number) => void }) {
  const [selected, setSelected] = useState<number | null>(null);
  const personal = data?.actor.role === 'deputy';
  const points = data?.points.map(p => ({ day: p.day, value: Number(personal ? p.premium : p.profit) })) ?? [];
  const values = points.map(point=>point.value);
  const hasActivity = values.some(value=>value!==0);
  const low = Math.min(0,...values);
  const high = Math.max(0,...values);
  const span = Math.max(1000,high-low);
  const step = 10 ** Math.floor(Math.log10(span / 4));
  const floor = Math.floor(low / step) * step;
  const ceiling = Math.ceil(Math.max(high,low+span) / step) * step;
  const x = (n: number) => 12 + n / Math.max(1,points.length - 1) * 576;
  const y = (n: number) => 137 - 122 * (n-floor) / (ceiling-floor);
  const line = hasActivity ? points.map((point,i) => (i === 0 ? 'M' : 'L') + x(i) + ' ' + y(point.value)).join(' ') : '';
  const hoverIndex = !hasActivity || selected === null ? -1 : Math.min(points.length - 1,selected);
  const hover = points[hoverIndex];
  const reduced = useReducedMotion();
  const dateStep = Math.max(1,Math.ceil((points.length-1)/5));
  function selectPoint(event:PointerEvent<SVGSVGElement>) {
    if (!hasActivity) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const relative = ((event.clientX - rect.left) / rect.width * 600 - 12) / 576;
    setSelected(Math.max(0,Math.min(points.length-1,Math.round(relative*(points.length-1)))));
  }
  return <Panel title={personal ? 'Динамика премий' : 'Динамика прибыли'} subtitle={personal ? 'Начисления по одобренным отчётам' : 'Доход за вычетом аренды и премий'} className="chart-card"
    action={<div className="segments" aria-label="Период графика">{[7,30,90].map(n => <button type="button" className={n===days?'current':''} aria-pressed={n===days} key={n} onClick={() => {setSelected(null);setDays(n);}}>{n} дн.</button>)}</div>}>
    <div className="plot">
      <div className="plot-labels" aria-hidden="true">{[1,.75,.5,.25,0].map(t => <span key={t}>{hasActivity ? axis.format(floor+(ceiling-floor)*t) : t === 0 ? '0' : ''}</span>)}</div>
      <div className="plot-main" onMouseLeave={() => setSelected(null)}>
        <svg viewBox="0 0 600 150" preserveAspectRatio="none" role="img" aria-label="График по дням"
          onPointerMove={selectPoint} onPointerDown={selectPoint}>
          <defs><linearGradient id="chart-area" x1="0" x2="0" y1="0" y2="1"><stop stopColor="var(--accent)" stopOpacity=".26"/><stop offset="1" stopColor="var(--accent)" stopOpacity="0"/></linearGradient></defs>
          {[15,45.5,76,106.5,137].map(value => <line key={value} x1="0" y1={value} x2="600" y2={value} className="chart-grid"/>)}
          {floor<0&&<line className="chart-zero" x1="0" x2="600" y1={y(0)} y2={y(0)}/>}
          {line && <><path d={line + ` L ${x(points.length-1)} ${y(0)} L 12 ${y(0)} Z`} fill="url(#chart-area)"/>
            <motion.path key={days + line} d={line} className="chart-line" initial={{ pathLength: reduced ? 1 : 0 }} animate={{ pathLength:1 }} transition={{ duration:.65 }}/></>}
          {hover && <><line x1={x(hoverIndex)} x2={x(hoverIndex)} y1="15" y2="137" className="chart-hover"/><circle cx={x(hoverIndex)} cy={y(hover.value)} r="5" fill="var(--accent)"/></>}
        </svg>
        {!hasActivity && <div className="plot-empty"><ChartNoAxesCombined size={25}/><span>{data ? 'За этот период сумма не менялась' : 'Данные доступны после входа'}</span></div>}
        {hover && <output className="plot-tooltip" style={{ '--plot-x': x(hoverIndex)/6 + '%' } as CSSProperties}>{chartDate.format(new Date(hover.day+'T00:00:00Z'))} · {rub(hover.value)}</output>}
        <div className="plot-dates" aria-hidden="true">{(points.length ? points.filter((_,i) => i % dateStep === 0 || i === points.length-1).map(p=>p.day) : ['Пн','Вт','Ср','Чт','Пт','Сб','Вс']).map(day => <span key={day}>{points.length ? chartDate.format(new Date(day+'T00:00:00Z')) : day}</span>)}</div>
        {hasActivity && <label className="visually-hidden">Выбрать день графика<input type="range" min="0" max={points.length-1} value={hoverIndex < 0 ? 0 : hoverIndex} onFocus={()=>setSelected(current=>current??0)} onChange={event => setSelected(Number(event.target.value))}/></label>}
      </div>
    </div>
  </Panel>;
}
export function BuildSummary({ data }: { data?: Dashboard }) {
  const summary = data?.period;
  return <Panel title="Стройки" subtitle="По типам за выбранный период" action={<span className="subtle-icon"><Building2 size={19}/></span>} className="build-summary">
    {(['high','medium'] as const).map((kind,i) => {
      const rate = data?.rates[kind];
      const count = summary?.[kind];
      const share = count && summary?.total ? Math.round(count/summary.total*100) : 0;
      const Icon = i===0 ? Building2 : Layers3;
      return <div className="build-row" key={kind}><div className="build-row-top"><span className={'metric-icon '+(i===0?'gold':'blue')}><Icon size={18}/></span>
        <div><strong>{kindLabels[kind]}</strong>{rate&&<small>{rub(data?.actor.role==='deputy'?rate.premium:rate.revenue)} за объект</small>}</div>
        <b>{count ?? '—'}</b></div>
        <div className="progress"><motion.span className={i===0?'gold-fill':'blue-fill'} initial={{width:0}} animate={{width:share+'%'}}/></div></div>;
    })}
    <div className="build-total"><span><HardHat size={17}/> Всего одобрено</span><strong>{summary?.total ?? '—'}</strong></div>
  </Panel>;
}
export function StatusChip({ report }: { report: Report }) { return <span className={'status '+report.status}><i/>{labels[report.status]}</span>; }
export function ReportList({ reports, timezone, select }: { reports: Report[]; timezone?: string; select: (report: Report) => void }) {
  if (!reports.length) return <Empty title="Отчётов пока нет" note="Здесь появятся отчёты по стройкам." />;
  return <div className="report-list">{reports.map(report => <button className="list-row" key={report.id} onClick={() => select(report)}>
    <span className="metric-icon gold"><FileText size={17}/></span><span className="row-label"><strong>{kindLabels[report.kind]} · {report.nickname}</strong><small>{dt(report.ended_at ?? report.started_at,timezone)}{report.status==='submitted'&&report.submitted_at&&' · '+Math.max(0,Math.floor((Date.now()-Date.parse(report.submitted_at))/3600000))+' ч в очереди'}</small></span><StatusChip report={report}/><ArrowUpRight size={16} className="muted"/>
  </button>)}</div>;
}
export function Modal({ title, children, close, fullscreen=false }: { title: string; children: ReactNode; close: () => void; fullscreen?:boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); return () => dialog?.close(); }, []);
  return <dialog ref={ref} className={'modal'+(fullscreen?' fullscreen-modal':'')} aria-label={title} onCancel={event => {event.preventDefault();close();}}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <motion.div className="modal-body" initial={{ opacity: 0, y: 12 }} animate={{ opacity:1,y:0 }}><header><h2>{title}</h2>
      <button className="icon-btn" type="button" onClick={close} aria-label="Закрыть"><X size={21}/></button></header>{children}</motion.div>
  </dialog>;
}
export function Photo({ id, stage }: { id: string; stage: 'start'|'end' }) {
  const [state,setState] = useState<{ url?: string; error?: string }>({});
  const [zoom,setZoom] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    let url = '';
    evidence(`/reports/${id}/evidence/${stage}`,ctrl.signal).then(blob => {
      if (!ctrl.signal.aborted) { url=URL.createObjectURL(blob); setState({url}); }
    }).catch(error => { if (!ctrl.signal.aborted) setState({error:error.message}); });
    return () => { ctrl.abort(); if (url) URL.revokeObjectURL(url); };
  },[id,stage]);
  const label = stage === 'start' ? 'Начало стройки' : 'Завершение стройки';
  return <figure className="photo"><button type="button" aria-expanded={zoom} disabled={!state.url} onClick={() => setZoom(!zoom)} className={zoom?'zoom':''} aria-label={'Увеличить фото: '+label}>
    {state.url ? <img src={state.url} alt={label}/> : <span><FileImage size={20}/> {state.error ?? 'Загрузка…'}</span>}</button><figcaption>{label}</figcaption></figure>;
}
export function ActionForm({ submit, children, label = 'Сохранить', valueClass = 'primary', disabled = false }: {
  submit: (data: FormData) => Promise<void>; children: ReactNode; label?: string; valueClass?: string; disabled?:boolean;
}) {
  const [pending,setPending] = useState(false);
  const [error,setError] = useState('');
  async function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || pending) return;
    const values = new FormData(event.currentTarget);
    setPending(true); setError('');
    try { await submit(values); } catch (failure) { setError(failure instanceof Error ? failure.message : 'Ошибка соединения.'); }
    finally { setPending(false); }
  }
  return <form className="form" onSubmit={handle}><fieldset disabled={disabled || pending}>{children}</fieldset>
    {error && <Notice>{error}</Notice>}<button type="submit" className={valueClass} disabled={disabled || pending}>{pending?'Сохранение…':label}</button></form>;
}
export function Pagination({ page, more, onChange }: {page:number;more:boolean;onChange:(page:number)=>void}) {
  if (!page && !more) return null;
  return <div className="pagination"><button className="secondary" disabled={!page} onClick={() => onChange(page-1)}>Назад</button>
    <span>Страница {page+1}</span><button className="secondary" disabled={!more} onClick={() => onChange(page+1)}>Дальше</button></div>;
}
export function Timer({ start, offset }: { start: string; offset: number }) {
  const [time,setTime] = useState(Date.now);
  useEffect(() => { const interval = setInterval(() => setTime(Date.now()),1000); return () => clearInterval(interval); },[]);
  const n = Math.max(0,Math.floor((time + offset - new Date(start).getTime())/1000));
  return <span className="timer">{[Math.floor(n/3600), Math.floor(n/60)%60,n%60].map(unit => String(unit).padStart(2,'0')).join(':')}</span>;
}
export function FinanceIcon() { return <ArrowDownRight size={18}/>; }
export { AnimatePresence, motion, BarChart3 };
