import { ArrowRight, Building2, CalendarDays, ClipboardList, Clock3, Crown, GraduationCap, Layers3, UserRound } from 'lucide-react';
import { kindLabels, rub, type Dashboard, type Kind, type TrainingAssignment } from './api.js';
import { ScenicHero } from './scenic-hero.js';
import { reportCount, reviewQueues } from './queues.js';
import { siteIllustrations } from './site-illustrations.js';

export function CabinetProfile({data,open}:{data:Dashboard;open:()=>void}) {
  const owner=data.actor.role==='owner';
  const RoleIcon=owner?Crown:UserRound;
  return <button type="button" className={'cabinet-profile '+(owner?'profile-owner':'profile-deputy')} onClick={open}>
    <span className="profile-avatar" aria-hidden="true">{data.actor.name.slice(0,1).toUpperCase()||'K'}</span>
    <span className="profile-copy"><strong>{data.actor.name||'Kristvave'}</strong>
      <small><RoleIcon size={13} aria-hidden="true"/>{owner?'Владелец':data.actor.reviewer?'Заместитель · проверяющий':'Заместитель'}</small></span>
    <ArrowRight size={17} aria-hidden="true"/>
  </button>;
}

export function OwnerShift({data,review,later,today}:{
  data:Dashboard; review:()=>void; later:()=>void; today:()=>void;
}) {
  const counts=reviewQueues(data);
  return <ScenicHero workspace>
    <div className="hero-inner shift">
      <span className="shift-label"><span/>Очередь проверки</span>
      <h2>{counts.ready?reportCount(counts.ready):counts.later?'Нет срочных отчётов':'Очередь пуста'}</h2>
      <div className="hero-entry-actions">
        <button className="primary hero-action" onClick={review}>
          <ClipboardList size={17}/> Проверить отчёты <ArrowRight size={16}/>
        </button>
        <button className="secondary hero-action" onClick={today}><CalendarDays size={17}/> Сегодня</button>
      </div>
      {counts.later>0&&<button type="button" className="shift-later" onClick={later}>
        <Clock3 size={15}/> Отложено · {counts.later} <ArrowRight size={14}/>
      </button>}
    </div>
  </ScenicHero>;
}

export function DeputySites({data,openReport,choose,training,openTraining}:{
  data:Dashboard;openReport:()=>void;choose:(kind:Kind)=>void;training?:TrainingAssignment|null;openTraining:()=>void;
}) {
  return <section className="deputy-sites" aria-label="Подача отчёта о стройке">
    {data.active?<div className="active-site">
      <img src={siteIllustrations[data.active.kind]} alt=""/>
      <span><small>В работе</small><strong>{kindLabels[data.active.kind]} стройка</strong>
        <span>Премия {rub(data.active.quoted_rates?.premium??data.rates[data.active.kind].premium)}</span></span>
    </div>:<div className="deputy-site-grid">{(['high','medium'] as const).map((kind,index)=>{
      const Icon=index===0?Building2:Layers3;
      return <button type="button" className={'site-card site-'+kind} key={kind} onClick={()=>choose(kind)}>
        <img src={siteIllustrations[kind]} alt="" decoding="async"/>
        <span className="site-caption"><Icon size={20} aria-hidden="true"/><span><strong>{kindLabels[kind]} стройка</strong>
          <small>Премия {rub(data.rates[kind].premium)}</small></span><ArrowRight size={16} aria-hidden="true"/></span>
      </button>;
    })}</div>}
    <div className="deputy-primary-actions">
      <button className="primary" type="button" onClick={openReport}><Building2 size={17}/>{data.active?'Продолжить отчёт':'Подать отчёт'}<ArrowRight size={16}/></button>
      {training&&<button className="secondary" type="button" onClick={openTraining}>
        <GraduationCap size={17}/>{training.step>0?'Продолжить обучение':'Пройти обучение'}</button>}
    </div>
  </section>;
}
