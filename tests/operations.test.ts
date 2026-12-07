import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { deliverNext, handleUpdate, TelegramError, type TelegramCall } from '../server/bot.js';
import { scheduleOperations } from '../server/operations.js';
import { botConfig, deputy, form, other, owner, setup } from './helpers.js';

function transport() {
  const calls:{method:string;data:Record<string,unknown>}[]=[];
  const send:TelegramCall=async(method,payload)=>{
    calls.push({method,data:payload as Record<string,unknown>});
    if(method==='createChatInviteLink') return {invite_link:'https://t.me/+oneUseTest'} as never;
    return undefined as never;
  };
  return {calls,send};
}

test('Владелец видит /start и входы в кабинет, заместитель меняет сохранённый счёт',async t=>{
  const app=await setup();t.after(app.close);
  const {call,pool}=app,{calls,send}=transport();
  const start={update_id:3000,message:{from:{id:other,first_name:'Кандидат'},chat:{id:other,type:'private'},text:'/start'}};
  await handleUpdate(pool,send,botConfig,start);
  await handleUpdate(pool,send,botConfig,start);
  await handleUpdate(pool,send,botConfig,{...start,update_id:3001});
  assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Ops_Builder',weeklyNorm:2})).status,200);
  assert.equal((await call('/profile',deputy,'PATCH',{account:'BANK-NEW',remindCooldown:false})).status,200);
  const dashboard=await (await call('/dashboard',deputy)).json();
  assert.equal(dashboard.profile.account,'BANK-NEW');
  const session=randomUUID();
  await call('/activity',deputy,'POST',{session});
  await call('/activity',deputy,'POST',{session});
  assert.equal((await call('/owner/activity',deputy)).status,403);
  const activity=await (await call('/owner/activity')).json();
  assert.deepEqual(activity.map((row:{telegram_id:string;starts:number;app:number})=>[row.telegram_id,row.starts,row.app]),
    [[String(other),2,0],[String(deputy),0,1]]);
  await handleUpdate(pool,send,botConfig,{update_id:3002,message:{from:{id:owner},chat:{id:owner,type:'private'},text:'/activity'}});
  assert.match(String(calls.at(-1)?.data.text),/Кандидат.*бот 2, кабинет 0/);
  await handleUpdate(pool,send,botConfig,{update_id:3003,message:{from:{id:deputy},chat:{id:deputy,type:'private'},text:'/счёт'}});
  assert.match(String(calls.at(-1)?.data.text),/BANK-NEW/);
});

test('Отдельные загрузки, назначение, замечание к фото и история правок проверяются, финансы закрыты проверяющему',async t=>{
  const {call,pool,close}=await setup();t.after(close);
  for(const [member,nickname] of [[deputy,'Frame_Builder'],[other,'Frame_Reviewer']]) {
    assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(member),nickname,weeklyNorm:2})).status,200);
  }
  assert.equal((await call('/owner/people/'+other,owner,'PUT',{reviewer:true,trialUntil:null,trialGoal:2,brigade:'Север',availability:'Пн 18:00'})).status,200);
  assert.equal((await call('/owner/assignments',owner,'POST',{title:'Объект А',deputy:String(other)})).status,200);
  const assignment=(await (await call('/assignments')).json())[0];
  const moved=await call('/owner/assignments',owner,'POST',{id:assignment.id,title:'Объект А',deputy:String(deputy)});
  assert.equal(moved.status,200);
  const startKey=randomUUID(),endKey=randomUUID();
  for(const [stage,key,color] of [['start',startKey,'#8844bb'],['end',endKey,'#113399']]) {
    const upload=await call('/evidence/stage/'+stage+'/'+key,deputy,'POST',await form({},{file:color}));
    assert.equal(upload.status,200,await upload.text());
  }
  const fields={requestId:randomUUID(),kind:'medium',account:'BANK-A',cooldown:'20:15',startKey,endKey};
  assert.equal((await call('/reports/complete',other,'POST',fields)).status,409);
  const result=await call('/reports/complete',deputy,'POST',{...fields,assignment:assignment.id});
  assert.equal(result.status,200);
  const {id}=await result.json();
  assert.equal((await (await call('/assignments',deputy)).json())[0].report_id,id);
  assert.equal((await (await call('/assignments',deputy)).json())[0].history.length,2);
  assert.equal((await call('/review-queue',deputy)).status,403);
  assert.equal((await (await call('/review-queue',other)).json())[0].id,id);
  assert.equal((await call('/evidence/stage/start/'+startKey,other,'POST',await form({},{file:'#8844bb'}))).status,409);
  assert.equal((await call('/owner/finance-tools',other)).status,403);
  const review=await call('/reports/'+id+'/review',other,'POST',{version:1,decision:'revision',photoNotes:{end:'Время обрезано'}});
  assert.equal(review.status,200);
  const version=await call('/reports/'+id+'/complete',deputy,'POST',await form({
    requestId:randomUUID(),version:'1',kind:'medium',account:'BANK-B',cooldown:'20:35',
  },{end:'#66c248'}));
  assert.equal(version.status,200);
  const history=await (await call('/reports/'+id+'/history',deputy)).json();
  assert.deepEqual(history.notes,[{version:1,stage:'end',note:'Время обрезано'}]);
  assert.deepEqual(history.revisions.at(-1).photos,['end']);
  assert.ok(history.revisions.at(-1).changed.includes('account'));
  const picture=(await pool.query('SELECT visual_hash::text AS hash FROM evidence WHERE report_id=$1',[id])).rows[0];
  assert.equal(picture.hash.length,192);
});

