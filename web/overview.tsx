import { useState } from 'react';
import { ArrowRight, Banknote, ClipboardList, Landmark, TrendingUp, Wallet } from 'lucide-react';
import { dt, rub, type Dashboard, type Deputy, type Report } from './api.js';
import { BuildSummary, Chart, Empty, Metric, Modal, Panel, ReportList } from './ui.js';

type SelectReport = (report: Report) => void;

type FinanceMetric = 'profit'|'revenue'|'treasury'|'owed'|'accrued'|'paid';

export function Overview({ data, days, setDays, select, openReports, openApproved, openPayments, openAnalytics, take }: {
  data?: Dashboard; days: number; setDays: (n:number)=>void; select:SelectReport; openReports:()=>void;
  openApproved:()=>void;openPayments:()=>void;openAnalytics:()=>void;take:()=>void;
}) {
  const personal = data?.actor.role === 'deputy';
  const [detail,setDetail] = useState<FinanceMetric|null>(null);
  const total = data?.total;
  const active = data?.active;
  const revenue = Number(total?.revenue ?? 0);
  const rent = Number(total?.rent ?? 0);
  const accrued = Number(total?.accrued ?? 0);
  const paid = Number(total?.paid ?? 0);
  const metrics = {
    profit:{icon:TrendingUp,label:'Общая прибыль',note:'Доход минус аренда и премии',value:revenue-rent-accrued,tone:'gold',
      rows:[['Оборот',revenue],['Аренда',rent],['Начислено премий',accrued]]},
    revenue:{icon:Landmark,label:'Оборот компании',note:'Доход по одобренным стройкам',value:revenue,tone:'blue',
      rows:[['Высокие стройки',Number(data?.rateBreakdown?.high_revenue??0)],['Средние стройки',Number(data?.rateBreakdown?.medium_revenue??0)]]},
    treasury:{icon:Wallet,label:'Казна компании',note:'Доход минус аренда и выплаты',value:revenue-rent-paid,tone:'green',
      rows:[['Оборот',revenue],['Аренда',rent],['Выплачено в игре',paid],['Осталось выплатить',accrued-paid]]},
    owed:{icon:Banknote,label:personal?'Ожидает выплаты':'К выплате',note:personal?'Начисленные премии к выплате':'Долг перед заместителями',value:accrued-paid,tone:'blue',
      rows:[['Начислено премий',accrued],['Выплачено в игре',paid]]},
    accrued:{icon:TrendingUp,label:'Начислено премий',note:'По одобренным отчётам',value:accrued,tone:'gold',
      rows:[['Высокие стройки',Number(data?.rateBreakdown?.high_accrued??0)],['Средние стройки',Number(data?.rateBreakdown?.medium_accrued??0)]]},
    paid:{icon:Banknote,label:'Выплачено',note:'Подтверждено в игре',value:paid,tone:'green',
      rows:[['Начислено премий',accrued],['Осталось выплатить',accrued-paid]]},
  } satisfies Record<FinanceMetric,{icon:typeof TrendingUp;label:string;note:string;value:number;tone:string;rows:[string,number][]}>;
  const selected = detail && metrics[detail];
  return <>
    <div className={personal ? 'metrics' : 'metrics metrics-company'}>
      {(personal ? ['accrued','paid','owed'] as const : ['profit','revenue','treasury','owed'] as const).map(key=>{
        const {icon,label,note,value,tone} = metrics[key];
        return <Metric key={key} icon={icon} label={label} note={note} tone={tone} value={total?value:undefined}
          onOpen={total?()=>setDetail(key):undefined}/>;
      })}
    </div>
    {data&&!personal&&<Panel title="Чистая прибыль" subtitle="По одобренным отчётам"
      action={<button className="secondary" onClick={openAnalytics}>Таблица прибыли по дням <ArrowRight size={16}/></button>}>
      <div className="profit-strip">
        {[['Сегодня',data.points.at(-1)?.profit],['Вчера',data.points.at(-2)?.profit]].map(([label,amount])=><div key={label}>
          <span>{label}</span><strong className={Number(amount)<0?'daily-loss':Number(amount)>0?'daily-gain':undefined}>{rub(amount??0)}</strong>
        </div>)}
      </div>
    </Panel>}
    {selected && <Modal title={selected.label} close={()=>setDetail(null)}>
      <div className="finance-total"><small>За всё время</small><strong>{rub(selected.value)}</strong><span>{selected.note}</span></div>
      <dl className="details finance-details">{selected.rows.map(([label,amount])=><div key={label}><dt>{label}</dt><dd>{rub(amount)}</dd></div>)}</dl>
      <div className="finance-links">
        <button className="secondary" onClick={()=>{setDetail(null);openApproved();}}>Одобренные отчёты</button>
        <button className="primary" onClick={()=>{setDetail(null);openPayments();}}>Выплаты <ArrowRight size={17}/></button>
      </div>
    </Modal>}
    {personal && <Panel title={active ? 'Черновик отчёта' : 'Отчёт о стройке'} subtitle={active ? 'Черновик можно отправить с двумя скриншотами' : 'После стройки приложите два скриншота'}
      action={<button className="primary" onClick={take}>{active ? 'Продолжить отчёт' : 'Подать отчёт'}<ArrowRight size={17}/></button>}>
    </Panel>}
    <div className="analytics"><Chart data={data} days={days} setDays={setDays}/><BuildSummary data={data}/></div>
    <Panel title="Последние отчёты" subtitle="Статусы и история строительных работ" action={<button className="text-button" onClick={openReports}>Все отчёты <ArrowRight size={17}/></button>}>
      {data ? <ReportList reports={data.reports.slice(0,4)} timezone={data.company.timezone} select={select}/> :
        <Empty title="Войдите, чтобы просмотреть отчёты" icon={ClipboardList}/>}
    </Panel>
    {data?.profile && <Panel title="Моя норма" subtitle="Одобренные стройки за текущую неделю"><DeputyRecords deputy={data.profile} timezone={data.company.timezone}/></Panel>}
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
