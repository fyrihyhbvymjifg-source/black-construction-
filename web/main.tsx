import { ProfilePage } from './workbench.js';
import '@fontsource-variable/manrope';
import '@fontsource-variable/roboto-condensed';
import './style.css';
import './upgrade.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import { ArrowRight, BarChart3, Bell, Building2, CalendarDays, ChevronRight, ClipboardList, Clock3, Gauge, LockKeyhole, Menu,
  Send, Settings2, Users, Wallet, X } from 'lucide-react';
import { ApiError, api, botUrl, initData, labels, telegram, type Dashboard, type Report, type Status } from './api.js';
import { AnimatePresence, Empty, Logo, motion, Notice, Pagination, Panel, ReportList } from './ui.js';
import { AnalyticsPage, History, Overview, Payments, ReportDialog, SettingsPage, Team } from './pages.js';
import { LaunchScreen, TakeDialog } from './construction.js';

const links = [
  { id:'overview', label:'Обзор', icon:Gauge, main:true },
  { id:'reports', label:'Отчёты', icon:ClipboardList, main:true },
  { id:'team', label:'Заместители', icon:Users, main:true, owner:true },
  { id:'payments', label:'Выплаты', icon:Wallet, main:true },
  { id:'profile', label:'Мой профиль', icon:Users, deputy:true },
  { id:'analytics', label:'Аналитика', icon:BarChart3 },
  { id:'history', label:'История действий', icon:Clock3, owner:true },
  { id:'settings', label:'Настройки', icon:Settings2, owner:true },
] as const;
type Page = typeof links[number]['id'];
const initialView = new URLSearchParams(location.search).get('view');