test('Платёжные ставки фиксируются, дубликат защищён, сверка и закрытие месяца сохраняются',async t=>{
  const {call,pool,close}=await setup();t.after(close);
  assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Money_Builder',weeklyNorm:2})).status,200);
  const submitted=await call('/reports/complete',deputy,'POST',await form({
    requestId:randomUUID(),kind:'medium',account:'BANK-A',cooldown:'20:15',
  },{start:'#ab42b3',end:'#6288aa'}));
  const {id}=await submitted.json();
  assert.equal((await call('/reports/'+id+'/review',owner,'POST',{version:1,decision:'approved'})).status,200);
  const date=(await pool.query("SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM company")).rows[0].today;
  const tariffs={high:{revenue:1000000,rent:180000,premium:470000},medium:{revenue:600000,rent:110000,premium:270000}};
  assert.equal((await call('/owner/tariffs',owner,'PUT',{startsOn:date,rates:tariffs})).status,200);
  assert.equal((await (await call('/dashboard',deputy)).json()).rates.medium.premium,270000);
  assert.equal((await (await call('/reports/'+id,owner)).json()).premium,'250000');
  const fields={requestId:randomUUID(),deputy:String(deputy),ids:id,amount:'50000',confirmed:'true'};
  assert.equal((await call('/transfers',owner,'POST',await form(fields))).status,200);
  const repeated={...fields,requestId:randomUUID()};
  assert.equal((await call('/transfers',owner,'POST',await form(repeated))).status,409);
  assert.equal((await call('/transfers',owner,'POST',await form({...repeated,allowDuplicate:'true'}))).status,200);
  const balance=randomUUID(),bonus=randomUUID();
  assert.equal((await call('/owner/finance-tools/entries',owner,'POST',{id:bonus,kind:'bonus',amount:15000,note:'Помощь команде',deputy:String(deputy)})).status,200);
  assert.equal((await call('/owner/finance-tools/bonus/'+bonus+'/paid',owner,'POST')).status,200);
  assert.equal((await call('/owner/finance-tools/entries',owner,'POST',{id:balance,kind:'balance',amount:270000,note:'После смены'})).status,200);
  const current=await (await call('/owner/finance-tools')).json();
  assert.equal(current.estimated,285000);
  assert.equal(current.entries.find((row:{id:string})=>row.id===balance).comparison,'285000');
  assert.equal((await call('/owner/finance-tools/close',owner,'POST',{month:'2025-01'})).status,200);
  const january=await (await call('/owner/finance-tools?month=2025-01')).json();
  assert.equal(january.closing.snapshot.approved,0);
  assert.equal((await (await call('/search?q=Money_Builder',deputy)).json()).length,3);
  const {next}= (await pool.query(`SELECT (date_trunc('week',now() AT TIME ZONE timezone) + interval '7 days 10 hours')
    AT TIME ZONE timezone AS next FROM company`)).rows[0];
  await scheduleOperations(pool,String(owner),next);
  const digest=(await pool.query("SELECT data->>'text' AS text FROM outbox WHERE event_key LIKE 'week-personal:%'")).rows[0];
  assert.match(digest.text,/строек 1, начислено 250000 ₽, выплачено 100000 ₽/);
});

