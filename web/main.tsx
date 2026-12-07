import { ProfilePage, TransferLookup } from './workbench.js';
import '@fontsource-variable/manrope';
import '@fontsource-variable/roboto-condensed';
import './style.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import { ArrowRight, ArrowUpRight, BarChart3, Bell, Bug, Building2, CalendarDays, ChevronRight, ClipboardList, Clock3, Gauge, LockKeyhole, Menu,
  Search, Send, Settings2, Trophy, Users, Wallet, X } from 'lucide-react';
import { ApiError, api, botUrl, haptic, initData, labels, telegram, type Dashboard, type Report, type Status } from './api.js';
import { AnimatePresence, Empty, Logo, Modal, motion, Notice, Pagination, Panel, ReportList } from './ui.js';
import { AnalyticsPage, History, Overview, Payments, ReportDialog, SettingsPage, Team } from './pages.js';
import { LaunchScreen, TakeDialog } from './construction.js';
import { ContestPage } from './contest.js';
import { GlobalSearch, OperationsPage, ReviewQueue, TodayPage } from './operations.js';
import { DemoCabinet } from './demo.js';
import { SupportForm, SupportInbox } from './support.js';
import './upgrade.css';

const links = [
  { id:'overview', label:'Обзор', icon:Gauge, main:true },
  { id:'reports', label:'Отчёты', icon:ClipboardList, main:true },
  { id:'team', label:'Заместители', icon:Users, main:true, owner:true },
  { id:'payments', label:'Выплаты', icon:Wallet, main:true },
  { id:'profile', label:'Мой профиль', icon:Users, deputy:true },
  { id:'today', label:'Сегодня', icon:CalendarDays },
  { id:'analytics', label:'Аналитика', icon:BarChart3 },
  { id:'contest', label:'Конкурс команды', icon:Trophy },
  { id:'history', label:'История действий', icon:Clock3, owner:true },
  { id:'operations', label:'Управление', icon:Settings2, owner:true },
  { id:'support', label:'Обращения', icon:Bug, owner:true },
  { id:'reviewer', label:'Проверка команды', icon:ClipboardList, reviewer:true },
  { id:'settings', label:'Настройки', icon:Settings2, owner:true },
] as const;
type Page = typeof links[number]['id'];
const initialParams = new URLSearchParams(location.search);
const initialView = initialParams.get('view');
const publicSections = [
  {id:'reports', title:'Отчёты о стройках', note:'Отправляйте скриншоты и следите за статусом проверки.', icon:ClipboardList},
  {id:'payments', title:'Расчёты с командой', note:'Смотрите начисления, остаток к выплате и историю переводов.', icon:Wallet},
  {id:'analytics', title:'Аналитика компании', note:'Следите за прибылью, расходами на аренду и активностью команды.', icon:BarChart3},
] as const;

