import { useEffect, useState } from 'react';
import { ArrowUpRight, Clock3, HardHat, Trophy } from 'lucide-react';
import { api, botUrl, dt, rub, type ContestSettings, type Dashboard } from './api.js';
import { ActionForm, Empty, motion, Notice, Panel } from './ui.js';
import './contest.css';

type Contest = {id:string;starts_at:string;ends_at:string;active:boolean;settings:ContestSettings;finalized_at:string|null};
type Standing = {nickname:string;mine:boolean;place:number;points:number;medium:number;high:number;prize:number};
type Board = {contest:Contest|null;standings:Standing[];pending:number;recent:Contest[];brigades:{name:string;points:number}[];
  personal:{points:number;place:number|null;prize:number;next:{place:number;gap:number}|null}|null};

function Countdown({deadline}:{deadline:string}) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[]);
  const left=Math.max(0,Math.ceil((Date.parse(deadline)-now)/1000));
  const days=Math.floor(left/86400);
  const time=[Math.floor(left/3600)%24,Math.floor(left/60)%60,left%60].map(part=>String(part).padStart(2,'0')).join(':');
  return <strong className="contest-countdown" aria-label="До конца приёма">До конца {days?days+' дн. ':''}{time}</strong>;
}

export function ContestSettingsPanel({settings,refresh}:{settings:ContestSettings;refresh:(message?:string)=>Promise<void>}) {
  const [budget,setBudget]=useState(settings.budget);
  const [prizes,setPrizes]=useState(settings.prizes);
  const reserve=budget-prizes.reduce((sum,value)=>sum+value,0);
  return <Panel title="Настройки конкурса" subtitle="Эти условия применяются при следующем запуске через бота" action={<Trophy size={20} className="muted"/>}>
    <ActionForm label="Сохранить конкурс" submit={async form=>{
      if (reserve<0) throw new Error('Призы превышают призовой фонд.');
      await api('/owner/contest-settings','PUT',{
        title:String(form.get('title')),intro:String(form.get('intro')),days:Number(form.get('days')),budget,prizes,
      });
      await refresh('Настройки конкурса сохранены');
    }}>
      <label>Название конкурса<input name="title" defaultValue={settings.title} required maxLength={60}/></label>
      <div className="form-grid">
        <label>Продолжительность в днях<input name="days" type="number" min={1} max={90} required defaultValue={settings.days}/></label>
        <label>Призовой фонд, ₽<input type="number" min={0} max={999999999} required value={budget} onChange={event=>setBudget(Number(event.target.value))}/></label>
      </div>
      <div className="contest-prize-inputs">{prizes.map((prize,index)=><label key={index}>{index+1} место, ₽
        <input type="number" min={0} max={999999999} required value={prize} onChange={event=>{
          const value=Number(event.target.value);
          setPrizes(current=>{const next:[number,number,number]=[...current];next[index]=value;return next;});
        }}/>
      </label>)}</div>
      <p className="muted">{reserve>=0 ? 'Нераспределённый остаток: '+rub(reserve) : 'Превышение бюджета: '+rub(-reserve)}</p>
      <label>Вступление к объявлению<textarea name="intro" defaultValue={settings.intro} maxLength={800} rows={3}
        placeholder="Например: Покажите свои лучшие стройки и поборитесь за призы!"/></label>
    </ActionForm>
    <a className="secondary contest-bot-link" href={botUrl+'?start=contest'} target="_blank" rel="noreferrer">Перейти к запуску в боте <ArrowUpRight size={16}/></a>
  </Panel>;
}