test('Фоновая очередь напоминает один раз и отправляет часовой дайджест',async t=>{
  const {call,pool,close}=await setup();t.after(close);
  const {calls,send}=transport();
  assert.equal((await call('/owner/operations',owner,'PUT',{reviewAfter:1,reviewMode:'hourly',weeklyDigest:false,normNotice:false})).status,200);
  await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Queue_Builder',weeklyNorm:1});
  const response=await call('/reports/complete',deputy,'POST',await form({
    requestId:randomUUID(),kind:'medium',account:'BANK-Q',cooldown:'20:15',
  },{start:'#a3f4db',end:'#201c7b'}));
  const {id}=await response.json();
  await pool.query("UPDATE reports SET submitted_at=now()-interval '2 hours' WHERE id=$1",[id]);
  await scheduleOperations(pool,String(owner));
  await scheduleOperations(pool,String(owner));
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM outbox WHERE kind='report_overdue'")).rows[0].n,1);
  for(let i=0;i<8 && await deliverNext(pool,send,botConfig);i++) {}
  assert.ok(calls.some(event=>String(event.data.text).includes('всё ещё ждёт проверки')));
  const waiting=(await pool.query("SELECT progress,delivered_at FROM outbox WHERE kind='review_alert'")).rows[0];
  assert.equal(waiting.progress.digest,true);assert.equal(waiting.delivered_at,null);
  await pool.query("UPDATE outbox SET available_at=now() WHERE kind='review_alert'");
  await deliverNext(pool,send,botConfig);
  assert.ok(calls.some(event=>String(event.data.text).includes('За час на проверку: 1')));
  const delivery=await (await call('/owner/delivery')).json();
  assert.ok(delivery.some((row:{kind:string;delivery_result:string})=>row.kind==='review_alert'&&row.delivery_result==='sent'));
});

test('Похожие пересохранённые скриншоты помечаются без запрета подачи отчёта',async t=>{
  const {call,close}=await setup();t.after(close);
  await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Pixel_Builder',weeklyNorm:2});
  const pixels=Buffer.from(Array.from({length:64*64},(_,i)=>(i%64*12+Math.floor(i/64)*7)%256));
  const input=()=>sharp(pixels,{raw:{width:64,height:64,channels:1}});
  const photos=[await input().png().toBuffer(),await input().resize(88,88).jpeg({quality:72}).toBuffer()];
  const ids:string[]=[];
  for(const [index,bytes] of photos.entries()) {
    const body=await form({requestId:randomUUID(),kind:'medium',account:'BANK-PIXEL',cooldown:'20:15'},
      {end:index?'#1188af':'#248128'});
    body.set('start',new Blob([new Uint8Array(bytes)],{type:index?'image/jpeg':'image/png'}),'start.'+(index?'jpg':'png'));
    const sent=await call('/reports/complete',deputy,'POST',body);
    assert.equal(sent.status,200);
    ids.push((await sent.json()).id);
  }
  const history=await (await call('/reports/'+ids[1]+'/history')).json();
  assert.ok(history.similar.some((match:{report_id:string;stage:string})=>match.report_id===ids[0]&&match.stage==='start'));
  assert.deepEqual((await (await call('/reports/'+ids[1]+'/history',deputy)).json()).similar,[]);
});

