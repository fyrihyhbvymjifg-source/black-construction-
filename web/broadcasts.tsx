import { useEffect, useRef, useState } from 'react';
import { Megaphone, Pin } from 'lucide-react';
import { api, dt, evidence, localDateTime } from './api.js';
import { useLoad } from './resources.js';
import { ActionForm, Empty, Notice, Panel } from './ui.js';
import { AnnouncementEditor } from './announcement.js';

type Member={telegram_id:string;nickname:string;brigade:string};
type Entry={id:string;text:string;sent_at:string|null;cancelled_at:string|null;scheduled_at:string|null;total:number;delivered:number};
type Recipient={deputy_id:string;nickname:string;active:boolean;sent_at:string|null;confirmed_at:string|null;responded_at:string|null;
  reminded_at:string|null;failure:string|null;votes:number[]};
type Reply={id:string;deputy_id:string;body:string;created_at:string;from_owner:boolean;has_photo:boolean};
type Broadcast=Entry&{
  has_photo:boolean;members:string[]|null;options:string[];confirm_read:boolean;allow_reply:boolean;multiple:boolean;
  priority:boolean;closes_at:string|null;recipients:Recipient[];replies:Reply[];
};

const templates=[
  {label:'Срок сдачи',text:'🏗 Заместители, сдайте отчёты по завершённым стройкам до [время] по МСК. Прикрепите два скриншота с /time.'},
  {label:'Нужен заместитель',text:'🏗 Кто сможет взять стройку сегодня? Нажмите «Ответить» и укажите удобное время по МСК.'},
  {label:'Правила отчётов',text:'📸 Для отчёта нужны два скриншота с /time: момент взятия стройки в офисе и момент её завершения.'},
];

function TeamPhoto({path,alt}:{path:string;alt:string}) {
  const [url,setUrl]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{
    const request=new AbortController();
    let preview='';
    void evidence(path,request.signal).then(blob=>{
      if(!request.signal.aborted) {preview=URL.createObjectURL(blob);setUrl(preview);}
    }).catch(error=>{if(!request.signal.aborted)setError(String(error.message));});
    return ()=>{request.abort();if(preview)URL.revokeObjectURL(preview);};
  },[path]);
  return error?<Notice>{error}</Notice>:url?<img className="broadcast-photo" src={url} alt={alt}/>:<p role="status">Загружаем фото…</p>;
}

function status(row:Entry) {
  if(row.cancelled_at) return 'Отменена';
  if(!row.sent_at) return 'Черновик';
  if(row.scheduled_at&&Date.parse(row.scheduled_at)>Date.now()) return 'Запланирована';
  return `Доставлено ${row.delivered} из ${row.total}`;
}

export function BroadcastCenter({timezone,refresh}:{timezone:string;refresh:()=>void}) {
  const [view,setView]=useState<'messages'|'announcement'>('messages');
  return <>
    <nav className="ops-tabs" aria-label="Рассылки и объявления">
      <button type="button" className={'secondary '+(view==='messages'?'current':'')} aria-pressed={view==='messages'}
        onClick={()=>setView('messages')}><Megaphone size={16}/> Сообщения команде</button>
      <button type="button" className={'secondary '+(view==='announcement'?'current':'')} aria-pressed={view==='announcement'}
        onClick={()=>setView('announcement')}><Pin size={16}/> Объявление</button>
    </nav>
    <div className="broadcast-workspace" hidden={view!=='messages'}><Broadcasts timezone={timezone}/></div>
    {view==='announcement'&&<AnnouncementEditor timezone={timezone} onChange={refresh}/>}
  </>;
}

