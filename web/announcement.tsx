import { useState } from 'react';
import { ArrowRight, BellRing, Pin, Trophy } from 'lucide-react';
import { api, dt, localDateTime, type Announcement, type AnnouncementAction } from './api.js';
import { useLoad } from './resources.js';
import { ActionForm, Notice, Panel } from './ui.js';

const actions={reports:'Открыть отчёты',contest:'Открыть конкурс',payments:'Открыть выплаты'} as const;
const styles={notice:{label:'Объявление',icon:Pin},important:{label:'Важно',icon:BellRing},contest:{label:'Конкурс',icon:Trophy}} as const;

export function AnnouncementCard({item,timezone,navigate}:{
  item:Omit<Announcement,'updatedAt'>;timezone:string;navigate?:(action:AnnouncementAction)=>void;
}) {
  const {label,icon:Icon}=styles[item.tone];
  return <article className={'pinned-announcement pinned-'+item.tone} aria-label="Закреплённое объявление">
    <div className="pinned-icon"><Icon aria-hidden="true" size={22}/></div>
    <div className="pinned-copy"><div className="pinned-label"><Pin aria-hidden="true" size={13}/> Закреплено · {label}</div>
      <h2>{item.title}</h2><p>{item.body}</p>
      {item.expiresAt&&<small>До {dt(item.expiresAt,timezone)} · {timezone}</small>}
      {item.action&&(navigate?<button type="button" className="secondary" onClick={()=>navigate(item.action!)}>
        {actions[item.action]} <ArrowRight size={15}/></button>:<span className="pinned-preview-action">{actions[item.action]}</span>)}
    </div>
  </article>;
}

export function AnnouncementEditor({timezone,onChange}:{timezone:string;onChange:()=>void}) {
  const stored=useLoad<Announcement|null>('/owner/announcement',undefined,true);
  return <Panel title="Закреплённое объявление" subtitle="На главном экране Mini App у всей команды">
    {stored.error&&<Notice>{stored.error}</Notice>}
    {stored.value===undefined&&!stored.error&&<p role="status">Загрузка объявления…</p>}
    {stored.value!==undefined&&<AnnouncementForm key={stored.value?.updatedAt??'new'} initial={stored.value}
      timezone={timezone} refresh={()=>{stored.reload();onChange();}}/>}
  </Panel>;
}

function AnnouncementForm({initial,timezone,refresh}:{initial:Announcement|null;timezone:string;refresh:()=>void}) {
  const [title,setTitle]=useState(initial?.title??'');
  const [body,setBody]=useState(initial?.body??'');
  const [tone,setTone]=useState<Announcement['tone']>(initial?.tone??'notice');
  const [action,setAction]=useState<AnnouncementAction|''>(initial?.action??'');
  const active=Boolean(initial&&(!initial.expiresAt||Date.parse(initial.expiresAt)>Date.now()));
  return <>
    <p className="muted">{active?'Сейчас закреплено':initial?'Срок объявления истёк':'Объявление ещё не закреплено'}</p>
    <ActionForm label={active?'Обновить объявление':'Закрепить объявление'} submit={async form=>{
      await api('/owner/announcement','PUT',{title,body,tone,action:action||null,expiresAt:String(form.get('expires')??'')||null});
      refresh();
    }}>
      <label>Заголовок<input required maxLength={70} value={title} onChange={event=>setTitle(event.target.value)} placeholder="Например, новые правила отчётов"/></label>
      <label>Текст объявления<textarea required maxLength={800} rows={4} value={body} onChange={event=>setBody(event.target.value)}/></label>
      <div className="form-grid">
        <label>Оформление<select value={tone} onChange={event=>setTone(event.target.value as Announcement['tone'])}>
          {Object.entries(styles).map(([key,style])=><option key={key} value={key}>{style.label}</option>)}
        </select></label>
        <label>Кнопка в объявлении<select value={action} onChange={event=>setAction(event.target.value as AnnouncementAction|'')}>
          <option value="">Без кнопки</option>{Object.entries(actions).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Показывать до · {timezone}<input name="expires" type="datetime-local" defaultValue={localDateTime(initial?.expiresAt,timezone)}/></label>
      </div>
      <p className="muted">Если оставить дату пустой, объявление будет закреплено до ручного снятия.</p>
      {(title.trim()||body.trim())&&<AnnouncementCard item={{title:title||'Заголовок объявления',body,tone,action:action||null,expiresAt:null}}
        timezone={timezone}/>}
    </ActionForm>
    {initial&&<ActionForm label="Снять объявление" valueClass="secondary" submit={async()=>{
      await api('/owner/announcement','DELETE');refresh();
    }}>{null}</ActionForm>}
  </>;
}