test('Настраиваемая анкета, пробный срок и приглашение с отзывом после вступления',async t=>{
  const {pool,call,close}=await setup();t.after(close);
  const {calls,send}=transport();
  await call('/owner/settings',owner,'PUT',{name:'BLACK CONSTRUCTION',timezone:'Europe/Moscow',groupId:'-1001111222',
    reportsTopic:13,paymentsTopic:14,statsTopic:15,statsHour:20});
  await call('/owner/operations',owner,'PUT',{oneUseInvite:true,trialDays:5,trialGoal:2,onboarding:'Памятка команды',
    standardApplicationQuestions:false,questions:['Ваш сервер?','?Как нашли нас?']});
  let updateId=700;
  const callback=(data:string)=>handleUpdate(pool,send,botConfig,{update_id:updateId++,callback_query:{data,id:String(updateId),
    from:{id:other},message:{chat:{id:other,type:'private'},message_id:updateId}}});
  const message=(text:string)=>handleUpdate(pool,send,botConfig,{update_id:updateId++,message:{from:{id:other},chat:{id:other,type:'private'},text}});
  await callback('apply');await message('New_Applicant');await message('Алтай');await callback('flow:skip');await callback('flow:confirm');
  const [application]=await (await call('/owner/applications')).json();
  assert.deepEqual(application.answers,[{question:'Ваш сервер?',answer:'Алтай'},{question:'Как нашли нас?',answer:'Пропущено'}]);
  assert.equal((await call('/owner/applications/'+application.id+'/note',owner,'PUT',{note:'Заметка владельца'})).status,200);
  assert.equal((await call('/owner/applications/'+application.id,owner,'POST',{accept:true})).status,200);
  for(let i=0;i<10&&await deliverNext(pool,send,botConfig);i++) {}
  assert.ok(calls.some(event=>event.method==='createChatInviteLink'&&event.data.member_limit===1));
  const acceptance=calls.find(event=>String(event.data.text).includes('Заявка принята!'));
  assert.match(JSON.stringify(acceptance),/Памятка команды.*oneUseTest/);
  await handleUpdate(pool,send,botConfig,{update_id:updateId++,chat_member:{chat:{id:-1001111222,type:'supergroup'},
    new_chat_member:{status:'member'},invite_link:{invite_link:'https://t.me/+oneUseTest'}}});
  assert.equal(calls.at(-1)?.method,'revokeChatInviteLink');
  const profile=(await (await call('/dashboard',other)).json()).profile;
  assert.equal(profile.trial_goal,2);
  assert.ok(profile.trial_until);
});


test('После одобрения бот отправляет сохранённое приглашение, если не может создать индивидуальное',async t=>{
  const {pool,call,close}=await setup();t.after(close);
  const groupInviteUrl='https://t.me/+FallbackInvite';
  const config={...botConfig,GROUP_INVITE_URL:'https://t.me/+EnvironmentInvite'};
  const settings={name:'BLACK CONSTRUCTION',timezone:'Europe/Moscow',groupId:'-1001111222',
    reportsTopic:13,paymentsTopic:14,statsTopic:15,statsHour:20};
  assert.equal((await call('/owner/operations',owner,'PUT',{oneUseInvite:true})).status,200);

  const attempts:string[]=[];
  const notices:{chat_id:string;reply_markup?:{inline_keyboard:{url:string}[][]}}[]=[];
  const send:TelegramCall=async(method,payload)=>{
    if(method==='createChatInviteLink') {
      attempts.push(method);
      throw new TelegramError(403,undefined,'Forbidden');
    }
    if(method==='sendMessage') notices.push(payload as typeof notices[number]);
    return undefined as never;
  };

  for(const [member,nickname,groupId,saved] of [
    [deputy,'Fallback_Builder',settings.groupId,groupInviteUrl],
    [other,'Groupless_Builder',null,groupInviteUrl],
    [40404,'No_Invite_Builder',settings.groupId,''],
  ] as const) {
    assert.equal((await call('/owner/settings',owner,'PUT',{...settings,groupId,groupInviteUrl:saved})).status,200);
    const application=randomUUID();
    await pool.query("INSERT INTO applications(id,telegram_id,nickname,experience,availability) VALUES($1,$2,$3,'Опыт','Доступность')",
      [application,String(member),nickname]);
    assert.equal((await call('/owner/applications/'+application,owner,'POST',{accept:true})).status,200);
    assert.equal(await deliverNext(pool,send,config),true);
  }
  assert.equal(attempts.length,2);
  assert.deepEqual(notices.map(row=>[row.chat_id,row.reply_markup?.inline_keyboard[0][0].url]),
    [[String(deputy),groupInviteUrl],[String(other),groupInviteUrl],['40404',undefined]]);
  const delivery=await pool.query("SELECT delivery_result FROM outbox WHERE kind='personal' ORDER BY id");
  assert.deepEqual(delivery.rows.map(row=>row.delivery_result),['sent','sent','invite_failed']);
});