export function Broadcasts({timezone}:{timezone:string}) {
  const saved=useLoad<Entry[]>('/owner/broadcasts');
  const people=useLoad<Member[]>('/owner/broadcasts/members');
  const [selected,setSelected]=useState<string>();
  const [draft,setDraft]=useState(0);
  const [searchHistory,setSearchHistory]=useState('');
  const current=useLoad<Broadcast>(selected?'/owner/broadcasts/'+selected:null,undefined,true);
  function reload() { saved.reload();if(selected)current.reload(); }
  const history=saved.value?.filter(row=>row.text.toLocaleLowerCase().includes(searchHistory.trim().toLocaleLowerCase()));
  return <>
    {selected&&current.error&&<Notice>{current.error}</Notice>}
    {selected&&!current.value&&!current.error&&<p role="status">Загружаем рассылку…</p>}
    {people.error&&<Notice>{people.error}</Notice>}
    {(!selected||current.value?.id===selected)&&<BroadcastDetails key={selected??'draft-'+draft} timezone={timezone}
      initial={selected?current.value:undefined} members={people.value??[]} select={setSelected} reload={reload}
      newDraft={()=>{setSelected(undefined);setDraft(current=>current+1);}}/>}
    <Panel title="История рассылок">
      {saved.error&&<Notice>{saved.error}</Notice>}
      {saved.value&&saved.value.length>0&&<label>Поиск по тексту <input type="search" value={searchHistory}
        onChange={event=>setSearchHistory(event.target.value)} placeholder="Найти сообщение"/></label>}
      {history?.length===0&&<Empty title={searchHistory?'Рассылки не найдены':'Рассылок пока нет'}/>}
      <div className="ops-rows">{history?.map(row=><button type="button" className="list-row"
        aria-pressed={selected===row.id} key={row.id} onClick={()=>{setSelected(row.id);window.scrollTo({top:0});}}>
        <span className="row-label"><strong>{row.text.slice(0,100)}</strong><small>{status(row)}</small></span>
      </button>)}</div>
    </Panel>
  </>;
}

