import { useEffect, useState } from 'react';
import { api, dt, rub, type Dashboard, type TrainingAssignment } from './api.js';
import { ActionForm, Modal, Notice } from './ui.js';

export function TrainingAssignmentControl({deputy,initial,timezone,onAssigned}:{
  deputy:string;initial:TrainingAssignment|null;timezone:string;onAssigned?:()=>void;
}) {
  const [training,setTraining]=useState(initial);
  useEffect(()=>setTraining(initial),[initial]);
  return <section className="training-assignment" aria-label="Назначение обучения">
    <h3>Обучение отчётам</h3>
    <p role="status">{training?.completed_at?'Пройдено · '+dt(training.completed_at,timezone):training
      ? training.step===0?'Назначено · ожидает прохождения':`В процессе · ${training.step} из 4 шагов`
      :'Обучение не назначено'}</p>
    {(!training||training.completed_at)&&<ActionForm label={training?'Назначить повторно':'Назначить обучение'} submit={async()=>{
      const saved=await api<TrainingAssignment>('/owner/team/'+deputy+'/training','PUT',{previous:training?.id??null});
      setTraining(saved);onAssigned?.();
    }}><p className="muted">В кабинете заместителя появится кнопка «Пройти обучение».</p></ActionForm>}
  </section>;
}

function Frame({end=false,missingTime=false}:{end?:boolean;missingTime?:boolean}) {
  const label=end?'Завершение стройки':'Взятие стройки в офисе';
  return <figure><div className="lesson-frame"><img src={end?'/construction-night-mobile.webp':'/construction.webp'} alt={'Учебная иллюстрация · '+label}/>
    {!missingTime&&<span className="lesson-time">/time · {end?'18:28':'18:10'}</span>}</div><figcaption>{label}</figcaption></figure>;
}

const headings=['Подготовь отчёт','Добавь скриншоты','Исправь второй кадр','Проверь отчёт'] as const;
export default function TrainingLesson({assignment,rates,close,onComplete,onReport}:{
  assignment?:TrainingAssignment;rates:Dashboard['rates'];close:()=>void;onComplete?:(training:TrainingAssignment)=>void;onReport?:()=>void;
}) {
  const [step,setStep]=useState(assignment?.step??0);
  const [replaced,setReplaced]=useState(false);
  const [example,setExample]=useState(false);
  const assignmentId=assignment?.id;
  useEffect(()=>{
    if(assignmentId) void api('/training/'+assignmentId+'/view','POST',{}).catch(()=>undefined);
  },[assignmentId]);
  return <Modal title="Обучение отчётам" close={close}>
    <p className="muted">Учебный режим · отправки в группу и начислений нет.</p>
    {step<4?<>
      <p className="period-label">Шаг {step+1} из 4</p>
      <h3>{headings[step]}</h3>
        {step===0&&<><p>Для примера берём среднюю стройку. Учебный счёт — <strong>DEMO-001</strong>, КД до <strong>18:30</strong>.</p>
          <p>В рабочем отчёте проверь игровой ник, сохранённый счёт, тип стройки и время КД.</p></>}
        {step===1&&<><div className="lesson-photos"><Frame/><Frame end missingTime/></div>
          <p>Первый кадр делай в офисе при взятии стройки, второй — по завершении. На обоих должно быть видно <code>/time</code>.</p></>}
        {step===2&&<><Notice>Доработка. На втором кадре не видно /time. Замени скриншот завершения.</Notice>
          <div className="lesson-photos"><Frame/><Frame end missingTime={!replaced}/></div>
          {replaced?<p role="status">Второй кадр заменён. В отчёте по-прежнему два фото.</p>:
            <button type="button" className="secondary" onClick={()=>setReplaced(true)}>Заменить второй кадр</button>}
          <p>Если /time не видно на реальном скриншоте, напиши лидеру в ЛС. Если одного из двух кадров нет, премия не выдаётся.</p></>}
        {step===3&&<><dl className="details"><div><dt>Премия за среднюю стройку</dt><dd>{rub(rates.medium.premium)}</dd></div>
          <div><dt>На проверке в примере</dt><dd>{rub(rates.medium.premium)}</dd></div>
          <div><dt>К выплате за прошлую стройку</dt><dd>{rub(rates.high.premium)}</dd></div>
          <div><dt>Общая невыплаченная сумма</dt><dd>{rub(rates.medium.premium+rates.high.premium)}</dd></div></dl>
          <button type="button" className="secondary" aria-expanded={example} onClick={()=>setExample(!example)}>Пример отчёта в теме</button>
          {example&&<div className="broadcast-preview"><ol><li>NickName: Demo_Builder</li><li>Банковский счёт: DEMO-001</li>
            <li>Премия за стройку: {rub(rates.medium.premium)}</li><li>Общая сумма: {rub(rates.medium.premium+rates.high.premium)}</li>
            <li>КД: 18:30</li></ol><div className="lesson-photos"><Frame/><Frame end/></div></div>}
          <p>После отправки номер вида <strong>#DEMO1234</strong> будет в подтверждении и в разделе «Мои отчёты».</p></>}
      <ActionForm key={step} disabled={step===2&&!replaced}
        label={['К скриншотам','Проверить кадры','Проверить подпись','Завершить обучение'][step]} submit={async()=>{
          if(!assignment) {setStep(step+1);return;}
          const saved=await api<TrainingAssignment>('/training/'+assignment.id+'/advance','POST',{step});
          setStep(saved.step);
          if(saved.completed_at) onComplete?.(saved);
        }}>{null}</ActionForm>
    </>:<><h3>Обучение пройдено</h3><p>Теперь ты знаешь, как подать отчёт и заменить кадр.</p>
      <div className="broadcast-buttons">
        {onReport&&<button type="button" className="primary" onClick={onReport}>Подать настоящий отчёт</button>}
        <button type="button" className="secondary" onClick={close}>В меню</button>
      </div>
    </>}
  </Modal>;
}
