import { useState } from 'react';
import { Bell, Clock3 } from 'lucide-react';
import { api, dt } from './api.js';
import { useLoad } from './resources.js';
import { ActionForm, Empty, Notice, Panel } from './ui.js';

type Inactivity={
  settings:{days:number;hour:number;enabled:boolean};
  members:{telegram_id:string;nickname:string;last_report:string|null;since:string;days:number;
    reminded_at:string|null;reminder_status:'queued'|'sent'|'unreachable'|null}[];
};
const date=(day:string)=>day.split('-').reverse().join('.');

export function TeamInactivity({timezone,open,revision}:{timezone:string;open:(id:string)=>void;revision:number}) {
  const {value,error,reload}=useLoad<Inactivity>('/owner/team-inactivity',String(revision),true);
  const [message,setMessage]=useState('');
  const settings=value?.settings;
  return <Panel title="Неактивные заместители" subtitle={settings?'Дней без отчёта для попадания в список · '+settings.days:undefined}
    action={<button type="button" className="secondary" onClick={reload}>Обновить список</button>}>
    {error&&<Notice>{error}</Notice>}
    {message&&<p role="status">{message}</p>}
    {!value&&!error&&<p role="status">Проверяем активность…</p>}
    {settings&&<details className="broadcast-options">
      <summary>Настроить напоминания · {settings.enabled?'автоматически':'вручную'}</summary>
      <ActionForm key={JSON.stringify(settings)} label="Сохранить настройки напоминаний" submit={async form=>{
        await api('/owner/team-inactivity','PUT',{days:Number(form.get('days')),hour:Number(form.get('hour')),enabled:form.has('enabled')});
        setMessage('Настройки напоминаний сохранены.');reload();
      }}>
        <p className="muted">Учитываются поданные отчёты, дата вступления и отпуска. На один период без отчётов — одно напоминание.</p>
        <div className="form-grid">
          <label>Дней без отчёта<input type="number" name="days" min={1} max={60} required defaultValue={settings.days}/></label>
          <label>Час отправки · {timezone}<input type="number" name="hour" min={0} max={23} required defaultValue={settings.hour}/></label>
        </div>
        <label className="checkbox"><input name="enabled" type="checkbox" defaultChecked={settings.enabled}/> Напоминать автоматически</label>
      </ActionForm>
    </details>}
    {value?.members.length===0&&<Empty icon={Clock3} title="Неактивных заместителей нет"/>}
    <div className="ops-rows">{value?.members.map(row=><article className="list-row inactive-member" key={row.telegram_id}>
      <div className="row-label"><strong>{row.nickname} · дней без отчёта: {row.days}</strong>
        <small>{row.last_report?'Последний отчёт · '+date(row.last_report):'Ещё не сдавал отчёты'} · Отсчёт с {date(row.since)}</small>
        {row.reminder_status==='queued'&&<small>Напоминание в очереди</small>}
        {row.reminder_status==='sent'&&<small>Напоминание отправлено{row.reminded_at?' · '+dt(row.reminded_at,timezone):''}</small>}
        {row.reminder_status==='unreachable'&&<small>Не доставлено · личный чат с ботом недоступен</small>}
      </div>
      <div className="inactive-member-actions">
        <button type="button" className="secondary" aria-label={'Открыть профиль '+row.nickname} onClick={()=>open(row.telegram_id)}>Профиль</button>
        {!row.reminder_status&&<ActionForm valueClass="secondary" label="Напомнить" submit={async()=>{
          await api('/owner/team-inactivity/'+row.telegram_id+'/remind','POST',{});
          setMessage('Напоминание для '+row.nickname+' поставлено в очередь.');reload();
        }}>{null}</ActionForm>}
        {row.reminder_status==='sent'&&<Bell size={16} aria-hidden="true"/>}
      </div>
    </article>)}</div>
  </Panel>;
}