function BroadcastDetails({timezone,initial,members,select,reload,newDraft}:{
  timezone:string;initial?:Broadcast;members:Member[];select:(id:string)=>void;reload:()=>void;newDraft:()=>void;
}) {
  const requestId=useRef(initial?.id??crypto.randomUUID());
  const [body,setBody]=useState(initial?.text??'');
  const [recipients,setRecipients]=useState<string[]|null>(initial?.members??null);
  const [search,setSearch]=useState('');
  const [notice,setNotice]=useState('');
  const [problem,setProblem]=useState('');
  const [optionText,setOptionText]=useState(initial?.options.join('\n')??'');
  const [photo,setPhoto]=useState<File>();
  const [photoPreview,setPhotoPreview]=useState('');
  const [confirmation,setConfirmation]=useState(initial?.confirm_read??true);
  const [replies,setReplies]=useState(initial?.allow_reply??true);
  const [multiple,setMultiple]=useState(initial?.multiple??false);
  const [priority,setPriority]=useState(initial?.priority??false);
  const [schedule,setSchedule]=useState(()=>localDateTime(initial?.scheduled_at,timezone));
  const [deadline,setDeadline]=useState(()=>localDateTime(initial?.closes_at,timezone));
  const [replyTo,setReplyTo]=useState('');
  const [waiting,setWaiting]=useState(false);
  const [filter,setFilter]=useState('all');
  const [confirmSend,setConfirmSend]=useState(false);
  const [removePhoto,setRemovePhoto]=useState(false);
  const hasSent=Boolean(initial?.sent_at);
  const eligible=(row:Recipient)=>row.active&&row.sent_at&&!row.confirmed_at&&!row.reminded_at;
  const traffic=initial?.recipients??[];
  const remindCount=traffic.filter(eligible).length;
  const reminderOpen=initial?.confirm_read&&!initial.cancelled_at&&(!initial.closes_at||Date.parse(initial.closes_at)>Date.now());
  const showing=traffic.filter(row=>filter==='unread'?row.sent_at&&!row.confirmed_at:filter==='no-reply'?!row.responded_at:
    filter==='failed'?row.failure:true);
  const options=optionText.split('\n').map(line=>line.trim()).filter(Boolean);
  const count=recipients===null?members.length:members.filter(member=>recipients.includes(member.telegram_id)).length;
  const visible=members.filter(member=>member.nickname.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  useEffect(()=>{
    if(!photo) {setPhotoPreview('');return;}
    const url=URL.createObjectURL(photo);setPhotoPreview(url);
    return ()=>URL.revokeObjectURL(url);
  },[photo]);

  async function save() {
    if(!body.trim()) throw new Error('Напишите текст рассылки.');
    const form=new FormData();
    form.set('settings',JSON.stringify({text:body,members:recipients,options,confirmRead:confirmation,allowReply:replies,multiple,priority,
      scheduledAt:schedule||null,closesAt:deadline||null}));
    if(photo) form.set('photo',photo);
    if(removePhoto) form.set('removePhoto','1');
    await api('/owner/broadcasts/'+requestId.current,'PUT',form);
  }

  async function action(name:string,message:string) {
    if(waiting) return;
    setWaiting(true);setProblem('');setNotice('');
    try {
      if(!hasSent&&['save','preview','send'].includes(name)) await save();
      if(name==='copy') {
        const copy=await api<{id:string}>('/owner/broadcasts/'+requestId.current+'/copy','POST',{});
        select(copy.id);
      } else {
        if(name!=='save') {
          const result=await api<{count?:number}>('/owner/broadcasts/'+requestId.current+'/'+name,'POST',{});
          if(name==='remind') message=result.count?'В очереди напоминаний: '+result.count:'Получателей для напоминания сейчас нет.';
        }
        if(!initial) select(requestId.current);
      }
      if(name==='send'||name==='copy') window.scrollTo({top:0});
      setConfirmSend(false);reload();setNotice(message);
    } catch(error) {setProblem(error instanceof Error?error.message:'Не удалось выполнить действие.');}
    finally {setWaiting(false);}
  }
  return <Panel title={hasSent?'Ответы и доставка':initial?'Редактировать черновик':'Новая рассылка'}
    subtitle={!hasSent?'Сообщение придёт заместителям в личный чат с ботом':undefined}
    action={initial&&<button type="button" className="secondary" onClick={newDraft}>Новая рассылка</button>}>
    {problem&&<Notice>{problem}</Notice>}
    {notice&&<p role="status">{notice}</p>}
    {hasSent?<div className="broadcast-preview">{initial!.text}</div>:<>
      <div className="broadcast-editor">
        <label>Сообщение<textarea value={body} onChange={event=>setBody(event.target.value)} rows={5} maxLength={900}
          placeholder="Что нужно сообщить заместителям?"/></label>
        <label>Шаблон сообщения<select value="" onChange={event=>setBody(event.target.value)}>
          <option value="" disabled>Выбрать шаблон</option>
          {templates.map(template=><option key={template.label} value={template.text}>{template.label}</option>)}
        </select></label>
        <label>Фото<input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg" onChange={event=>setPhoto(event.target.files?.[0])}/></label>
        {initial?.has_photo&&<label className="checkbox"><input type="checkbox" checked={removePhoto} onChange={event=>setRemovePhoto(event.target.checked)}/> Убрать сохранённое фото</label>}
      </div>
      <div className="broadcast-buttons">
        <label className="checkbox"><input type="checkbox" checked={confirmation} onChange={event=>setConfirmation(event.target.checked)}/> Кнопка «Ознакомился»</label>
        <label className="checkbox"><input type="checkbox" checked={replies} onChange={event=>setReplies(event.target.checked)}/> Разрешить текст и фото</label>
        <label className="checkbox"><input type="checkbox" checked={priority} onChange={event=>setPriority(event.target.checked)}/> Отметить как важное</label>
      </div>
      <details className="broadcast-options" open={recipients!==null?true:undefined}><summary>
        Получатели · {recipients===null?'Вся команда': 'Выбрано вручную'} · {count}
      </summary><fieldset className="broadcast-members">
        <div className="broadcast-buttons">
          <button type="button" className="secondary" onClick={()=>setRecipients(null)}>Вся команда</button>
          <button type="button" className="secondary" onClick={()=>setRecipients([])}>Очистить выбор</button>
          <label>Выбрать бригаду <select value="" onChange={event=>setRecipients(members.filter(member=>member.brigade===event.target.value).map(member=>member.telegram_id))}>
            <option value="" disabled>Бригада</option>{[...new Set(members.map(member=>member.brigade).filter(Boolean))].map(name=><option key={name}>{name}</option>)}
          </select></label>
        </div>
        <label>Поиск по нику <input type="search" value={search} onChange={event=>setSearch(event.target.value)}/></label>
        <div className="broadcast-member-list">{visible.map(member=><label key={member.telegram_id} className="checkbox">
          <input type="checkbox" checked={recipients===null||recipients.includes(member.telegram_id)} onChange={event=>{
            const ids=recipients??members.map(row=>row.telegram_id);
            setRecipients(event.target.checked?[...ids,member.telegram_id]:ids.filter(id=>id!==member.telegram_id));
          }}/>{member.nickname}{member.brigade?' · '+member.brigade:''}
        </label>)}</div>
      </fieldset></details>
      <details className="broadcast-options" open={initial&&(options.length>0||schedule||deadline)?true:undefined}>
        <summary>Опрос и расписание</summary>
        <div className="form-grid">
          <label>Варианты ответа, по одному на строку<textarea rows={3} value={optionText} onChange={event=>setOptionText(event.target.value)} placeholder={'Да\nНет'}/></label>
          <label className="checkbox"><input type="checkbox" checked={multiple} onChange={event=>setMultiple(event.target.checked)}/> Несколько вариантов</label>
          <label>Отправить позднее · {timezone}<input type="datetime-local" value={schedule} onChange={event=>setSchedule(event.target.value)}/></label>
          <label>Закрыть ответы · {timezone}<input type="datetime-local" value={deadline} onChange={event=>setDeadline(event.target.value)}/></label>
        </div>
      </details>
      <div className="broadcast-preview">
        {photoPreview?<img className="broadcast-photo" src={photoPreview} alt="Фото рассылки"/>:
          initial?.has_photo&&!removePhoto?<TeamPhoto path={'/owner/broadcasts/'+initial.id+'/photo'} alt="Фото рассылки"/>:null}
        <p>{priority?'❗ Важно\n\n':''}{body||'Текст появится здесь'}</p>
        <div className="broadcast-buttons">{[...options,...(confirmation?['Ознакомился']:[]),...(replies?['Ответить']:[])].map((label,index)=>
          <span key={index} className="status">{label}</span>)}</div>
      </div>
      <div className="broadcast-buttons">
        <button type="button" className="secondary" disabled={waiting} onClick={()=>void action('save','Черновик сохранён.')}>Сохранить</button>
        <button type="button" className="secondary" disabled={waiting} onClick={()=>void action('preview','Тестовое сообщение в очереди.')}>Отправить себе</button>
        <button type="button" className="primary" disabled={waiting||count===0||!body.trim()} onClick={()=>setConfirmSend(true)}>Запустить рассылку</button>
      </div>
      {confirmSend&&<div className="broadcast-confirm"><strong>{schedule?'Запланировать':'Отправить'} · получателей {count}{schedule?' · '+schedule.replace('T',' ')+' · '+timezone:''}</strong><div className="broadcast-buttons">
        <button type="button" className="primary" disabled={waiting} onClick={()=>void action('send','Рассылка добавлена в очередь.')}>Подтвердить</button>
        <button type="button" className="secondary" onClick={()=>setConfirmSend(false)}>Назад</button></div></div>}
    </>}
    {initial?.sent_at&&<>
      <div className="broadcast-totals">
        <div><strong>{traffic.filter(row=>row.sent_at).length} / {traffic.length}</strong><small>Доставлено</small></div>
        {initial.confirm_read&&<div><strong>{traffic.filter(row=>row.confirmed_at).length}</strong><small>Ознакомились</small></div>}
        <div><strong>{traffic.filter(row=>row.responded_at).length}</strong><small>Ответили</small></div>
      </div>
      {initial.confirm_read&&<div className="broadcast-confirm">
        <p>Напоминание получат только те, кому доставлено сообщение и кто ещё не нажал «Ознакомился».</p>
        <button type="button" className="primary" disabled={waiting||!reminderOpen||remindCount===0}
          onClick={()=>void action('remind','')}>Напомнить непрочитавшим</button>
        <small>Доступно для напоминания · {reminderOpen?remindCount:0}</small>
      </div>}
      <div className="broadcast-buttons">
        <button type="button" className="secondary" onClick={reload}>Обновить</button>
        <button type="button" className="secondary" disabled={waiting} onClick={()=>void action('copy','Черновик скопирован.')}>Скопировать</button>
        <button type="button" className="secondary" disabled={waiting||!!initial.cancelled_at} onClick={()=>void action('retry','Повтор поставлен в очередь.')}>Повторить ошибки</button>
        <button type="button" className="secondary" disabled={waiting||!!initial.cancelled_at} onClick={()=>void action('close','Сбор ответов закрыт.')}>Закрыть ответы</button>
        <button type="button" className="secondary" disabled={waiting||!!initial.cancelled_at} onClick={()=>void action('cancel','Отправка оставшихся сообщений отменена.')}>Отменить очередь</button>
      </div>
      <label>Получатели <select value={filter} onChange={event=>setFilter(event.target.value)}>
        <option value="all">Все</option>{initial.confirm_read&&<option value="unread">Без отметки «Ознакомился»</option>}
        <option value="no-reply">Без ответа</option><option value="failed">Ошибки доставки</option>
      </select></label>
      {showing.length===0&&<Empty title="Нет получателей с таким статусом"/>}
      <div className="ops-rows">{showing.map(row=><article className="list-row" key={row.deputy_id}>
        <span className="row-label"><strong>{row.nickname}</strong>
          <small>{row.failure??(row.sent_at?'Отправлено · '+dt(row.sent_at,timezone):initial.cancelled_at?'Отменено':'В очереди')}</small>
          {row.confirmed_at&&<small>Ознакомился · {dt(row.confirmed_at,timezone)}</small>}
          {row.votes.length>0&&<small>{row.votes.map(index=>initial.options[index]).join(', ')}</small>}
        </span>
        {row.responded_at&&<button type="button" className="secondary" onClick={()=>setReplyTo(row.deputy_id)}>Открыть ответы</button>}
      </article>)}</div>
      {replyTo&&<>
        <h3>{initial.recipients.find(row=>row.deputy_id===replyTo)?.nickname}</h3>
        <div className="ops-rows">{initial.replies.filter(row=>row.deputy_id===replyTo).map(row=><article key={row.id} className="broadcast-preview">
          <small>{row.from_owner?'Владелец':'Заместитель'} · {dt(row.created_at,timezone)}</small><p>{row.body}</p>
          {row.has_photo&&<TeamPhoto path={`/owner/broadcasts/${initial.id}/replies/${row.id}/photo`} alt="Ответ заместителя"/>}
        </article>)}</div>
        <ActionForm label="Поставить личный ответ в очередь" submit={async form=>{
          await api('/owner/broadcasts/'+initial.id+'/reply','POST',{deputy:replyTo,text:String(form.get('text'))});reload();
        }}>
          <label>Личный ответ<textarea name="text" required maxLength={1200}/></label>
        </ActionForm>
      </>}
    </>}
  </Panel>;
}
