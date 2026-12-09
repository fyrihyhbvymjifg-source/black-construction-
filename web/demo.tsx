import { useState } from 'react';
import { ArrowLeft, BarChart3, CalendarDays, ChevronRight, ClipboardList, Wallet } from 'lucide-react';
import { labels, rub } from './api.js';
import { ScenicHero } from './scenic-hero.js';
import { Modal, Panel, PriorityCard } from './ui.js';

const sample=[
  {id:'DEMO-01',name:'Ivan_Builder',kind:'Высокая',state:'approved',premium:450000},
  {id:'DEMO-02',name:'Maks_Stroy',kind:'Средняя',state:'submitted',premium:250000},
  {id:'DEMO-03',name:'Oleg_Builder',kind:'Средняя',state:'approved',premium:250000},
] as const;
const pages=[{id:'overview',label:'Обзор',icon:BarChart3},{id:'today',label:'Сегодня',icon:CalendarDays},{id:'reports',label:'Отчёты',icon:ClipboardList},{id:'payments',label:'Выплаты',icon:Wallet}] as const;
function ReportPhotoExample() {
  return <main className="demo-cabinet">
    <Panel title="Два учебных кадра" subtitle="Схема для первого отчёта. В игре сделайте собственные скриншоты.">
      <div className="lesson-photos">
        {[
          {image:'/construction.webp',caption:'1. Взятие стройки в офисе',time:'18:10',detail:'На снимке видно, что стройку взяли.'},
          {image:'/construction-night-mobile.webp',caption:'2. Завершение стройки',time:'18:28',detail:'На снимке видно, что работа завершена.'},
        ].map(frame=><figure key={frame.caption}>
          <div className="lesson-frame"><img src={frame.image} alt="Иллюстрация для учебного примера"/>
            <span className="lesson-time">/time · {frame.time}</span></div>
          <figcaption><strong>{frame.caption}</strong><p>{frame.detail} Строка /time читается на кадре.</p></figcaption>
        </figure>)}
      </div>
    </Panel>
    <a className="text-button" href="?demo=1">Открыть демо кабинета</a>
  </main>;
}

export function DemoCabinet() {
  const [kind,setKind]=useState<typeof pages[number]['id']>('overview');
  const [selected,setSelected]=useState<typeof sample[number]>();
  if(new URLSearchParams(location.search).get('training')==='1') return <ReportPhotoExample/>;
  return <main className="demo-cabinet">
    <a className="text-button" href="./"><ArrowLeft size={17}/> Вернуться к входу</a>
    <ScenicHero workspace><div className="hero-inner"><div className="hero-account"><span/> Демо с тестовыми данными</div>
      <h1>BLACK <em>CONSTRUCTION</em></h1><p>Кабинет строительной компании</p>
      <div className="hero-entry-actions">
        <button className="primary hero-action" onClick={()=>setKind('reports')}><ClipboardList size={17}/> Проверить отчёты</button>
        <button className="secondary hero-action" onClick={()=>setKind('today')}><CalendarDays size={17}/> План на сегодня</button>
      </div></div>
      <div className="hero-summary">
        <button onClick={()=>setKind('reports')}><ClipboardList size={18}/><span><small>На проверке</small><strong>1</strong></span><ChevronRight size={16}/></button>
        <button onClick={()=>setKind('payments')}><Wallet size={18}/><span><small>К выплате</small><strong>{rub(700000)}</strong></span><ChevronRight size={16}/></button>
      </div>
    </ScenicHero>
    <nav className="ops-tabs" aria-label="Разделы демо">{pages.map(page=><button type="button" className={'secondary '+(kind===page.id?'current':'')}
      aria-pressed={kind===page.id} key={page.id} onClick={()=>setKind(page.id)}><page.icon size={16}/>{page.label}</button>)}</nav>
    {kind==='overview'&&<Panel title="Финансовый обзор"><div className="ops-cards">
      {([['Оборот',1500000],['Чистая прибыль',550000],['К выплате',700000]] as const).map(([label,amount])=><div key={label} className="card section-card"><small>{label}</small><strong>{rub(amount)}</strong></div>)}
    </div></Panel>}
    {kind==='today'&&<div className="today-workspace">
      <PriorityCard icon={ClipboardList} title="Отчёты ждут проверки" note="В очереди: 1" label="Открыть очередь" run={()=>setSelected(sample[1])}/>
      <Panel title="Сводка на сегодня"><div className="today-cards">
        <button className="card section-card" onClick={()=>setKind('reports')}><ClipboardList size={22}/><small>Отчёты</small><strong>1 на проверке</strong></button>
        <button className="card section-card" onClick={()=>setKind('payments')}><Wallet size={22}/><small>К выплате</small><strong>{rub(700000)}</strong></button>
      </div></Panel>
    </div>}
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
