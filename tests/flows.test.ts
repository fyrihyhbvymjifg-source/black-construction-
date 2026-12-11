import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deliverNext, handleUpdate, scheduleStats, TelegramError, type TelegramCall } from '../server/bot.js';
import { botConfig, form, owner,deputy,other,setup,signed } from './helpers.js';

test('PostgreSQL: доступ, стройки, премии, Telegram и аудит', async t => {
  const { call,pool,close } = await setup();
  t.after(close);
  type ResponsePromise = ReturnType<typeof call>;
  async function expect(promise: ResponsePromise,status=200) {
    const res = await promise;
    const body = await res.json();
    assert.equal(res.status,status,JSON.stringify(body));
    return body;
  }
  const action = (path:string,body:object,actor=owner) => call(path,actor,'POST',body);
  const events: { method:string; payload: FormData | Record<string,unknown> }[] = [];
  let failReview = true;
  const send: TelegramCall = async (method,payload) => {
    events.push({method,payload});
    if (method==='sendMessage' && !(payload instanceof FormData) && payload.reply_markup && String(payload.text).startsWith('Отчёт') && failReview) {
      failReview = false;
      throw new TelegramError(429,1);
    }
    return undefined as never;
  };
  const bot = {OWNER_ID:String(owner),PUBLIC_URL:'https://example.com/'};
  const requestId = randomUUID();
  let first = '';
  let second = '';
  let third = '';

  await t.test('отклоняет отсутствие подписи, подмену, просрочку и неизвестный ID', async () => {
    await expect(call('/dashboard',owner,'GET',undefined,''),401);
    await expect(call('/dashboard',owner,'GET',undefined,signed(owner).replace(String(owner),String(deputy))),401);
    await expect(call('/dashboard',owner,'GET',undefined,signed(owner, Math.floor(Date.now()/1000)-3601)),401);
    await expect(call('/dashboard',owner,'GET',undefined,signed(owner)+'&auth_date=1'),401);
    await expect(call('/dashboard',deputy),403);
    assert.equal((await expect(call('/dashboard'))).actor.role,'owner');
  });
  await t.test('владелец назначает заместителей и права проверяются сервером', async () => {
    await expect(action('/owner/team',{telegramId:String(deputy),nickname:'Foreman_One',weeklyNorm:5}));
    await expect(action('/owner/team',{telegramId:String(other),nickname:'Foreman_Two',weeklyNorm:3}));
    await expect(action('/owner/team',{telegramId:String(owner),nickname:'Boss',weeklyNorm:3}),400);
    await expect(call('/owner/settings',deputy),403);
    const settings = {name:'BLACK CONSTRUCTION',timezone:'Europe/Moscow',groupId:'-1001234000',reportsTopic:13,paymentsTopic:14,statsTopic:15,statsHour:0};
    await expect(call('/owner/settings',owner,'PUT',{...settings,timezone:'Missing/Zone'}),400);
    await expect(call('/owner/settings',owner,'PUT',settings));
    assert.equal((await expect(call('/dashboard',deputy))).actor.name,'Foreman_One');
  });
  await t.test('принимает только валидный старт: обязательное фото и идемпотентный запрос', async () => {
    const fields = {kind:'high',account:'BANK-001',balanceBefore:'100000',requestId};
    await expect(action('/reports',await form(fields),deputy),400);
    const bad = await form(fields);
    bad.append('start',new Blob(['not a screenshot'],{type:'image/png'}),'wrong.png');
    await expect(action('/reports',bad,deputy),400);
    const [a,b] = await Promise.all([expect(action('/reports',await form(fields,{start:'#ef6c00'}),deputy)),expect(action('/reports',await form(fields,{start:'#ef6c00'}),deputy))]);
    assert.equal(a.id,b.id); first=a.id;
    await expect(action('/reports',await form({...fields,requestId:randomUUID()},{start:'#d82212'}),deputy),409);
    await expect(action('/reports',await form({...fields,requestId:randomUUID()},{start:'#ef6c00'}),other),409);
    assert.equal((await expect(call('/dashboard',deputy))).active.id,first);
    assert.equal((await call('/reports/'+first+'/evidence/start',deputy)).headers.get('content-type'),'image/jpeg');
    await expect(call('/reports/'+first+'/evidence/start',other),404);
    await expect(action('/reports/'+first+'/submit',await form({balanceAfter:'5',version:'0'},{end:'#102938'}),other),404);
  });
  await t.test('подача требует два разных скриншота и не начисляет премию', async () => {
    const path = '/reports/'+first+'/submit';
    const fields = {balanceAfter:'1100000',version:'0',comment:'Сдача объекта'};
    await expect(action(path,await form(fields),deputy),400);
    await expect(action(path,await form(fields,{end:'#ef6c00'}),deputy),409);
    await expect(action(path,await form(fields,{end:'#12d825'}),deputy));
    await expect(action(path,await form(fields,{end:'#12d825'}),deputy));
    const data = await expect(call('/dashboard',deputy));
    assert.equal(data.total.accrued,'0'); assert.equal(data.reports[0].status,'submitted'); assert.ok(data.reports[0].ended_at);
    assert.equal((await pool.query("SELECT count(*) FROM outbox WHERE kind='report'")).rows[0].count,'1');
  });
  await t.test('Telegram получает альбом и кнопки в нужной теме, повтор попытки не загружает альбом', async () => {
    await deliverNext(pool,send,botConfig); await deliverNext(pool,send,botConfig);
    const album = events[0].payload as FormData;
    assert.equal(events[0].method,'sendMediaGroup'); assert.equal(album.get('message_thread_id'),'13');
    const media = JSON.parse(String(album.get('media'))) as { media:string }[];
    assert.equal(media.length,2);
    assert.ok(media.every(item=>item.media.startsWith('telegram-photo-')));
    assert.equal(album.get('start'),null);
    assert.equal(album.get('end'),null);
    const stored = await pool.query('SELECT bytes,telegram_file_id FROM evidence WHERE report_id=$1', [first]);
    assert.ok(stored.rows.every(row=>row.bytes===null && row.telegram_file_id));
    await pool.query("UPDATE outbox SET available_at=now() WHERE kind='report'");
    await deliverNext(pool,send,botConfig);
    assert.equal(events.filter(item=>item.method==='sendMediaGroup').length,1);
    assert.match(JSON.stringify(events.at(-1)?.payload),new RegExp('a:'+first+':1'));
    assert.match(JSON.stringify(events.at(-1)?.payload),/Nick_Name.*Банковский счёт/);
  });
  await t.test('доработка, защита от устаревшей кнопки и конкурентное одобрение', async () => {
    const endpoint = '/reports/'+first+'/review';
    const callback = (id:number,data:string) => handleUpdate(pool,send,bot,{update_id:100,callback_query:{id:'query',from:{id},data,message:{chat:{id:-1001234000,type:'supergroup'},message_id:97,text:'Отчёт BLACK CONSTRUCTION'}}});
    await callback(deputy,'a:'+first+':1');
    assert.equal((await expect(call('/dashboard',deputy))).reviewCount,1);
    await callback(owner,'v:'+first+':1');
    assert.equal((await expect(call('/dashboard',deputy))).reports[0].status,'revision');
    const before = (await expect(call('/dashboard',deputy))).reports[0].ended_at;
    await expect(action('/reports/'+first+'/submit',await form({version:'1',balanceAfter:'1100000'},{end:'#12d927'}),deputy));
    await expect(action(endpoint,{version:1,decision:'approved'}),409);
    await expect(action(endpoint,{version:2,decision:'approved'},deputy),403);
    await Promise.all([expect(action(endpoint,{version:2,decision:'approved'})),callback(owner,'a:'+first+':2')]);
    assert.equal((await pool.query('SELECT count(*) FROM payouts')).rows[0].count,'1');
    assert.equal((await expect(call('/dashboard',deputy))).reports[0].ended_at,before);
    assert.equal((await expect(call('/dashboard'))).total.accrued,'450000');
    for(let i=0;i<20 && await deliverNext(pool,send,botConfig);i++) {}
    assert.ok(events.some(({method,payload})=>method==='editMessageText' &&
      !(payload instanceof FormData) && String(payload.text).includes('Принят и учтён в прибыли')));
  });
  await t.test('разрешение и фактическая выплата независимы и идемпотентны', async () => {
    await expect(action('/payouts/'+first+'/pay',{}),409);
    await expect(action('/payouts/'+first+'/authorize',{}));
    assert.equal((await expect(call('/dashboard'))).total.paid,'0');
    await Promise.all([expect(action('/payouts/'+first+'/pay',{})),expect(action('/payouts/'+first+'/pay',{}))]);
    assert.equal((await expect(call('/dashboard',deputy))).total.paid,'450000');
    for (let i=0;i<20 && await deliverNext(pool,send,botConfig);i++) {}
    const payoutMessages = events.filter(({payload})=> !(payload instanceof FormData) && payload.message_thread_id===14);
    assert.equal(payoutMessages.length,2);
  });
  await t.test('средняя стройка, отклонение и корректная экономика', async () => {
    await expect(action('/reports',await form({kind:'medium',account:'BANK-002',balanceBefore:'5',requestId:randomUUID()},{start:'#12d825'}),deputy),409);
    async function medium(start:string,end:string) {
      const row = await expect(action('/reports',await form({kind:'medium',account:'BANK-002',balanceBefore:'5',requestId:randomUUID()},{start}),deputy));
      await expect(action('/reports/'+row.id+'/submit',await form({version:'0',balanceAfter:'500005'},{end}),deputy));
      return row.id;
    }
    second=await medium('#2581da','#ee00ff'); third=await medium('#aa075d','#eaef35');
    await expect(action('/reports/'+second+'/review',{version:1,decision:'approved'}));
    await expect(action('/reports/'+third+'/review',{version:1,decision:'rejected',note:'Проверка отклонения'}));
    const data = await expect(call('/dashboard?filter=approved'));
    assert.deepEqual(data.total,{total:2,high:1,medium:1,revenue:'1500000',rent:'250000',profit:'550000',accrued:'700000',paid:'450000'});
    assert.equal(Number(data.total.profit),550000);
    assert.equal(Number(data.total.revenue)-Number(data.total.paid),1050000);
    assert.equal(data.reports.length,2);
    assert.equal(data.points.length,7);
    assert.equal(data.points.at(-1).value,'1500000');
  });
  await t.test('нормы, рейтинг, предупреждения, отпуска, блокировка и аудит', async () => {
    const path = '/owner/team/'+deputy;
    await expect(action(path+'/warning',{reason:'Проверка предупреждения'}));
    await expect(action(path+'/leave',{start:'2026-03-03',end:'2026-03-02'}),400);
    await expect(action(path+'/leave',{start:'2026-03-02',end:'2026-03-03'}));
    const team = await expect(call('/owner/team'));
    assert.equal(team[0].telegram_id,String(deputy));
    assert.equal(team[0].week,2);
    assert.equal(team[0].leaves.length,1);
    const profile = (await expect(call('/dashboard',deputy))).profile;
    await expect(call(path+'/warnings/'+profile.warnings[0].id,owner,'DELETE'));
    await expect(call(path,owner,'PATCH',{nickname:'Foreman_One',weeklyNorm:7,blocked:true}));
    await expect(call('/dashboard',deputy),403);
    await expect(call('/reports/'+first+'/evidence/start',deputy),403);
    const audit = await expect(call('/owner/audit'));
    assert.equal(audit.rows[0].action,'Данные заместителя обновлены');
  });
  await t.test('ежедневная и еженедельная сводки ставятся в очередь один раз', async () => {
    const monday = new Date('2026-12-07T08:30:00Z');
    await scheduleStats(pool,monday);await scheduleStats(pool,monday);
    const result = await pool.query("SELECT data->>'days' AS days FROM outbox WHERE kind='stats' ORDER BY id");
    assert.deepEqual(result.rows.map(row=>row.days),['1','7']);
    for (let i=0;i<20 && await deliverNext(pool,send,botConfig);i++) {}
    assert.ok(events.some(({payload})=> !(payload instanceof FormData) && payload.message_thread_id===15 && String(payload.text).startsWith('Ежедневная')));
    assert.ok(events.some(({payload})=> !(payload instanceof FormData) && payload.message_thread_id===15 && String(payload.text).startsWith('Еженедельная')));
  });
  await t.test('владелец подключает группу командой и сохраняет настроенные темы', async () => {
    await pool.query('UPDATE company SET group_id=NULL,reports_topic=NULL,payments_topic=NULL,stats_topic=NULL');
    const group = -1001234000;
    const message = (from: number, chat = group, topic = 13) => handleUpdate(pool,send,bot,{
      update_id: 200, message: { from: { id: from }, chat: { id: chat, type: 'supergroup' },
        text: '/setup@BlackConstructionManagerBot', message_thread_id: topic },
    });
    await message(deputy);
    assert.equal((await expect(call('/owner/settings'))).group_id,null);
    await message(owner);
    const settings = await expect(call('/owner/settings'));
    assert.equal(settings.group_id,String(group));
    assert.equal(settings.reports_topic,13);
    const response = events.at(-1)?.payload;
    assert.ok(response && !(response instanceof FormData));
    assert.match(String(response.text),/^Группа подключена/);
    await message(owner,group,77);
    await message(owner,-1001234001);
    const current = await expect(call('/owner/settings'));
    assert.equal(current.group_id,String(group));
    assert.equal(current.reports_topic,13);
    assert.equal((await pool.query("SELECT count(*) FROM audit WHERE action='Группа Telegram подключена'")).rows[0].count,'1');
    await handleUpdate(pool,send,bot,{ update_id:201, message:{
      from:{id:other}, chat:{id:other,type:'private'}, text:'/report',
    }});
    assert.match(JSON.stringify(events.at(-1)?.payload),/flow:high/);
  });
  await t.test('скриншот исторического отчёта доступен владельцу', async () => {
    const path = '/reports/'+first+'/evidence/start';
    const original = Buffer.from(await (await call(path)).arrayBuffer());
    await pool.query("UPDATE evidence SET bytes=$2,telegram_file_id=NULL WHERE report_id=$1 AND stage='start'", [first,original]);
    const result = await call(path);
    assert.equal(result.status,200);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()),original);
  });
});

