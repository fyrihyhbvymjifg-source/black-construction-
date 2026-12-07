import { useEffect, useRef, useState } from 'react';
import { Bug, ImageIcon } from 'lucide-react';
import { api, dt, evidence, haptic } from './api.js';
import { ActionForm, Empty, Modal, Notice, Pagination, Panel } from './ui.js';
import { useLoad } from './workbench.js';
import './support.css';

type Ticket = {
  id:string; author_id:string; author_name:string; description:string;
  screen:string; app_version:string; created_at:string; closed_at:string|null; has_screenshot:boolean;
};

const code = (id:string) => id.slice(0,8).toUpperCase();
const screens:Record<string,string> = {
  overview:'Обзор',reports:'Отчёты',team:'Заместители',payments:'Выплаты',profile:'Мой профиль',
  today:'Сегодня',analytics:'Аналитика',contest:'Конкурс команды',history:'История действий',
  operations:'Управление',reviewer:'Проверка команды',settings:'Настройки',support:'Обращения',
};

export function SupportForm({screen,close}:{screen:string;close:()=>void}) {
  const request = useRef(crypto.randomUUID());
  const [submitted,setSubmitted]=useState<string>();
  return <Modal title="Сообщить о проблеме" close={close}>
    {submitted ? <div className="support-confirmation" role="status">
      <strong>Обращение #{code(submitted)} отправлено</strong>
      <button onClick={close} className="primary">Готово</button>
    </div> : <ActionForm label="Отправить обращение" submit={async form=>{
      const file=form.get('screenshot');
      if(file instanceof File && file.size>8*1024*1024) throw new Error('Скриншот должен быть меньше 8 МБ.');
      if(!(file instanceof File) || !file.size) form.delete('screenshot');
      form.set('requestId',request.current);
      form.set('screen',screen);
      form.set('appVersion',__APP_VERSION__);
      const result=await api<{id:string}>('/support','POST',form);
      setSubmitted(result.id);haptic('success');
    }}>
      <label>Описание проблемы<textarea name="description" rows={5} maxLength={1500} required
        placeholder="Что нажали, что ожидали и что произошло?"/></label>
      <label>Скриншот (необязательно)<input name="screenshot" type="file" accept="image/png,image/jpeg,image/webp"/></label>
      <p className="muted">Владелец получит описание, снимок и данные о текущем экране.</p>
      <dl className="details support-context">
        <div><dt>Экран</dt><dd>{screens[screen]??screen}</dd></div>
        <div><dt>Сборка</dt><dd>{__APP_VERSION__}</dd></div>
      </dl>
    </ActionForm>}
  </Modal>;
}

function SupportScreenshot({id}:{id:string}) {
  const [url,setUrl]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    const request=new AbortController();
    let local='';
    void evidence('/owner/support/'+id+'/screenshot',request.signal).then(blob=>{
      if(!request.signal.aborted) {local=URL.createObjectURL(blob);setUrl(local);}
    }).catch(error=>{if(!request.signal.aborted)setError(error.message);});
    return ()=>{request.abort();if(local)URL.revokeObjectURL(local);};
  },[id]);
  return error?<Notice>{error}</Notice>:url?<img className="support-screenshot" alt="Скриншот из обращения" src={url}/>:
    <p role="status">Загружаем скриншот…</p>;
}

function TicketDetails({id,timezone,close,changed}:{id:string;timezone:string;close:()=>void;changed:()=>void}) {
  const {value,error}=useLoad<Ticket>('/owner/support/'+id);
  const [showImage,setShowImage]=useState(false);
  return <Modal title={'Обращение #'+code(id)} close={close}>
    {error&&<Notice>{error}</Notice>}
    {!error&&!value&&<p role="status">Загружаем обращение…</p>}
    {value&&<>
      <dl className="details support-context">
        <div><dt>Автор</dt><dd>{value.author_name||value.author_id} · {value.author_id}</dd></div>
        <div><dt>Отправлено</dt><dd>{dt(value.created_at,timezone)}</dd></div>
        <div><dt>Экран</dt><dd>{screens[value.screen]??value.screen}</dd></div>
        <div><dt>Сборка</dt><dd>{value.app_version}</dd></div>
      </dl>
      <p className="support-description">{value.description}</p>
      {value.has_screenshot && (showImage?<SupportScreenshot id={value.id}/>:
        <button className="secondary" onClick={()=>setShowImage(true)}><ImageIcon size={17}/> Показать скриншот</button>)}
      <ActionForm label={value.closed_at?'Открыть повторно':'Отметить решённым'} submit={async()=>{
        await api('/owner/support/'+value.id,'PATCH',{closed:!value.closed_at});
        changed();close();
      }}>{null}</ActionForm>
    </>}
  </Modal>;
}

export function SupportInbox({timezone,initialTicket}:{timezone:string;initialTicket?:string|null}) {
  const [status,setStatus]=useState<'open'|'closed'>('open');
  const [page,setPage]=useState(0);
  const [selected,setSelected]=useState(initialTicket??'');
  const {value,error,reload}=useLoad<{rows:Ticket[];more:boolean}>('/owner/support?status='+status+'&page='+page);
  return <>
    <Panel title="Обращения команды" action={<div className="segments" aria-label="Статус обращений">
      {(['open','closed'] as const).map(item=><button type="button" className={status===item?'current':''} aria-pressed={status===item}
        key={item} onClick={()=>{setStatus(item);setPage(0);}}>{item==='open'?'Открытые':'Решённые'}</button>)}
    </div>}>
      {error&&<Notice>{error}</Notice>}
      {value?.rows.length===0&&<Empty icon={Bug} title={status==='open'?'Открытых обращений пока нет':'Решённых обращений пока нет'}/>}
      <div className="report-list">{value?.rows.map(ticket=><button className="list-row" key={ticket.id} onClick={()=>setSelected(ticket.id)}>
        <Bug size={19}/><span className="row-label"><strong>{ticket.description}</strong>
          <small>#{code(ticket.id)} · {ticket.author_name||ticket.author_id} · {screens[ticket.screen]??ticket.screen}</small></span>
        {ticket.has_screenshot&&<ImageIcon size={17} aria-label="Есть скриншот"/>}
      </button>)}</div>
      {value&&<Pagination page={page} more={value.more} onChange={setPage}/>}
    </Panel>
    {selected&&<TicketDetails key={selected} id={selected} timezone={timezone} close={()=>setSelected('')} changed={()=>{
      if(value?.rows.length===1&&page>0)setPage(page-1);else reload();
    }}/>}
  </>;
}
