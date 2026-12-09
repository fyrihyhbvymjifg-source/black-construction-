import { useState } from 'react';
import { Camera, Check, Clock3, Maximize2 } from 'lucide-react';
import { Modal } from './ui.js';
import './evidence-examples.css';

const examples=[
  {id:'start',title:'1. Взятие стройки в офисе',image:'/evidence-office.webp',
    alt:'Учебная иллюстрация · персонаж в офисе строительной компании',
    message:'Вы успешно арендовали объект для строительства.',time:'16:36:56',
    instruction:'После взятия объекта введите /time. На одном кадре должны быть видны подтверждение аренды, время и дата.'},
  {id:'end',title:'2. Завершение стройки',image:'/evidence-complete.webp',
    alt:'Учебная иллюстрация · персонаж у кирпичного объекта после завершения стройки',
    message:'Строительство завершено. Строительная компания выполнила заказ.',time:'16:59:01',
    instruction:'После завершения снова введите /time. Сохраните на кадре сообщение о завершении, время и дату.'},
] as const;

type Example=typeof examples[number];

function ExampleFrame({example}:{example:Example}) {
  return <div className="evidence-frame">
    <img src={example.image} alt={example.alt} loading="lazy" decoding="async"/>
  </div>;
}

function ExampleDetails({example}:{example:Example}) {
  return <div className="evidence-frame-details">
    <span className="evidence-frame-message"><Check size={14} aria-hidden="true"/>{example.message}</span>
    <span className="evidence-frame-time"><Clock3 size={15} aria-hidden="true"/><span>
      <time dateTime={'2026-12-08T'+example.time}>{example.time}</time><small>08.12.2026</small>
    </span></span>
  </div>;
}

export function EvidenceExamples() {
  const [zoom,setZoom]=useState<Example>();
  return <div className="evidence-examples">
    {examples.map(example=><figure key={example.id} className="evidence-example">
      <figcaption>{example.title}</figcaption>
      <button type="button" className="evidence-example-open" aria-label={'Увеличить пример · '+example.title} onClick={()=>setZoom(example)}>
        <ExampleFrame example={example}/><span className="evidence-example-zoom" aria-hidden="true"><Maximize2 size={17}/></span>
      </button>
      <ExampleDetails example={example}/>
      <p>{example.instruction}</p>
    </figure>)}
    <p className="evidence-examples-note"><Camera size={16} aria-hidden="true"/>Это учебные примеры. Для отчёта прикрепите свои два скриншота целиком.</p>
    {zoom&&<Modal fullscreen title={zoom.title} close={()=>setZoom(undefined)}>
      <ExampleFrame example={zoom}/><ExampleDetails example={zoom}/><p className="evidence-example-instruction">{zoom.instruction}</p>
    </Modal>}
  </div>;
}