test('Отчёт из темы Telegram и из Mini App без балансов', async t => {
  const { url,call,pool,close,webhook,telegramMessages } = await setup();
  t.after(close);
  const post = (path:string,body:object,from=owner) => call(path,from,'POST',body);
  assert.equal((await post('/owner/team',{telegramId:String(deputy),nickname:'Merri_Vilson',weeklyNorm:5})).status,200);
  const group = -1001234000;
  await pool.query('UPDATE company SET group_id=$1,reports_topic=3', [String(group)]);
  const formText = '1.Nick_Name: Merri_Vilson\n2.Банковский счёт: 330772\n3. Стройка: Средняя\n4.Сумма за стройку: 999.000\n5.Общая сумма: 999.000\n6.Окончание кд: 15:51';
  const base = {from:{id:deputy},chat:{id:group,type:'supergroup'},message_thread_id:3};
  const text = { update_id:700,message:{...base,message_id:310,text:formText} };
  const photos = [1,2].map(n=>({update_id:700+n,message:{
    ...base,message_id:310+n,media_group_id:'album',
    photo:[{file_id:'telegram-file-'+n,file_unique_id:'unique-'+n}],
  }}));
  assert.equal((await webhook(text,false)).status,403);
  assert.equal((await webhook({update_id:699,message:{...base,message_id:309,text:'/отчёт@IndependentConstructionBot'}})).status,204);
  assert.match(JSON.stringify(telegramMessages.at(-1)),/Добавьте два фото/);
  assert.match(JSON.stringify(telegramMessages.at(-1)),/https:\/\/t\.me\/IndependentConstructionBot\?start=report/);
  const bot=await fetch(url+'/bot?start=contest',{redirect:'manual'});
  assert.equal(bot.status,302);
  assert.equal(bot.headers.get('location'),'https://t.me/IndependentConstructionBot?start=contest');
  assert.match(JSON.stringify(telegramMessages.at(-1)),/Банковский счёт: ___.*Окончание КД: ___/);
  assert.doesNotMatch(JSON.stringify(telegramMessages.at(-1)),/330772|15:51/);
  assert.equal((await webhook(text)).status,204);
  assert.match(JSON.stringify(telegramMessages.at(-1)),/Форма получена/);
  assert.equal((await webhook(photos[0])).status,204);
  assert.equal((await webhook(photos[1])).status,204);
  assert.equal((await webhook(photos[1])).status,204);
  const results = await pool.query('SELECT id,cooldown,kind,balance_before,status FROM reports');
  const native = results.rows[0];
  assert.equal(results.rows.length,1);
  assert.deepEqual({ ...native,id:undefined },{ id:undefined,cooldown:'15:51',kind:'medium',balance_before:null,status:'submitted' });
  assert.equal((await pool.query('SELECT count(*) FROM payouts')).rows[0].count,'0');

  const captured: {method:string;payload: unknown}[] = [];
  const send: TelegramCall = async (method,payload) => {
    captured.push({method,payload}); return undefined as never;
  };
  await deliverNext(pool,send,botConfig);
  assert.equal(captured.length,1);
  assert.equal(captured[0].method,'sendMessage');
  assert.match(JSON.stringify(captured[0].payload),/reply_parameters.*311/);
  assert.match(JSON.stringify(captured[0].payload),/Сумма за стройку: 250/);
  assert.doesNotMatch(JSON.stringify(captured[0].payload),/999|Баланс/);
  await deliverNext(pool,send,botConfig);
  assert.match(JSON.stringify(captured[1].payload),new RegExp('report='+native.id));
  await deliverNext(pool,send,botConfig);
  assert.deepEqual(captured.filter(event=>event.method==='deleteMessage').map(event=>(event.payload as {message_id:number}).message_id),
    [309,9001,9002]);
  assert.equal((await pool.query('SELECT count(*) FROM telegram_report_prompts')).rows[0].count,'0');

  await handleUpdate(pool,send,{OWNER_ID:String(owner),PUBLIC_URL:'https://example.com'},{
    update_id:710,callback_query:{id:'approve',from:{id:owner},data:'a:'+native.id+':1',
      message:{chat:{id:group,type:'supergroup'},message_id:318,text:(captured[0].payload as {text:string}).text}},
  });
  for(let i=0;i<20 && await deliverNext(pool,send,botConfig);i++) {}
  const withStatus = captured.find(event=>event.method==='editMessageText');
  assert.match(JSON.stringify(withStatus?.payload),/Общая сумма: 250.*Принят и учтён в прибыли/);
  const totals = (await (await call('/dashboard')).json()).total;
  assert.equal(Number(totals.profit),150000);

  const entries = {requestId:randomUUID(),account:'Мой игровой банк 330772',kind:'high',cooldown:'22:05'};
  const attachments = {start:'#13b03c',end:'#6d53ff'};
  const first = await post('/reports/complete',await form(entries,attachments),deputy);
  const second = await post('/reports/complete',await form(entries,attachments),deputy);
  assert.equal(first.status,200);
  assert.equal(second.status,200);
  assert.equal((await first.json()).id,(await second.json()).id);
  assert.equal((await post('/reports/complete',await form({...entries,cooldown:'99:99'},attachments),deputy)).status,400);
  const photosInDatabase = await pool.query('SELECT bytes,telegram_file_id FROM evidence');
  assert.equal(photosInDatabase.rows.length,4);
  assert.ok(photosInDatabase.rows.every(photo=>photo.bytes===null && photo.telegram_file_id));

  const caption = formText.replace('15:51','16:52');
  for (const n of [1,2]) {
    const update = {update_id:740+n,message:{
      ...base,message_id:340+n,media_group_id:'caption-album',
      ...(n===1 ? {caption} : {}),photo:[{file_id:'caption-file-'+n,file_unique_id:'caption-unique-'+n}],
    }};
    assert.equal((await webhook(update)).status,204);
  }
  assert.equal((await pool.query("SELECT count(*) FROM reports WHERE cooldown='16:52'")).rows[0].count,'1');
  for (const [user,command,expected] of [
    [owner,'/start',/"keyboard".*Проверить отчёты.*Рассылки.*Выплаты.*⋯ Ещё/],
    [deputy,'/start',/"keyboard".*Подать отчёт.*Мои выплаты.*⋯ Ещё/],
    [deputy,'/отчет',/flow:high/],
  ] as const) {
    assert.equal((await webhook({update_id:800,message:{from:{id:user},chat:{id:user,type:'private'},text:command}})).status,204);
    assert.match(JSON.stringify(telegramMessages.at(-1)),expected);
  }
});

