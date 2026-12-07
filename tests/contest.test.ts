import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { deliverNext, handleUpdate, type TelegramCall } from '../server/bot.js';
import { botConfig, deputy, form, other, owner, setup } from './helpers.js';

type Message = {
  chat_id:string|number;
  text:string;
  message_thread_id?:number;
  reply_markup?:{inline_keyboard:{text:string;callback_data?:string;url?:string;web_app?:{url:string}}[][]};
};

test('Бот запускает конкурс, отчёты дают баллы и открываются из уведомлений',async t=>{
  const {pool,call,close}=await setup();
  t.after(close);
  const events:{method:string;payload:Message}[]=[];
  const send:TelegramCall=async(method,payload)=>{
    events.push({method,payload:payload as Message});return undefined as never;
  };
  let update=2000;
  const command=(user:number,text:string)=>handleUpdate(pool,send,botConfig,{update_id:update++,message:{from:{id:user},chat:{id:user,type:'private'},text}});
  const press=(user:number,data:string)=>handleUpdate(pool,send,botConfig,{update_id:update++,callback_query:{id:String(update),from:{id:user},data,
    message:{chat:{id:user,type:'private'},message_id:update}}});
  const button=(label:string)=>events.filter(event=>event.method==='sendMessage'||event.method==='editMessageText').at(-1)
    ?.payload.reply_markup?.inline_keyboard.flat().find(item=>item.text===label)?.callback_data;
  const request=async(path:string,user=owner,method='GET',body?:object,status=200)=>{
    const response=await call(path,user,method,body);
    const json=await response.json();
    assert.equal(response.status,status,JSON.stringify(json));
    return json;
  };
  const drain=async(config=botConfig)=>{for(let i=0;i<60&&await deliverNext(pool,send,config);i++){}};
  const settings={name:'BLACK CONSTRUCTION',timezone:'Europe/Moscow',groupId:'-1001111222',reportsTopic:13,paymentsTopic:14,statsTopic:15,statsHour:20};
  const prizes={title:'Кубок строителей',intro:'Покажите лучшие стройки!',days:13,budget:10_000_000,prizes:[5_000_000,3_000_000,1_500_000]};
  await request('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Contest_Builder',weeklyNorm:5});
  await request('/owner/people/'+deputy,owner,'PUT',{reviewer:false,trialUntil:null,trialGoal:1,brigade:'Север',availability:''});
  await request('/owner/settings',owner,'PUT',settings);
  await request('/owner/contest-settings',deputy,'PUT',prizes,403);
  await request('/owner/contest-settings',owner,'PUT',{...prizes,budget:5_000_000},400);
  await request('/owner/contest-settings',owner,'PUT',prizes);
  assert.equal((await request('/contest')).contest,null);
  await request('/contest',other,'GET',undefined,403);

  const finish=(kind:string,start:string,end:string)=>form({requestId:randomUUID(),kind,account:'BANK-77',cooldown:'15:10'},{start,end});
  const old=await request('/reports/complete',deputy,'POST',await finish('high','#662201','#227701'));
  await command(owner,'/конкурс');
  const start=button('Запустить по настройкам · 13 дн.')!;
  assert.ok(start);
  await press(deputy,start);
  assert.match(events.at(-1)!.payload.text,/управляет владелец/);
  await press(owner,start);
  await press(owner,start);
  const active=(await request('/contest')).contest;
  assert.equal(active.active,true);
  assert.equal(await pool.query('SELECT id FROM contests').then(r=>r.rowCount),1);
  assert.equal(new Date(active.ends_at).getTime()-new Date(active.starts_at).getTime(),13*86400000);
  assert.deepEqual(active.settings,prizes);
  await drain();
  const announcement=events.find(e=>e.payload.message_thread_id===15 && e.payload.text?.includes('КУБОК СТРОИТЕЛЕЙ'));
  assert.match(announcement?.payload.text ?? '',/Покажите лучшие стройки!.*Продолжительность: 13.*10\s000\s000 ₽.*1\s500\s000 ₽.*\/time/s);
  await request('/owner/contest-settings',owner,'PUT',{...prizes,budget:5_000_000,prizes:[3_000_000,2_000_000,0]});
  assert.equal((await request('/contest')).contest.settings.budget,10_000_000);

  const medium=await request('/reports/complete',deputy,'POST',await finish('medium','#118844','#493711'));
  const high=await request('/reports/complete',deputy,'POST',await finish('high','#277599','#bc2243'));
  const pending=await request('/contest',deputy);
  assert.equal(pending.pending,2);
  assert.deepEqual(pending.standings,[]);
  await drain();
  const alert=events.find(e=>e.payload.chat_id===String(owner) && e.payload.reply_markup?.inline_keyboard[0][0].web_app?.url.includes('report='+medium.id));
  assert.match(alert?.payload.text ?? '',/Отчёт на проверке/);
  assert.ok(events.some(event=>event.payload.reply_markup?.inline_keyboard.flat().some(item=>item.callback_data===`c:${high.id}:1`)));
  assert.equal((await request('/reports/'+medium.id,deputy)).id,medium.id);
  await request('/owner/team',owner,'POST',{telegramId:String(other),nickname:'Second_Builder',weeklyNorm:5});
  await request('/reports/'+medium.id,other,'GET',undefined,404);
  const noTime=await request('/reports/complete',other,'POST',await finish('high','#741242','#579213'));
  await request('/reports/'+noTime.id+'/review',owner,'POST',{version:1,decision:'approved'});
  assert.deepEqual((await request('/contest')).standings,[]);
  const tiedMedium=await request('/reports/complete',other,'POST',await finish('medium','#be593a','#365282'));
  const tiedHigh=await request('/reports/complete',other,'POST',await finish('high','#3275aa','#836bae'));
  await request('/reports/'+medium.id+'/review',owner,'POST',{version:1,decision:'revision',note:'Добавьте данные'});
  await drain();
  const revision=events.find(e=>e.payload.chat_id===String(deputy) && e.payload.reply_markup?.inline_keyboard[0][0].text==='Открыть доработку');
  assert.match(revision?.payload.reply_markup?.inline_keyboard[0][0].web_app?.url ?? '',new RegExp(medium.id));

  await request('/reports/'+tiedMedium.id+'/review',owner,'POST',{version:1,decision:'approved',contestVerified:true});
  assert.deepEqual((await request('/contest',deputy)).personal,{points:0,place:null,prize:0,next:{place:1,gap:1}});
  await command(deputy,'/конкурс');
  assert.match(events.at(-1)?.payload.text??'',/Ваши баллы: 0[\s\S]*До равенства с 1-м местом: 1 б\./);

  await press(owner,'contest:confirm');
  await press(owner,button('Подтвердить завершение')!);
  assert.equal((await request('/contest')).contest.active,false);
  await request('/reports/'+medium.id+'/complete',deputy,'POST',await form({requestId:randomUUID(),version:'1',kind:'medium',account:'BANK-77',cooldown:'15:40'}));
  await request('/reports/'+old.id+'/review',owner,'POST',{version:1,decision:'approved'});
  await handleUpdate(pool,send,botConfig,{update_id:update++,callback_query:{id:'contest-review',from:{id:owner},data:`c:${high.id}:1`,
    message:{chat:{id:Number(settings.groupId),type:'supergroup'},message_id:update}}});
  for (const [id,version] of [[medium.id,2],[tiedHigh.id,1]]) {
    await request('/reports/'+id+'/review',owner,'POST',{version,decision:'approved',contestVerified:true});
  }
  await request('/reports/'+high.id+'/review',owner,'POST',{version:1,decision:'approved',contestVerified:true});
  assert.deepEqual((await request('/contest',deputy)).standings,[
    {nickname:'Contest_Builder',mine:true,medium:1,high:1,points:3,place:1,prize:4_000_000},
    {nickname:'Second_Builder',mine:false,medium:1,high:1,points:3,place:1,prize:4_000_000},
  ]);
  await request('/reports/'+high.id+'/undo',owner,'POST',{version:1,note:'Проверить заново'});
  assert.equal((await request('/contest',deputy)).standings.find((row:{mine:boolean})=>row.mine).points,1);
  assert.equal((await request('/owner/contest/'+active.id+'/publish',owner,'POST',undefined,409)).error,'Сначала проверьте оставшиеся отчёты конкурса.');
  await request('/reports/'+high.id+'/review',owner,'POST',{version:2,decision:'rejected',note:'Не прошло проверку'});
  await request('/owner/contest/'+active.id+'/publish',owner,'POST');
  const finalized=await request('/contest?id='+active.id,deputy);
  assert.ok(finalized.contest.finalized_at);
  assert.deepEqual(finalized.personal,{points:1,place:2,prize:3_000_000,next:null});
  assert.deepEqual(finalized.brigades,[{name:'Север',points:1}]);
  await drain();
  assert.ok(events.some(e=>e.payload.message_thread_id===15 && e.payload.text?.includes('Итоги конкурса')));
  await command(owner,'/contest');
  await press(owner,button('На 3 дня')!);
  await press(owner,start);
  await press(owner,'contest:finish:'+active.id);
  assert.equal((await request('/contest')).contest.active,true);
  assert.equal((await request('/contest?id='+active.id)).standings[1].prize,3_000_000);
});

