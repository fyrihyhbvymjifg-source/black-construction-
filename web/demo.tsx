import { useState } from 'react';
import { ArrowLeft, BarChart3, ClipboardList, Wallet } from 'lucide-react';
import { labels, rub } from './api.js';
import { Modal, Panel } from './ui.js';

const sample=[
  {id:'DEMO-01',name:'Ivan_Builder',kind:'Высокая',state:'approved',premium:450000},
  {id:'DEMO-02',name:'Maks_Stroy',kind:'Средняя',state:'submitted',premium:250000},
  {id:'DEMO-03',name:'Oleg_Builder',kind:'Средняя',state:'approved',premium:250000},
] as const;
const pages=[{id:'overview',label:'Обзор',icon:BarChart3},{id:'reports',label:'Отчёты',icon:ClipboardList},{id:'payments',label:'Выплаты',icon:Wallet}] as const;
export function DemoCabinet() {
  const [kind,setKind]=useState<typeof pages[number]['id']>('overview');
  const [selected,setSelected]=useState<typeof sample[number]>();
  return <main className="demo-cabinet">
    <a className="text-button" href="./"><ArrowLeft size={17}/> Вернуться к входу</a>
    <section className="hero"><div className="hero-inner"><div className="hero-account"><span/> Демо с тестовыми данными</div>
      <h1>BLACK <em>CONSTRUCTION</em></h1><p>Откройте отчёты, посмотрите финансовый обзор и найдите ожидающие выплаты.</p></div></section>
    <nav className="ops-tabs" aria-label="Разделы демо">{pages.map(page=><button type="button" className={'secondary '+(kind===page.id?'current':'')}
      aria-pressed={kind===page.id} key={page.id} onClick={()=>setKind(page.id)}><page.icon size={16}/>{page.label}</button>)}</nav>
    {kind==='overview'&&<Panel title="Финансовый обзор"><div className="ops-cards">
      {([['Оборот',1500000],['Чистая прибыль',550000],['К выплате',700000]] as const).map(([label,amount])=><div key={label} className="card section-card"><small>{label}</small><strong>{rub(amount)}</strong></div>)}
    </div></Panel>}
    {kind==='reports'&&<Panel title="Журнал отчётов"><div className="ops-rows">{sample.map(report=><button type="button" className="list-row" key={report.id} onClick={()=>setSelected(report)}>
      <span className="row-label"><strong>{report.kind} · {report.name}</strong><small>{report.id}</small></span><strong>{labels[report.state]}</strong>
    </button>)}</div></Panel>}
    {kind==='payments'&&<Panel title="Начисленные премии"><div className="ops-rows">{sample.filter(row=>row.state==='approved').map(row=><div className="list-row" key={row.id}><strong>{row.name}</strong><span>{rub(row.premium)}</span></div>)}</div></Panel>}
    {selected&&<Modal title={'Отчёт '+selected.id} close={()=>setSelected(undefined)}><dl className="details">
      <div><dt>Заместитель</dt><dd>{selected.name}</dd></div><div><dt>Стройка</dt><dd>{selected.kind}</dd></div>
      <div><dt>Статус</dt><dd>{labels[selected.state]}</dd></div><div><dt>Премия</dt><dd>{rub(selected.premium)}</dd></div>
    </dl></Modal>}
  </main>;
}
