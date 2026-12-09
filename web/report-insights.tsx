import { useState } from 'react';
import { dt, evidence, labels, rub, type Dashboard, type Report, type Status } from './api.js';
import { useLoad } from './resources.js';
import { ActionForm, Notice, Panel } from './ui.js';

export function DailyProfit({data}:{data:Dashboard}) {
  const personal=data.actor.role==='deputy';
  return <Panel title={personal?'Премии по дням':'Прибыль по дням'}
    subtitle={'По дате одобрения · '+data.company.timezone}>
    <div className="daily-report-scroll" tabIndex={0} role="region" aria-label="Таблица прибыли по дням">
      <table className="daily-report-table">
        <thead><tr><th>Дата</th><th>{personal?'Премии':'Чистая прибыль'}</th><th>Строек</th>{!personal&&<><th>Оборот</th><th>Аренда</th><th>Премии</th></>}</tr></thead>
        <tbody>{data.points.slice().reverse().map(row=><tr key={row.day}>
          <th scope="row"><time dateTime={row.day}>{row.day.split('-').reverse().join('.')}</time></th>
          <td>{personal?rub(row.premium):<strong className={Number(row.profit)<0?'daily-loss':Number(row.profit)>0?'daily-gain':undefined}>{rub(row.profit)}</strong>}</td>
          <td>{row.count??0}</td>
          {!personal&&<><td>{rub(row.value)}</td><td>{rub(row.rent??0)}</td><td>{rub(row.premium)}</td></>}
        </tr>)}</tbody>
      </table>
    </div>
    {!personal&&<p className="daily-report-scroll-hint muted">Оборот, аренда и премии — справа в таблице.</p>}
  </Panel>;
}

type Insights={
  week:{submitted:number;approved:number;revision:number;rejected:number;minutes:number|null};
  reasons:{reason:string;count:number}[]; hours:{hour:number;count:number}[];
  today:{day:string;approved:number;rejected:number;revision:number;premium:string};
};
type Diagnostics={
  group:boolean;topic:boolean;access:'all'|'limited'|'failed'|'unknown';
  latest:null|{delivery_result:string|null;delivered_at:string|null;last_error:string|null;attempts:number};
};
export function ReportDiagnostics({timezone}:{timezone:string}) {
  const {value,error,reload}=useLoad<Diagnostics>('/owner/reports/diagnostics');
  const access={all:'Бот может получать сообщения',limited:'Проверьте права бота и режим приватности',failed:'Telegram не подтвердил доступ',unknown:'Требуется подключить группу'};
  return <Panel title="Связь с темой «Отчёты»" action={<button className="secondary" onClick={reload}>Проверить снова</button>}>
    {error&&<Notice>{error}</Notice>}
    {!value&&!error&&<p role="status">Проверяем настройки и Telegram…</p>}
    {value&&<dl className="details">
      <div><dt>Группа</dt><dd>{value.group?'Подключена':'Не подключена'}</dd></div>
      <div><dt>Тема</dt><dd>{value.topic?'Настроена':'Не задана'}</dd></div>
      <div><dt>Доступ бота</dt><dd>{access[value.access]}</dd></div>
      <div><dt>Последняя карточка</dt><dd>{value.latest?
        value.latest.last_error??(value.latest.delivery_result==='sent'&&value.latest.delivered_at?
          'Отправлена · '+dt(value.latest.delivered_at,timezone):value.latest.delivered_at?'Обработана без публикации':'В очереди')
        :'Доставок пока нет'}</dd></div>
    </dl>}
  </Panel>;
}
export function ReportInsights({data}:{data:Dashboard}) {
  const {value,error}=useLoad<Insights>('/owner/reports/insights',data.serverTime.slice(0,16));
  const [diagnostics,setDiagnostics]=useState(false);
  return <>
    <Panel title="Сверка отчётов" subtitle="Сегодня и последние 7 дней по часовому поясу компании">
      {error&&<Notice>{error}</Notice>}
      {value&&<>
        <dl className="details">
          <div><dt>Одобрено сегодня</dt><dd>{value.today.approved} · {rub(value.today.premium)}</dd></div>
          <div><dt>Отклонено / на доработку сегодня</dt><dd>{value.today.rejected} / {value.today.revision}</dd></div>
          <div><dt>Подано за 7 дней</dt><dd>{value.week.submitted}</dd></div>
          <div><dt>Одобрено / на доработку / отклонено</dt><dd>{value.week.approved} / {value.week.revision} / {value.week.rejected}</dd></div>
          <div><dt>Среднее ожидание решения</dt><dd>{value.week.minutes===null?'Нужны проверенные отчёты':value.week.minutes+' мин'}</dd></div>
        </dl>
        <details className="history-item"><summary>Частые причины доработки</summary>
          {value.reasons.length?<ul>{value.reasons.map(row=><li key={row.reason}>{row.reason} · {row.count}</li>)}</ul>:<p>Причин за этот период пока нет.</p>}
        </details>
        <details className="history-item"><summary>Загрузка очереди по часам</summary>
          {value.hours.length?<dl className="details">{value.hours.map(row=><div key={row.hour}><dt>{String(row.hour).padStart(2,'0')}:00</dt><dd>{row.count}</dd></div>)}</dl>:<p>За этот период отчётов пока нет.</p>}
        </details>
      </>}
    </Panel>
    <Panel title="Выгрузка отчётов">
      <ActionForm label="Скачать CSV" submit={async form=>{
        const from=String(form.get('from')),to=String(form.get('to'));
        const params=new URLSearchParams({from,to});
        const url=URL.createObjectURL(await evidence('/owner/reports/export?'+params));
        const link=document.createElement('a');
        link.href=url;link.download=`reports-${from}-${to}.csv`;
        document.body.append(link);link.click();link.remove();
        window.setTimeout(()=>URL.revokeObjectURL(url),1000);
      }}>
        <div className="form-grid"><label>С даты<input name="from" type="date" required/></label><label>По дату<input name="to" type="date" required/></label></div>
      </ActionForm>
      <button className="text-button" type="button" onClick={()=>setDiagnostics(!diagnostics)}>{diagnostics?'Скрыть диагностику':'Проверить доставку в Telegram'}</button>
    </Panel>
    {diagnostics&&<ReportDiagnostics timezone={data.company.timezone}/>}
  </>;
}

