import { useState, type ReactNode } from 'react';
import { ArrowRight, Banknote, Clock3, Landmark, TrendingUp, Wallet } from 'lucide-react';
import { dt, rub, type Dashboard, type Deputy, type Report } from './api.js';
import { BuildSummary, Chart, Metric, Modal, Panel, ReportList } from './ui.js';
import { ProfitComparison } from './profit-comparison.js';
import { useLoad } from './resources.js';

type SelectReport = (report: Report) => void;

type FinanceMetric = 'profit'|'revenue'|'treasury'|'owed'|'accrued'|'paid';

export function Overview({ data, days, setDays, select, openReports, openApproved, openPayments, openAnalytics, shortcuts }: {
  data: Dashboard; days: number; setDays: (n:number)=>void; select:SelectReport; openReports:()=>void;
  openApproved:()=>void;openPayments:()=>void;openAnalytics:()=>void;shortcuts:ReactNode;
}) {
  const personal = data?.actor.role === 'deputy';
  const [detail,setDetail] = useState<FinanceMetric|null>(null);
  const total = data?.total;
  const today=useLoad<{cooldown:string|null}>(personal?'/today':null,data.serverTime.slice(0,16),true);
  const revenue = Number(total?.revenue ?? 0);
  const rent = Number(total?.rent ?? 0);
  const accrued = Number(total?.accrued ?? 0);
  const paid = Number(total?.paid ?? 0);
  const metrics = {
    profit:{icon:TrendingUp,label:'Общая прибыль',note:'Доход минус аренда и премии',value:revenue-rent-accrued,tone:'green',
      rows:[['Оборот',revenue],['Аренда',rent],['Начислено премий',accrued]]},
    revenue:{icon:Landmark,label:'Оборот компании',note:'Доход по одобренным стройкам',value:revenue,tone:'blue',
      rows:[['Высокие стройки',Number(data?.rateBreakdown?.high_revenue??0)],['Средние стройки',Number(data?.rateBreakdown?.medium_revenue??0)]]},
    treasury:{icon:Wallet,label:'Казна компании',note:'Доход минус аренда и выплаты',value:revenue-rent-paid,tone:'violet',
      rows:[['Оборот',revenue],['Аренда',rent],['Выплачено в игре',paid],['Осталось выплатить',accrued-paid]]},
    owed:{icon:Banknote,label:personal?'Ожидает выплаты':'К выплате',note:personal?'Начисленные премии к выплате':'Долг перед заместителями',value:accrued-paid,tone:'gold',
      rows:[['Начислено премий',accrued],['Выплачено в игре',paid]]},
    accrued:{icon:TrendingUp,label:'Начислено премий',note:'По одобренным отчётам',value:accrued,tone:'gold',
      rows:[['Высокие стройки',Number(data?.rateBreakdown?.high_accrued??0)],['Средние стройки',Number(data?.rateBreakdown?.medium_accrued??0)]]},
    paid:{icon:Banknote,label:'Выплачено',note:'Подтверждено в игре',value:paid,tone:'green',
      rows:[['Начислено премий',accrued],['Осталось выплатить',accrued-paid]]},
  } satisfies Record<FinanceMetric,{icon:typeof TrendingUp;label:string;note:string;value:number;tone:string;rows:[string,number][]}>;
  const selected = detail && metrics[detail];
  const recent=<Panel title="Последние отчёты" action={<button className="text-button" onClick={openReports}>Все отчёты <ArrowRight size={17}/></button>}>
    <ReportList reports={data.reports.slice(0,4)} timezone={data.company.timezone} select={select}/>
  </Panel>;
  return <>
    <div className={personal ? 'metrics' : 'metrics metrics-company'}>
      {(personal ? ['accrued','paid','owed'] as const : ['profit','revenue','treasury','owed'] as const).map(key=>{
        const {icon,label,note,value,tone} = metrics[key];
        return <Metric key={key} icon={icon} label={label} note={note} tone={tone} value={total?value:undefined}
          onOpen={total?()=>setDetail(key):undefined}/>;
      })}
    </div>
    {shortcuts}
    {personal&&data.profile&&<div className="personal-status">
      <Panel title="Норма на неделю"><p className="personal-value">{data.profile.week} <small>/ {data.profile.weekly_norm}</small></p>
        <div className="progress"><span className="violet-fill" style={{width:Math.min(100,data.profile.week/Math.max(1,data.profile.weekly_norm)*100)+'%'}}/></div></Panel>
      <Panel title="Ближайший КД" action={<Clock3 size={17}/>}><p className="personal-value">{today.value?.cooldown
        ? dt(today.value.cooldown,data.company.timezone):today.value?'—':today.error?'—':'…'}</p>
        {!today.value?.cooldown&&<small>{today.error?'Не удалось загрузить':today.value?'Ожиданий нет':'Загружаем'}</small>}
      </Panel>
    </div>}
    {personal&&recent}
    {personal&&data.profile&&Boolean(data.profile.warnings.length||data.profile.leaves.length)&&<Panel title="Предупреждения и отпуска">
      <DeputyRecords deputy={data.profile} timezone={data.company.timezone}/>
    </Panel>}
    <div className={personal?'personal-chart':'analytics'}><Chart data={data} days={days} setDays={setDays}/>{!personal&&<BuildSummary data={data}/>}</div>
    {!personal&&<><ProfitComparison data={data} openAnalytics={openAnalytics}/>{recent}</>}
    {selected && <Modal title={selected.label} close={()=>setDetail(null)}>
      <div className="finance-total"><small>За всё время</small><strong>{rub(selected.value)}</strong><span>{selected.note}</span></div>
      <dl className="details finance-details">{selected.rows.map(([label,amount])=><div key={label}><dt>{label}</dt><dd>{rub(amount)}</dd></div>)}</dl>
      <div className="finance-links">
        <button className="secondary" onClick={()=>{setDetail(null);openApproved();}}>Одобренные отчёты</button>
        <button className="primary" onClick={()=>{setDetail(null);openPayments();}}>Выплаты <ArrowRight size={17}/></button>
      </div>
    </Modal>}
  </>;
}

export function DeputyRecords({ deputy, timezone, remove }: {deputy:Deputy;timezone:string;remove?:(table:string,id:number)=>void}) {
  return <><div className="team-norm"><span>Норма на неделю</span><strong>{deputy.week} / {deputy.weekly_norm}</strong></div>
    <div className="progress"><span className="gold-fill" style={{width:Math.min(100,deputy.week/Math.max(1,deputy.weekly_norm)*100)+'%'}}/></div>
    <div className="records"><div><h3>Предупреждения</h3>{deputy.warnings.length ? deputy.warnings.map(item=><div className="record" key={item.id}>
      <span>{item.reason}<small>{dt(item.created_at,timezone)}</small></span>{remove && <button className="text-button" onClick={()=>remove('warnings',item.id)}>Снять</button>}</div>) : <p className="muted">Нет предупреждений</p>}</div>
    <div><h3>Отпуска</h3>{deputy.leaves.length ? deputy.leaves.map(item=><div className="record" key={item.id}>
      <span>{item.starts_on} — {item.ends_on}<small>{item.note}</small></span>{remove && <button className="text-button" onClick={()=>remove('leaves',item.id)}>Отменить</button>}</div>) : <p className="muted">Нет записей</p>}</div></div></>;
}