test('Владелец меняет приглашение, ссылка приходит только одобренному заместителю',async t=>{
  const {pool,call,close}=await setup();
  t.after(close);
  const seen:Message[]=[];
  const send:TelegramCall=async(method,payload)=>{if(method==='sendMessage')seen.push(payload as Message);return undefined as never;};
  const configured='https://t.me/+ConfiguredToken';
  const replacement='https://t.me/+ReplacementToken';
  const config={...botConfig,GROUP_INVITE_URL:configured};
  const settings={name:'BLACK CONSTRUCTION',timezone:'Europe/Moscow',groupId:null,reportsTopic:null,paymentsTopic:null,statsTopic:null,statsHour:20};
  assert.equal((await call('/owner/settings',owner,'PUT',{...settings,groupInviteUrl:'https://t.me.example.org/+NotTelegram'})).status,400);
  for (const [telegramId,nickname,accept,url] of [[deputy,'Accepted_Builder',true,undefined],
    [other,'Another_Builder',true,replacement],[40404,'Rejected_Builder',false,replacement],[50505,'No_Invite',true,'']] as const) {
    if(url!==undefined) assert.equal((await call('/owner/settings',owner,'PUT',{...settings,groupInviteUrl:url})).status,200);
    const id=randomUUID();
    await pool.query("INSERT INTO applications(id,telegram_id,nickname,experience,availability) VALUES($1,$2,$3,'Опыт','Доступность')",[id,String(telegramId),nickname]);
    assert.equal((await call('/owner/applications/'+id,owner,'POST',{accept})).status,200);
    await deliverNext(pool,send,config);
  }
  assert.deepEqual(seen.map(message=>[message.chat_id,message.reply_markup?.inline_keyboard[0][0].url]),
    [[String(deputy),configured],[String(other),replacement],['40404',undefined],['50505',undefined]]);
  assert.equal((await call('/owner/settings',deputy)).status,403);
  assert.doesNotMatch(JSON.stringify(await (await call('/dashboard',deputy)).json()),/ReplacementToken/);
  assert.doesNotMatch(JSON.stringify(await (await call('/owner/audit')).json()),/ReplacementToken/);
  assert.equal((await (await call('/owner/settings')).json()).group_invite_url,'');
});