test('Старый текстовый отчёт из пяти строк попадает в учёт после двух фото', async t=>{
  const {call,pool,close,webhook,telegramMessages}=await setup();
  t.after(close);
  assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Real_Builder',weeklyNorm:5})).status,200);
  const group=-1001234000;
  await pool.query('UPDATE company SET group_id=$1,reports_topic=3,payments_topic=4',[String(group)]);
  let updateId=1000;
  const message=(extra:object)=>webhook({
    update_id:++updateId,message:{from:{id:deputy},chat:{id:group,type:'supergroup'},message_thread_id:3,message_id:updateId,...extra},
  });
  const legacy='1.Ваш NickName: Введённый_ник\n2.Ваш банк счёт: 330772\n3.Премия за стройку: 250.000\n4.Общая сумма премий: 9.000.000\n5.КД 9:05';
  const picture=(n:number)=>({file_id:'legacy-file-'+n,file_unique_id:'legacy-unique-'+n});
  const before=telegramMessages.length;
  assert.equal((await message({text:'КД закончится позже, напишу.'})).status,204);
  assert.equal(telegramMessages.length,before);
  assert.equal((await message({text:legacy,message_thread_id:4})).status,204);
  assert.equal((await message({text:legacy})).status,204);
  assert.match(JSON.stringify(telegramMessages.at(-1)),/Форма получена/);
  assert.equal((await message({photo:[picture(1)],media_group_id:'legacy'})).status,204);
  assert.equal((await pool.query('SELECT count(*) FROM reports')).rows[0].count,'0');
  assert.equal((await message({photo:[picture(2)],media_group_id:'legacy'})).status,204);
  assert.equal((await message({photo:[picture(3)],media_group_id:'legacy'})).status,204);
  const result=await pool.query('SELECT id,kind,cooldown,account,status,deputy_id FROM reports');
  const [{id,...row}]=result.rows;
  assert.equal(result.rowCount,1);
  assert.deepEqual(row,{kind:'medium',cooldown:'09:05',account:'330772',status:'submitted',deputy_id:String(deputy)});
  assert.equal((await pool.query('SELECT count(*) FROM payouts')).rows[0].count,'0');
  assert.equal((await call('/reports/'+id+'/review',owner,'POST',{version:1,decision:'approved'})).status,200);
  assert.equal((await pool.query('SELECT amount FROM payouts WHERE report_id=$1',[id])).rows[0].amount,'250000');

  assert.equal((await message({text:legacy.replace('250.000','500.000')})).status,204);
  assert.match(JSON.stringify(telegramMessages.at(-1)),/совпадать с одной из действующих ставок/);
  assert.equal((await message({text:legacy+'\nСтройка: Низкая'})).status,204);
  assert.match(JSON.stringify(telegramMessages.at(-1)),/Низкие стройки не принимаются/);
  assert.equal((await pool.query('SELECT count(*) FROM reports')).rows[0].count,'1');

  assert.equal((await message({photo:[picture(4)],media_group_id:'legacy-high'})).status,204);
  assert.equal((await message({photo:[picture(5)],media_group_id:'legacy-high'})).status,204);
  assert.equal((await message({text:legacy.replace('250.000','450к')})).status,204);
  const kinds=await pool.query('SELECT kind FROM reports ORDER BY started_at');
  assert.deepEqual(kinds.rows.map(report=>report.kind),['medium','high']);
});