type Amount={id:string;status:Status;amount:string|null;paid_amount:string|null;remaining:string|null;transfers:{id:string;amount:string;date:string}[]};
export function ReportAmounts({report,timezone,openTransfer}:{report:Report;timezone:string;openTransfer?:(id:string)=>void}) {
  const {value,error}=useLoad<Amount[]>('/reports/'+report.id+'/amounts',String(report.version)+report.status);
  const own=value?.find(row=>row.id===report.id);
  if(error) return <Notice>{error}</Notice>;
  if(!value) return <p role="status">Загружаем расчёт…</p>;
  const pending=value.filter(row=>row.status==='submitted');
  const owed=value.filter(row=>row.status==='approved'&&Number(row.remaining)>0);
  const sum=(rows:Amount[])=>rows.reduce((total,row)=>total+Number(row.remaining??0),0);
  return <>
    {own?.amount&&<dl className="details">
      <div><dt>По этому отчёту начислено</dt><dd>{rub(own.amount)}</dd></div>
      <div><dt>Выплачено</dt><dd>{rub(own.paid_amount??0)}</dd></div>
      <div><dt>Остаток</dt><dd>{rub(own.remaining??0)}</dd></div>
    </dl>}
    <dl className="details">
      <div><dt>Все отчёты на проверке</dt><dd>{rub(sum(pending))}</dd></div>
      <div><dt>Все одобренные к выплате</dt><dd>{rub(sum(owed))}</dd></div>
    </dl>
    {(pending.length>0||owed.length>0)&&<ul className="amount-report-list">{[...pending,...owed].map(row=><li key={row.id}>
      #{row.id.slice(0,8).toUpperCase()} · {labels[row.status]} · {rub(row.remaining??0)}
    </li>)}</ul>}
    {!!own?.transfers.length&&<dl className="details">{own.transfers.map(transfer=><div key={transfer.id}>
      <dt>Перевод #{transfer.id.slice(0,8).toUpperCase()} · {dt(transfer.date,timezone)}</dt><dd>{rub(transfer.amount)}</dd>
    </div>)}</dl>}
  </>;
}