function Shortcuts({data,navigate,openConstruction}:{data:Dashboard;navigate:(page:Page,filter?:Status|'all')=>void;openConstruction:()=>void}) {
  const owner=data.actor.role==='owner';
  const storageKey='construction.shortcuts.'+data.actor.id;
  const [picked,setPicked]=useState<string[]>(()=>{
    try {
      const saved=JSON.parse(localStorage.getItem(storageKey)??'null');
      if(Array.isArray(saved)) return saved.filter(item=>typeof item==='string');
    } catch { /* Storage is optional in private webviews. */ }
    return ['reports','analytics','contest'];
  });
  const [customize,setCustomize]=useState(false);
  const actions=[
    {id:'reports',icon:ClipboardList,label:owner?'На проверке':data.active?'Продолжить отчёт':'Подать отчёт',
      note:owner?data.reviewCount+' отчётов':data.active?'Черновик стройки':'Два скриншота и форма',run:()=>owner?navigate('reports','submitted'):openConstruction()},
    {id:'analytics',icon:BarChart3,label:'Аналитика',note:'Доходы и результаты',run:()=>navigate('analytics')},
    {id:'contest',icon:Trophy,label:'Конкурс команды',note:'Баллы и таблица участников',run:()=>navigate('contest')},
    {id:'today',icon:CalendarDays,label:'Сегодня',note:'Задачи и дедлайны',run:()=>navigate('today')},
    {id:'payments',icon:Wallet,label:'Выплаты',note:'Начисления и переводы',run:()=>navigate('payments')},
    owner?{id:'operations',icon:Settings2,label:'Управление',note:'Команда и активность',run:()=>navigate('operations')}:
      {id:'profile',icon:Users,label:'Мой счёт',note:'Личный кабинет',run:()=>navigate('profile')},
  ];
  return <div><div className="quick-actions">{actions.filter(item=>picked.includes(item.id)).map(item=><button key={item.id}
    className={item.id==='contest'?'contest-shortcut':undefined} onClick={item.run}><item.icon size={20}/><span>{item.label}<small>{item.note}</small></span><ChevronRight size={16}/></button>)}</div>
    <button className="text-button shortcut-settings" onClick={()=>setCustomize(true)}>Настроить быстрые действия</button>
    {customize&&<Modal title="Быстрые действия" close={()=>setCustomize(false)}><div className="ops-rows">{actions.map(item=><label key={item.id} className="checkbox">
      <input type="checkbox" checked={picked.includes(item.id)} onChange={event=>{
        const next=event.target.checked?[...picked,item.id]:picked.filter(value=>value!==item.id);
        setPicked(next);
        try {localStorage.setItem(storageKey,JSON.stringify(next));} catch { /* The choices remain active until reload. */ }
      }}/> {item.label}
    </label>)}</div></Modal>}
  </div>;
}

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
  const [finder,setFinder]=useState(false);
  const [reportIssue,setReportIssue]=useState(false);
  const [transfer,setTransfer]=useState<string>();
  const activitySession=useRef(crypto.randomUUID());
  const openConstruction = useRef(initialParams.get('flow') === 'construction');
  const [linkedReport,setLinkedReport] = useState(initialParams.get('report'));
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
      if (message) {notify(message);haptic('success');}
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
    telegram?.setHeaderColor?.('#10121a');telegram?.setBackgroundColor?.('#10121a');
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

  const actorId = data?.actor.id;
  useEffect(()=>{
    if(actorId) void api('/activity','POST',{session:activitySession.current}).catch(()=>undefined);
  },[actorId]);
  useEffect(()=>{
    if (!linkedReport || !actorId || showLaunch || page!=='reports') return;
    const request = new AbortController();
    api<Report>('/reports/'+encodeURIComponent(linkedReport),'GET',undefined,request.signal)
      .then(result=>{if (!request.signal.aborted) setReport(result);})
      .catch(error=>{if (!request.signal.aborted) notify(error.message);})
      .finally(()=>{if (!request.signal.aborted) setLinkedReport(null);});
    return ()=>request.abort();
  },[linkedReport,actorId,showLaunch,page,notify]);

  const owner = data?.actor.role !== 'deputy';
  const navigation = links.filter(link=>(owner ? !('deputy' in link) : !('owner' in link)) &&
    (!('reviewer' in link) || Boolean(data?.actor.reviewer)));
  const tab = navigation.find(item=>item.id===page) ?? links[0];
  const title = data?.company.name ?? 'BLACK CONSTRUCTION';
  const review = data?.reviewCount ?? 0;
  const timezone = data?.company.timezone ?? 'Europe/Moscow';
  const reportAction = data?.active ? 'Продолжить отчёт' : 'Подать отчёт';
  function openConstructionReport() {
    if (data?.active) setReport(data.active);
    else setTaking(true);
  }
  function go(next:Page, initial:Status|'all'='all') {
    setLinkedReport(null);
    setSearch('');setSearchQuery('');setKind('all');setReportPage(0);setFilter(initial);setPage(next);setDrawer(false);
    window.scrollTo({top:0});
  }
  async function openReportById(id:string) {
    try {const found=await api<Report>('/reports/'+encodeURIComponent(id));setReport(found);}
    catch(error) {notify(error instanceof Error?error.message:'Не удалось открыть отчёт.');}
  }
  function renderNavigation(main:boolean) {
    return navigation.filter(item=>('main' in item && item.main)===main).map(item=><button
      className={'nav-link '+(tab.id===item.id?'selected':'')} key={item.id} onClick={()=>go(item.id)} aria-current={tab.id===item.id?'page':undefined}>
      <item.icon size={19}/><span>{item.label}</span>{item.id==='reports' && review>0 && <b className="nav-count">{review}</b>}
    </button>);
  }
  if (initData && !issue && (showLaunch || !data)) return <LaunchScreen/>;

  return <div className="shell">
    {drawer && <button className="scrim" onClick={()=>setDrawer(false)} aria-label="Закрыть меню"/>}
    <aside className={'sidebar '+(drawer?'open':'')}>
      <div className="sidebar-brand"><Logo/><button className="icon-btn close-drawer" onClick={()=>setDrawer(false)} aria-label="Закрыть меню"><X size={21}/></button></div>
      <nav aria-label="Главное меню"><div className="nav-group"><p>УПРАВЛЕНИЕ</p>{renderNavigation(true)}</div>
      <div className="nav-group"><p>КАБИНЕТ</p>{renderNavigation(false)}</div></nav>
      <div className="sidebar-bottom">
        {data&&<button className="side-telegram support-link" onClick={()=>{setDrawer(false);setReportIssue(true);}}>
          <Bug size={17}/><span>Сообщить о проблеме</span>
        </button>}
        <a className="side-telegram" href={botUrl} target="_blank" rel="noreferrer"><Send size={17}/><span>Telegram-бот</span><ArrowRight size={14}/></a>
        <div className="identity"><span className="avatar">{data?.actor.name?.slice(0,2).toUpperCase() || <LockKeyhole size={17}/>}</span>
          <div><strong>{data?.actor.name || 'Вход через Telegram'}</strong><small>{data ? owner?'Владелец':'Заместитель' : 'Кабинет компании'}</small></div></div>
      </div>
    </aside>
    <div className="main-shell">
      <header className="top"><div className="breadcrumbs"><button className="icon-btn mobile-brand" onClick={()=>setDrawer(true)} aria-label="Открыть меню"><Menu size={23}/></button>
        <span className="breadcrumb-root">Рабочее пространство</span><ChevronRight size={14} className="breadcrumb-root"/><strong>{tab.label}</strong></div>
        <div className="top-tools"><span className="calendar"><CalendarDays size={16}/>{new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric',timeZone:timezone}).format(new Date())}</span>
          {data&&<button className="icon-btn" aria-label="Поиск по кабинету" onClick={()=>setFinder(true)}><Search size={19}/></button>}
          <button className="icon-btn bell" aria-label="Отчёты на проверке" onClick={()=>go('reports','submitted')}><Bell size={19}/>{review>0&&<i/>}</button></div>
      </header>
      <main className="content">
        {tab.id==='overview' ? <section className="hero"><div className="hero-inner">
          <div className="hero-account"><span aria-hidden="true"/>{data ? (owner ? 'Кабинет владельца' : 'Кабинет заместителя') : 'BLACK RUSSIA · TELEGRAM MINI APP'}</div>
          <h1>{title==='BLACK CONSTRUCTION' ? <>BLACK <em>CONSTRUCTION</em></> : title}</h1>
          <p>{data ? 'Строительная компания Kristvave' : 'Отчёты, выплаты и аналитика строительной компании в одном Telegram-кабинете.'}</p>
          {data ? <button className="primary hero-action" onClick={()=>owner?go('reports','submitted'):openConstructionReport()}>
            {owner?<ClipboardList size={17}/>:<Building2 size={17}/>} {owner?'Проверить отчёты':reportAction} <ArrowRight size={16}/>
          </button> : <div className="hero-entry-actions"><a className="primary hero-action" href={botUrl} target="_blank" rel="noreferrer"><Send size={17}/> Открыть в Telegram <ArrowRight size={16}/></a>
            <a className="secondary hero-action" href="?demo=1">Посмотреть демо</a></div>}
        </div></section> : <div className="page-title"><tab.icon size={27}/><h1>{tab.label}</h1></div>}
        {issue && <Notice>{issue}</Notice>}
        <motion.div key={tab.id} className="page-body" initial={{opacity:0,y:6}} animate={{opacity:1,y:0}} transition={{duration:.24,ease:[.22,1,.36,1]}}>
          {tab.id==='overview' && data && <><Shortcuts key={data.actor.id} data={data} navigate={go} openConstruction={openConstructionReport}/>
            <div className="section-lead"><h2>{owner?'Финансовый обзор':'Мои показатели'}</h2><span className="period-label"><CalendarDays size={15}/> За всё время</span></div>
            <Overview data={data} days={period} setDays={setPeriod} select={setReport} openReports={()=>go('reports')} openApproved={()=>go('reports','approved')} openPayments={()=>go('payments')} take={openConstructionReport}/></>}
          {tab.id==='overview' && !data && <div className="public-sections">
            {publicSections.map(({id,title,note,icon:Icon})=><button className="card section-card" key={id} onClick={()=>go(id)}>
              <span className="section-card-top"><span className="metric-icon"><Icon size={20}/></span><ArrowUpRight size={19}/></span>
              <strong>{title}</strong><span>{note}</span>
            </button>)}
          </div>}
          {tab.id!=='overview' && !data && <Panel title="Кабинет компании"><Empty icon={LockKeyhole} title="Требуется вход через Telegram" note="Откройте Mini App кнопкой в боте."/>
            <a className="primary inline-action" href={botUrl} target="_blank" rel="noreferrer"><Send size={17}/> Открыть в Telegram</a></Panel>}
          {data && tab.id==='reports' && <Panel title="Журнал отчётов" subtitle={owner?'Проверка и история строительных работ':'Отчёты и текущие стройки'} action={!owner ? <button className="primary" onClick={openConstructionReport}>{reportAction}</button> : undefined}>
            <div className="report-tools"><label className="search-field">Поиск по нику или ID<input type="search" value={search} maxLength={64} placeholder="Найти отчёт…" onChange={event=>setSearch(event.target.value)}/></label><div className="segments kind-filter" aria-label="Тип стройки">{[['all','Все стройки'],['high','Высокие'],['medium','Средние']].map(([value,label])=><button key={value} aria-pressed={kind===value} className={kind===value?'current':''} onClick={()=>{setKind(value);setReportPage(0);}}>{label}</button>)}</div></div><div className="filter"><label>Статус отчёта <select value={filter} onChange={event=>{setFilter(event.target.value as Status|'all');setReportPage(0);}}><option value="all">Все статусы</option>
              {Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label></div>
            <ReportList reports={data.reports} timezone={timezone} select={setReport}/>
            <Pagination page={reportPage} more={data.more} onChange={setReportPage}/>
          </Panel>}
          {data && tab.id==='analytics' && <AnalyticsPage data={data} days={period} setDays={setPeriod} select={setReport}/>}
          {data && tab.id==='contest' && <ContestPage data={data}/>}
          {data && tab.id==='profile' && <ProfilePage data={data} refresh={refresh}/>}
          {data && tab.id==='today' && <TodayPage data={data} navigate={go} openReport={openReportById}/>}
          {data?.actor.reviewer && tab.id==='reviewer' && <ReviewQueue timezone={timezone} select={setReport}/>}
          {data && tab.id==='payments' && <Payments data={data} select={setReport} refresh={refresh} page={reportPage} setPage={setReportPage}/>}
          {data && owner && tab.id==='team' && <Team timezone={timezone} notify={notify}/>}
          {data && owner && tab.id==='history' && <History timezone={timezone}/>}
          {data && owner && tab.id==='settings' && <SettingsPage refresh={refresh}/>}
          {data && owner && tab.id==='operations' && <OperationsPage data={data}/>}
          {data && owner && tab.id==='support' && <SupportInbox timezone={timezone} initialTicket={initialParams.get('ticket')}/>}
        </motion.div>
      </main>
    </div>
    <nav className="bottom-nav" aria-label="Быстрая навигация">{navigation.filter(item=> 'main' in item && item.main).map(item=><button className={tab.id===item.id?'selected':''} key={item.id} onClick={()=>go(item.id)} aria-current={tab.id===item.id?'page':undefined}>
      <item.icon size={20}/><span>{item.id==='team'?'Команда':item.label}</span></button>)}
      <button onClick={()=>setDrawer(!drawer)} aria-expanded={drawer}><Menu size={20}/><span>Меню</span></button>
    </nav>
    {report && data && (data.actor.role==='deputy' && ['active','revision'].includes(report.status)
      ? <TakeDialog key={report.id} report={report} data={data} close={()=>setReport(undefined)} refresh={refresh}/>
      : <ReportDialog key={report.id} report={report} data={data} close={()=>setReport(undefined)} refresh={refresh} edit={()=>{setEditingReport(report);setReport(undefined);}} openReport={openReportById} next={async()=>{
        const queue=owner?(await api<Dashboard>('/dashboard?filter=submitted')).reports:await api<Report[]>('/review-queue');
        setReport(queue[0]);if(!queue.length)notify('Все отчёты проверены');
      }}/>)}
    {editingReport && data && <TakeDialog key={editingReport.id} report={editingReport} data={data} close={()=>setEditingReport(undefined)} refresh={refresh}/>}
    {taking && data && <TakeDialog data={data} close={()=>setTaking(false)} refresh={refresh}/>}
    {finder&&data&&<GlobalSearch close={()=>setFinder(false)} select={(kind,id)=>{
      setFinder(false);
      if(kind==='report')void openReportById(id);
      else setTransfer(id);
    }}/>}
    {transfer&&data&&<TransferLookup id={transfer} close={()=>setTransfer(undefined)} timezone={timezone}/>}
    {reportIssue&&data&&<SupportForm screen={tab.id} close={()=>setReportIssue(false)}/>}
    <AnimatePresence>{toast && <motion.div className="toast" role="status" initial={{opacity:0,y:8}} animate={{opacity:1,y:0}} exit={{opacity:0}}>{toast}</motion.div>}</AnimatePresence>
  </div>;
}

createRoot(document.getElementById('root')!).render(<MotionConfig reducedMotion="user">{initialParams.get('demo')==='1'?<DemoCabinet/>:<App/>}</MotionConfig>);
