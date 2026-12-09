import { useState } from 'react';
import { ArrowDownRight, ArrowRight, ArrowUpRight, ChevronRight } from 'lucide-react';
import { kindLabels, rub, type Dashboard, type Kind } from './api.js';
import { useLoad } from './resources.js';
import { Empty, Modal, Notice, Pagination, Panel } from './ui.js';

type Point=Dashboard['points'][number];
type Build={id:string;kind:Kind;nickname:string;revenue:string;rent:string;premium:string;profit:string};
const displayDate=(day:string)=>day.split('-').reverse().join('.');
const color=(value:number)=>value<0?'daily-loss':value>0?'daily-gain':undefined;

export function ProfitComparison({data,openAnalytics}:{data:Dashboard;openAnalytics?:()=>void}) {
  const [detail,setDetail]=useState<{label:string;row:Point}>();
  const today=data.points.at(-1),yesterday=data.points.at(-2);
  if(!today||!yesterday||data.actor.role!=='owner') return null;
  const delta=Number(today.profit)-Number(yesterday.profit);
  const Trend=delta<0?ArrowDownRight:delta>0?ArrowUpRight:ArrowRight;
  return <>
    <Panel title="Прибыль за сегодня и вчера" subtitle={'По одобренным отчётам · '+data.company.timezone}
      action={openAnalytics&&<button className="secondary" onClick={openAnalytics}>Прибыль по дням <ArrowRight size={16}/></button>}>
      <div className="profit-strip">{([{label:'Сегодня',row:today},{label:'Вчера',row:yesterday}]).map(({label,row})=><button type="button"
        key={row.day} className="profit-day" onClick={()=>setDetail({label,row})}>
        <span>{label} · <time dateTime={row.day}>{displayDate(row.day)}</time><ChevronRight size={16} aria-hidden="true"/></span>
        <strong className={color(Number(row.profit))}>{rub(row.profit)}</strong>
        <small>Одобрено строек · {row.count??0}</small>
      </button>)}</div>
      <div className="profit-difference"><span>Разница с вчерашним днём</span><strong className={color(delta)}>
        <Trend size={17} aria-hidden="true"/> {delta>0?'+':''}{rub(delta)}</strong></div>
      <small className="muted">Сегодняшний итог ещё может измениться.</small>
    </Panel>
    {detail&&<ProfitDay key={detail.row.day} row={detail.row} label={detail.label} close={()=>setDetail(undefined)}/>}
  </>;
}

function ProfitDay({row,label,close}:{row:Point;label:string;close:()=>void}) {
  const [page,setPage]=useState(0);
  const {value,error,reload}=useLoad<{rows:Build[];more:boolean}>('/owner/profit/'+row.day+'?page='+page);
  return <Modal title={'Прибыль · '+label.toLowerCase()} close={close}>
    <p className="muted"><time dateTime={row.day}>{displayDate(row.day)}</time> · Одобрено строек · {row.count??0}</p>
    <dl className="details finance-details"><div><dt>Оборот</dt><dd>{rub(row.value)}</dd></div>
      <div><dt>Аренда</dt><dd>{rub(row.rent??0)}</dd></div><div><dt>Премии</dt><dd>{rub(row.premium)}</dd></div>
      <div><dt>Чистая прибыль</dt><dd className={color(Number(row.profit))}>{rub(row.profit)}</dd></div></dl>
    {error&&<><Notice>{error}</Notice><button className="secondary" onClick={reload}>Повторить загрузку</button></>}
    {!value&&!error&&<p role="status">Загрузка строек…</p>}
    {value?.rows.length===0&&<Empty title="За этот день нет одобренных строек"/>}
    <div className="ops-rows">{value?.rows.map(build=><details key={build.id} className="profit-build">
      <summary><span>{kindLabels[build.kind]} · {build.nickname} <small>#{build.id.slice(0,8).toUpperCase()}</small></span>
        <strong className={color(Number(build.profit))}>{rub(build.profit)}</strong></summary>
      <dl className="details"><div><dt>Доход</dt><dd>{rub(build.revenue)}</dd></div>
        <div><dt>Аренда</dt><dd>{rub(build.rent)}</dd></div><div><dt>Премия</dt><dd>{rub(build.premium)}</dd></div></dl>
    </details>)}</div>
    {value&&<Pagination page={page} more={value.more} onChange={setPage}/>}
  </Modal>;
}