function App() {
  const [page,setPage] = useState<Page>(()=>initialView==='review'?'reports':links.find(link=>link.id===initialView)?.id ?? 'overview');
  const [data,setData] = useState<Dashboard>();
  const [issue,setIssue] = useState('');
  const [showLaunch,setShowLaunch] = useState(Boolean(initData));
  const [period,setPeriod] = useState(7);
  const [reportPage,setReportPage] = useState(0);
  const [filter,setFilter] = useState<Status|'all'>(initialView==='review'?'submitted':'all');
  const [search,setSearch] = useState('');
  const [searchQuery,setSearchQuery] = useState('');
  const [kind,setKind] = useState('all');
  useEffect(()=>{const timer=setTimeout(()=>{setSearchQuery(search);setReportPage(0);},250);return()=>clearTimeout(timer);},[search]);
  const [drawer,setDrawer] = useState(false);
  const [report,setReport] = useState<Report>();
  const [editingReport,setEditingReport]=useState<Report>();
  const [taking,setTaking] = useState(false);
  const openConstruction = useRef(new URLSearchParams(location.search).get('flow') === 'construction');
  const [toast,setToast] = useState('');
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const query = '/dashboard?days='+period+'&page='+reportPage+'&filter='+filter+'&search='+encodeURIComponent(searchQuery)+'&kind='+kind;
  const sequence = useRef(0);

  const notify = useCallback((message:string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(()=>setToast(''),3600);
  },[]);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); },[]);
  const refresh = useCallback(async (message?:string) => {
    if (!initData) return;
    const run = ++sequence.current;
    try {
      const current = await api<Dashboard>(query);
      if (run !== sequence.current) return;
      setData(current);setIssue('');
      if (message) notify(message);
    } catch (error) {
      if (run !== sequence.current) return;
      if (error instanceof ApiError && [401,403].includes(error.status)) {
        setData(undefined);setReport(undefined);setEditingReport(undefined);setTaking(false);
      }
      setIssue(error instanceof Error ? error.message : 'Не удалось соединиться с сервером.');
    }
  },[query,notify]);
  useEffect(() => {
    telegram?.ready(); telegram?.expand();
    telegram?.setHeaderColor?.('#0d1119');telegram?.setBackgroundColor?.('#0d1119');
    if (!initData) return;
    const timer = setTimeout(()=>setShowLaunch(false),450);
    return () => clearTimeout(timer);
  },[]);
  useEffect(() => {
    void refresh();
    const update = () => { if (document.visibilityState==='visible') void refresh(); };
    const timer = setInterval(update,30_000);
    document.addEventListener('visibilitychange',update);
    return () => { sequence.current++;clearInterval(timer);document.removeEventListener('visibilitychange',update); };
  },[refresh]);

  useEffect(() => {
    if (!data || !openConstruction.current) return;
    openConstruction.current = false;
    if (data.actor.role !== 'deputy') return;
    if (data.active) setReport(data.active);
    else setTaking(true);
  },[data]);

  const owner = data?.actor.role !== 'deputy';
  const navigation = links.filter(link=> owner ? !('deputy' in link) : !('owner' in link));
  const tab = navigation.find(item=>item.id===page) ?? links[0];
  const title = data?.company.name ?? 'BLACK CONSTRUCTION';
  const review = data?.reviewCount ?? 0;
  const timezone = data?.company.timezone ?? 'Europe/Moscow';
  function go(next:Page, initial:Status|'all'='all') {
    setSearch('');setSearchQuery('');setKind('all');setReportPage(0);setFilter(initial);setPage(next);setDrawer(false);
    window.scrollTo({top:0});
  }
  const Submenu = ({ main }: { main:boolean }) => <>{navigation.filter(item=> ('main' in item && item.main)===main).map(item=><button
    className={'nav-link '+(tab.id===item.id?'selected':'')} key={item.id} onClick={()=>go(item.id)} aria-current={tab.id===item.id?'page':undefined}>
    <item.icon size={19}/><span>{item.label}</span>{item.id==='reports' && review>0 && <b className="nav-count">{review}</b>}
  </button>)}</>;
  if (initData && !issue && (showLaunch || !data)) return <LaunchScreen/>;

  return <div className="shell">
    {drawer && <button className="scrim" onClick={()=>setDrawer(false)} aria-label="Закрыть меню"/>}
    <aside className={'sidebar '+(drawer?'open':'')}>
      <div className="sidebar-brand"><Logo/><button className="icon-btn close-drawer" onClick={()=>setDrawer(false)} aria-label="Закрыть меню"><X size={21}/></button></div>
      <nav aria-label="Главное меню"><div className="nav-group"><p>УПРАВЛЕНИЕ</p><Submenu main/></div>
      {<div className="nav-group"><p>КАБИНЕТ</p><Submenu main={false}/></div>}</nav>
      <div className="sidebar-bottom">
        <a className="side-telegram" href={botUrl} target="_blank" rel="noreferrer"><Send size={17}/><span>Telegram-бот</span><ArrowRight size={14}/></a>
        <div className="identity"><span className="avatar">{data?.actor.name?.slice(0,2).toUpperCase() || <LockKeyhole size={17}/>}</span>
          <div><strong>{data?.actor.name || 'Вход через Telegram'}</strong><small>{data ? owner?'Владелец':'Заместитель' : 'Кабинет компании'}</small></div></div>
      </div>
    </aside>
    <div className="main-shell">
      <header className="top"><div className="breadcrumbs"><button className="icon-btn mobile-brand" onClick={()=>setDrawer(true)} aria-label="Открыть меню"><Menu size={23}/></button>
        <span className="breadcrumb-root">Рабочее пространство</span><ChevronRight size={14} className="breadcrumb-root"/><strong>{tab.label}</strong></div>
        <div className="top-tools"><span className="calendar"><CalendarDays size={16}/>{new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric',timeZone:timezone}).format(new Date())}</span>
          <button className="icon-btn bell" aria-label="Отчёты на проверке" onClick={()=>go('reports','submitted')}><Bell size={19}/>{review>0&&<i/>}</button></div>
      </header>
      <main className="content">
        {tab.id==='overview' ? <section className="hero"><div className="hero-inner">
          <div className="hero-account">{data ? (owner ? 'КАБИНЕТ ВЛАДЕЛЬЦА' : 'КАБИНЕТ ЗАМЕСТИТЕЛЯ') : 'СИСТЕМА УПРАВЛЕНИЯ'}</div><div className="hero-kicker"><span/> BLACK RUSSIA <b> / </b> СТРОИТЕЛЬНАЯ КОМПАНИЯ</div>
          <h1>{title}</h1>
          <p>{data ? 'Строительная компания Kristvave' : 'Управление строительной компанией в Telegram'}</p>
          {data ? <button className="primary hero-action" onClick={()=>owner?go('reports','submitted'):data.active?setReport(data.active):setTaking(true)}>
            {owner?<ClipboardList size={17}/>:<Building2 size={17}/>} {owner?'Проверить отчёты':data.active?'Продолжить отчёт':'Подать отчёт'} <ArrowRight size={16}/>
          </button> : <a className="primary hero-action" href={botUrl} target="_blank" rel="noreferrer"><Send size={17}/> Открыть в Telegram <ArrowRight size={16}/></a>}
        </div><div className="hero-emblem" aria-hidden="true"><div className="launch-mark"><i/><i/><i/><i/></div><span>KRISTVAVE</span></div></section> : <div className="page-title"><tab.icon size={27}/><h1>{tab.label}</h1></div>}
        {issue && <Notice>{issue}</Notice>}
        <motion.div key={tab.id} className="page-body" initial={{opacity:0,y:6}} animate={{opacity:1,y:0}} transition={{duration:.24,ease:[.22,1,.36,1]}}>
          {tab.id==='overview' && <>{data && <div className="quick-actions"><button onClick={()=>owner?go('reports','submitted'):setTaking(true)}><ClipboardList size={20}/><span>{owner?'На проверке':'Подать отчёт'}<small>{owner?review+' отчётов':'Два скриншота и форма'}</small></span><ChevronRight size={16}/></button><button onClick={()=>go('analytics')}><BarChart3 size={20}/><span>Аналитика<small>Доходы и результаты</small></span><ChevronRight size={16}/></button></div>}<div className="section-lead"><div><h2>{owner?'Финансовый обзор':'Мои показатели'}</h2><p>{owner?'Ключевые показатели компании':'Учёт строек и премий'}</p></div><span className="period-label"><CalendarDays size={15}/> За всё время</span></div>
            <Overview data={data} days={period} setDays={setPeriod} select={setReport} openReports={()=>go('reports')} openApproved={()=>go('reports','approved')} openPayments={()=>go('payments')} take={()=>setTaking(true)}/></>}
          {tab.id!=='overview' && !data && <Panel title="Кабинет компании"><Empty icon={LockKeyhole} title="Требуется вход через Telegram" note="Откройте Mini App кнопкой в боте."/>
            <a className="primary inline-action" href={botUrl} target="_blank" rel="noreferrer"><Send size={17}/> Открыть в Telegram</a></Panel>}
          {data && tab.id==='reports' && <Panel title="Журнал отчётов" subtitle={owner?'Проверка и история строительных работ':'Отчёты и текущие стройки'} action={!owner && !data.active ? <button className="primary" onClick={()=>setTaking(true)}>Подать отчёт</button> : undefined}>
            <div className="report-tools"><label className="search-field">Поиск по нику или ID<input type="search" value={search} maxLength={64} placeholder="Найти отчёт…" onChange={event=>setSearch(event.target.value)}/></label><div className="segments kind-filter" aria-label="Тип стройки">{[['all','Все стройки'],['high','Высокие'],['medium','Средние']].map(([value,label])=><button key={value} aria-pressed={kind===value} className={kind===value?'current':''} onClick={()=>{setKind(value);setReportPage(0);}}>{label}</button>)}</div></div><div className="filter"><label>Статус отчёта <select value={filter} onChange={event=>{setFilter(event.target.value as Status|'all');setReportPage(0);}}><option value="all">Все статусы</option>
              {Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label></div>
            <ReportList reports={data.reports} timezone={timezone} select={setReport}/>
            <Pagination page={reportPage} more={data.more} onChange={setReportPage}/>
          </Panel>}
          {data && tab.id==='analytics' && <AnalyticsPage data={data} days={period} setDays={setPeriod} select={setReport}/>}
          {data && tab.id==='profile' && <ProfilePage data={data} refresh={refresh}/>}
          {data && tab.id==='payments' && <Payments data={data} select={setReport} refresh={refresh} page={reportPage} setPage={setReportPage}/>}
          {data && owner && tab.id==='team' && <Team timezone={timezone} notify={notify}/>}
          {data && owner && tab.id==='history' && <History timezone={timezone}/>}
          {data && owner && tab.id==='settings' && <SettingsPage refresh={refresh}/>}
        </motion.div>
      </main>
    </div>
    <nav className="bottom-nav" aria-label="Быстрая навигация">{navigation.filter(item=> 'main' in item && item.main).map(item=><button className={tab.id===item.id?'selected':''} key={item.id} onClick={()=>go(item.id)} aria-current={tab.id===item.id?'page':undefined}>
      <item.icon size={20}/><span>{item.id==='team'?'Команда':item.label}</span></button>)}
      <button onClick={()=>setDrawer(!drawer)} aria-expanded={drawer}><Menu size={20}/><span>Меню</span></button>
    </nav>
    {report && data && (data.actor.role==='deputy' && ['active','revision'].includes(report.status)
      ? <TakeDialog key={report.id} report={report} data={data} close={()=>setReport(undefined)} refresh={refresh}/>
      : <ReportDialog key={report.id} report={report} data={data} close={()=>setReport(undefined)} refresh={refresh} edit={()=>{setEditingReport(report);setReport(undefined);}} next={async()=>{const fresh=await api<Dashboard>('/dashboard?filter=submitted');setReport(fresh.reports[0]);if(!fresh.reports.length)notify('Все отчёты проверены');}}/>)}
    {editingReport && data && <TakeDialog key={editingReport.id} report={editingReport} data={data} close={()=>setEditingReport(undefined)} refresh={refresh}/>}
    {taking && data && <TakeDialog data={data} close={()=>setTaking(false)} refresh={refresh}/>}
    <AnimatePresence>{toast && <motion.div className="toast" role="status" initial={{opacity:0,y:8}} animate={{opacity:1,y:0}} exit={{opacity:0}}>{toast}</motion.div>}</AnimatePresence>
  </div>;
}

createRoot(document.getElementById('root')!).render(<MotionConfig reducedMotion="user"><App/></MotionConfig>);