test('Два отчёта сразу увеличивают общую сумму, а JPG из Telegram сохраняется как скриншот',async t=>{
  const {call,pool,close}=await setup();
  t.after(close);
  assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Jpg_Builder',weeklyNorm:5})).status,200);
  const group=-1001234000;
  await pool.query('UPDATE company SET group_id=$1,reports_topic=3,payments_topic=4',[String(group)]);
  const sharp=(await import('sharp')).default;
  const jpeg=(colour:string)=>sharp({create:{width:24,height:24,channels:3,background:colour}}).jpeg().toBuffer();
  const files=new Map([
    ['group-1',await jpeg('#992341')],['group-2',await jpeg('#0a71c1')],
    ['private-1',await jpeg('#c8a342')],['private-2',await jpeg('#26813b')],
  ]);
  const download=async(id:string)=>files.get(id)!;
  const events:{method:string;payload:FormData|Record<string,unknown>}[]=[];
  const send:TelegramCall=async(method,payload)=>{
    events.push({method,payload});
    if(method==='sendMessage') return {message_id:6000+events.length} as never;
    return undefined as never;
  };
  let updateId=1100;
  const document=(name:string)=>({file_id:name,file_unique_id:name,file_name:name+'.JPG',mime_type:'application/octet-stream'});
  const groupMessage=(message:object)=>handleUpdate(pool,send,botConfig,{
    update_id:++updateId,message:{from:{id:deputy},chat:{id:group,type:'supergroup'},message_thread_id:3,message_id:updateId,...message},
  },download);
  await groupMessage({caption:'Банковский счёт: BANK-77\nСтройка: Средняя\nКД: 14:55',document:document('group-1'),media_group_id:'jpg'});
  await groupMessage({document:document('group-2'),media_group_id:'jpg'});

  const chat={id:deputy,type:'private'};
  const direct=(message:object)=>handleUpdate(pool,send,botConfig,{
    update_id:++updateId,message:{from:{id:deputy},chat,...message},
  },download);
  const click=(data:string)=>handleUpdate(pool,send,botConfig,{
    update_id:++updateId,callback_query:{id:String(updateId),from:{id:deputy},data,message:{chat,message_id:updateId}},
  },download);
  await direct({text:'/отчёт'});
  await click('flow:medium');
  await click('flow:account');
  await direct({text:'15:45'});
  await direct({document:document('private-1')});
  await direct({document:document('private-2')});
  await click('flow:confirm');

  const rows=(await pool.query('SELECT id FROM reports WHERE status=\'submitted\' ORDER BY started_at')).rows;
  assert.equal(rows.length,2);
  assert.equal((await pool.query('SELECT count(*) FROM payouts')).rows[0].count,'0');
  for(const row of rows) {
    for(const stage of ['start','end']) {
      const screenshot=await call('/reports/'+row.id+'/evidence/'+stage,deputy);
      assert.equal(screenshot.status,200);
      assert.equal(screenshot.headers.get('content-type'),'image/jpeg');
      const metadata=await sharp(Buffer.from(await screenshot.arrayBuffer())).metadata();
      assert.equal(metadata.format,'jpeg');
    }
  }

  for(let i=0;i<20&&await deliverNext(pool,send,botConfig);i++) {}
  const reportMessages=events.flatMap(event=>event.method==='sendMessage'&&!(event.payload instanceof FormData)
    && String(event.payload.text).startsWith('Отчёт #')?[String(event.payload.text)]:[]);
  assert.equal(reportMessages.length,2);
  assert.match(reportMessages[0],/Общая сумма: 250\s000 ₽/);
  assert.match(reportMessages[1],/Общая сумма: 500\s000 ₽/);
  const album=events.find(event=>event.method==='sendMediaGroup')?.payload as FormData;
  assert.ok(album instanceof FormData);
  assert.match(String(album.get('media')),/attach:\/\/start/);
  assert.equal((album.get('end') as File).type,'image/jpeg');

  assert.equal((await call('/reports/'+rows[0].id+'/review',owner,'POST',{version:1,decision:'approved'})).status,200);
  assert.equal((await call('/reports/'+rows[1].id+'/review',owner,'POST',{version:1,decision:'rejected',note:'Проверка отклонения'})).status,200);
  for(let i=0;i<20&&await deliverNext(pool,send,botConfig);i++) {}
  const lastEdit=events.filter(event=>event.method==='editMessageText').at(-1)?.payload as Record<string,unknown>;
  assert.match(String(lastEdit.text),/Общая сумма: 250\s000 ₽[\s\S]*Статус: Отклонён/);
  assert.equal((await pool.query('SELECT sum(amount)::text AS total FROM payouts')).rows[0].total,'250000');
});
