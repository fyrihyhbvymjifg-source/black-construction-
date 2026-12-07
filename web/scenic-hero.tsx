import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pause, Play } from 'lucide-react';
import './scenic-hero.css';

const motionPreference='construction.background-paused';

export function ScenicHero({workspace,children}:{workspace?:boolean;children:ReactNode}) {
  const section=useRef<HTMLElement>(null);
  const [paused,setPaused]=useState(()=>{
    try {return localStorage.getItem(motionPreference)==='1';}
    catch {return false;}
  });
  const [inView,setInView]=useState(true);
  const [visible,setVisible]=useState(()=>!document.hidden);

  useEffect(()=>{
    const updateVisibility=()=>setVisible(!document.hidden);
    document.addEventListener('visibilitychange',updateVisibility);
    const observer=typeof IntersectionObserver!=='undefined'
      ? new IntersectionObserver(([entry])=>setInView(entry.isIntersecting)) : undefined;
    if(section.current) observer?.observe(section.current);
    return ()=>{
      observer?.disconnect();
      document.removeEventListener('visibilitychange',updateVisibility);
    };
  },[]);

  function toggle() {
    const next=!paused;
    setPaused(next);
    try {localStorage.setItem(motionPreference,next?'1':'0');}
    catch { /* The preference remains active until navigation. */ }
  }

  return <section ref={section} className={workspace?'hero workspace-hero scenic-hero':'hero scenic-hero'}
    data-scene={paused||!visible||!inView?'paused':'playing'}>
    {children}
    <span className="scenic-light" aria-hidden="true"/>
    <span className="scenic-haze" aria-hidden="true"/>
    <button className="icon-btn scenic-toggle" type="button" onClick={toggle}
      aria-label={paused?'Запустить анимацию фона':'Приостановить анимацию фона'}
      title={paused?'Запустить анимацию фона':'Приостановить анимацию фона'}>
      {paused?<Play size={16}/>:<Pause size={16}/>}
    </button>
  </section>;
}
