import { ArrowRight, Building2, Crown, GraduationCap, Layers3, UserRound } from 'lucide-react';
import { kindLabels, rub, type Dashboard, type Kind, type TrainingAssignment } from './api.js';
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

export function DeputySites({data,openReport,choose,training,openTraining}:{
  data:Dashboard;openReport:()=>void;choose:(kind:Kind)=>void;training?:TrainingAssignment|null;openTraining:()=>void;
}) {
  return <section className="deputy-sites" aria-label="Подача отчёта о стройке">
    <div className="deputy-site-grid">{(['high','medium'] as const).map((kind,index)=>{
      const Icon=index===0?Building2:Layers3;
      return <button type="button" className={'site-card site-'+kind} key={kind} onClick={()=>choose(kind)}>
        <img src={siteIllustrations[kind]} alt="" decoding="async"/>
        <span className="site-caption"><Icon size={20} aria-hidden="true"/><span><strong>{kindLabels[kind]} стройка</strong>
          <small>Премия {rub(data.rates[kind].premium)}</small></span><ArrowRight size={16} aria-hidden="true"/></span>
      </button>;
    })}</div>
    <div className="deputy-primary-actions">
      <button className="primary" type="button" onClick={openReport}><Building2 size={17}/>{data.active?'Продолжить отчёт':'Подать отчёт'}<ArrowRight size={16}/></button>
      {training&&<button className="secondary" type="button" onClick={openTraining}>
        <GraduationCap size={17}/>{training.step>0?'Продолжить обучение':'Пройти обучение'}</button>}
    </div>
  </section>;
}