export function ContestPage({data}:{data:Dashboard}) {
  const [selected,setSelected]=useState('');
  const [value,setValue]=useState<Board>();
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const timezone = data.company.timezone;
  const owner = data.actor.role==='owner';

  useEffect(()=>{
    setValue(undefined);
    setError('');
    let request:AbortController|undefined;
    const load = async () => {
      request?.abort();
      const current = new AbortController();
      request = current;
      try {
        const result = await api<Board>(selected?'/contest?id='+encodeURIComponent(selected):'/contest','GET',undefined,current.signal);
        if (!current.signal.aborted) {setValue(result);setError('');}
      } catch (failure) {
        if (!current.signal.aborted) setError(failure instanceof Error ? failure.message : 'Не удалось загрузить конкурс.');
      }
    };
    const update = () => {if (!document.hidden) void load();};
    void load();
    const timer=setInterval(update,20_000);
    document.addEventListener('visibilitychange',update);
    return ()=>{request?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',update);};
  },[selected,revision]);

  const contest = value?.contest;
  const personal = value?.personal;
  return <>
    <section className="card contest-hero">
      <Trophy className="contest-emblem" size={114} strokeWidth={1} aria-hidden="true"/>
      <div className="contest-intro">
        <span className="contest-status"><Clock3 size={15}/>{contest ? (contest.active?'Приём открыт':contest.finalized_at?'Итоги опубликованы':'Приём завершён') : 'Командный зачёт'}</span>
        <h2>{contest?.settings.title ?? 'Средняя стройка · 1 балл. Высокая · 2.'}</h2>
        {contest && <p>{dt(contest.starts_at,timezone)} — {dt(contest.ends_at,timezone)}</p>}
        {contest?.active&&<Countdown deadline={contest.ends_at}/>}
        <p>Подайте обычный отчёт в срок конкурса. На обоих своих скриншотах должно быть видно /time, чтобы владелец засчитал баллы.</p>
        {owner && <a className="primary" href={botUrl+'?start=contest'} target="_blank" rel="noreferrer">Управлять в боте <ArrowUpRight size={16}/></a>}
      </div>
      {contest && <div className="contest-rules" aria-label="Баллы за стройки">
        <span><HardHat size={17}/> Средняя <strong>+1</strong></span>
        <span><HardHat size={17}/> Высокая <strong>+2</strong></span>
      </div>}
    </section>
    {owner && contest && !contest.active && !contest.finalized_at && value?.pending===0 && <Panel title="Опубликовать итоговый зачёт">
      <ActionForm label="Опубликовать в группе" submit={async()=>{
        await api('/owner/contest/'+contest.id+'/publish','POST');setRevision(current=>current+1);
      }}><label className="checkbox"><input type="checkbox" required/> Зафиксировать итоговую таблицу и призы</label></ActionForm>
    </Panel>}
    {!!contest?.settings.budget && <Panel title="Призовой фонд" subtitle={rub(contest.settings.budget)}>
      <div className="contest-prizes">{contest.settings.prizes.map((amount,index)=>amount>0 && <div key={index}>
        <span>{index+1} место</span><strong>{rub(amount)}</strong>
      </div>)}</div>
      {contest.settings.prizes.some(Boolean) && <p className="muted">При равных баллах призы за занятые места делятся поровну. Округление до целых рублей.</p>}
    </Panel>}
    {contest && !owner && personal && <Panel title="Мой результат" className="contest-forecast"
      subtitle={contest.finalized_at?'Итоги опубликованы':contest.active?'По одобренным отчётам':'Приём завершён, результаты ещё могут измениться'}>
      <dl className="forecast-stats">
        <div><dt>Место</dt><dd>{personal.place??'Вне зачёта'}</dd></div>
        <div><dt>Мои баллы</dt><dd>{personal.points}</dd></div>
        {contest.settings.prizes.some(Boolean)&&<div><dt>{contest.finalized_at?'Итоговый приз':'Прогноз приза'}</dt><dd>{rub(personal.prize)}</dd></div>}
      </dl>
      {personal.next&&<p className="forecast-target"><Trophy size={18}/><span>До равенства с {personal.next.place}-м местом <strong>+{personal.next.gap} б.</strong></span></p>}
      {contest.active&&personal.place===1&&<p className="forecast-target"><Trophy size={18}/> Вы на первом месте</p>}
    </Panel>}
    <Panel title="Таблица участников" subtitle={value?.pending ? `На проверке и доработке: ${value.pending}` : undefined}
      action={value && value.recent.length>1 ? <label className="contest-history">Период конкурса
        <select value={selected} onChange={event=>setSelected(event.target.value)}>
          <option value="">Последний конкурс</option>
          {value.recent.slice(1).map(item=><option key={item.id} value={item.id}>{dt(item.starts_at,timezone)} — {dt(item.ends_at,timezone)}</option>)}
        </select>
      </label> : undefined}>
      {error && <Notice>{error}</Notice>}
      {!value && !error && <p role="status" className="muted">Загрузка таблицы…</p>}
      {value && !contest && <Empty icon={Trophy} title="Конкурс ещё не запускали" note={owner?'В боте выберите срок: 3, 7 или 14 дней.':undefined}/>}
      {contest && value?.standings.length===0 && <Empty icon={Trophy} title="В зачёте пока нет одобренных строек"/>}
      {value && value.standings.length>0 && <ol className="contest-ranking" aria-label="Баллы участников">
        {value.standings.map((row,index)=><motion.li key={row.nickname} className={row.mine?'contest-mine':undefined}
          initial={{opacity:0,y:6}} animate={{opacity:1,y:0}} transition={{duration:.26,delay:Math.min(index,5)*.045}}>
          <span className="contest-place">{row.place===1?<Trophy size={18} aria-label="Первое место"/>:row.place}</span>
          <span className="row-label"><strong>{row.nickname}{row.mine?' · вы':''}</strong><small>Средние: {row.medium} · Высокие: {row.high}</small>
            {row.prize>0 && <small>{contest?.finalized_at?'Итоговый приз: ':'Приз по текущему месту: '}{rub(row.prize)}</small>}
          </span>
          <strong className="contest-score">{row.points} <span>б.</span></strong>
        </motion.li>)}
      </ol>}
    </Panel>
    {!!value?.brigades.length&&<Panel title="Зачёт бригад" subtitle="Состав бригад фиксируется при запуске конкурса">
      <ol className="contest-ranking">{value.brigades.map((row,index)=><li key={row.name}>
        <span className="contest-place">{index+1}</span><span className="row-label"><strong>{row.name}</strong></span>
        <strong className="contest-score">{row.points} <span>б.</span></strong>
      </li>)}</ol>
    </Panel>}
  </>;
}
