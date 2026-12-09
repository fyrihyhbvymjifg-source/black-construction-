import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { deliverNext, handleUpdate, TelegramError, type TelegramCall } from '../server/bot.js';
import { botConfig, deputy, form, other, owner, setup } from './helpers.js';

test('Рассылка проверяет получателя, сохраняет личные ответы и повторяет только ошибки',async t=>{
  const {call,close,pool}=await setup();t.after(close);
  for(const [member,nickname] of [[deputy,'First_Builder'],[other,'Second_Builder']]) {
    assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(member),nickname,weeklyNorm:2})).status,200);
  }
  const id=randomUUID();
  const draft=new FormData();
  draft.set('settings',JSON.stringify({text:'Кто сможет помочь?',members:null,options:['Да','Нет'],confirmRead:true,allowReply:true,
    multiple:true,priority:false,scheduledAt:null,closesAt:null}));
  assert.equal((await call('/owner/broadcasts/'+id,deputy,'PUT',draft)).status,403);
  const created=await call('/owner/broadcasts/'+id,owner,'PUT',draft);
  assert.equal(created.status,200,await created.text());
  let sentMessage=1000;
  let fail=true;
  const events:{method:string;payload:Record<string,unknown>}[]=[];
  const send:TelegramCall=async(method,payload)=>{
    if(!(payload instanceof FormData)) {
      if(method==='sendMessage'&&String(payload.chat_id)===String(other)&&fail) throw new TelegramError(403);
      events.push({method,payload});
    }
    return {message_id:++sentMessage} as never;
  };
  async function drain() {
    await pool.query("UPDATE outbox SET available_at=now() WHERE kind LIKE 'broadcast_%'");
    for(let i=0;i<20&&await deliverNext(pool,send,botConfig);i++) {}
  }
  const action=(operation:string,body={})=>call('/owner/broadcasts/'+id+'/'+operation,owner,'POST',body);
  assert.equal((await action('preview')).status,200);
  await drain();
  assert.equal(events.at(-1)?.payload.chat_id,String(owner));
  for(let i=0;i<2;i++) {
    const launch=await action('send');
    assert.equal(launch.status,200,await launch.text());
  }
  await drain();
  const read=async()=>await (await call('/owner/broadcasts/'+id)).json();
  const deliveries=(await read()).recipients;
  assert.equal(deliveries.length,2);
  assert.equal(deliveries.find((row:{deputy_id:string})=>row.deputy_id===String(other)).failure,'Личный чат недоступен');
  let updateId=3000;
  const press=(user:number,choice:string,sequence=++updateId)=>handleUpdate(pool,send,botConfig,{
    update_id:sequence,callback_query:{id:String(sequence),from:{id:user},data:'bc:'+id+':'+choice,
      message:{chat:{id:user,type:'private'},message_id:15}},
  });
  await press(deputy,'a');
  assert.equal((await (await action('remind')).json()).count,0);
  fail=false;
  assert.equal((await action('retry')).status,200);
  await drain();
  assert.equal(events.filter(event=>event.method==='sendMessage'&&event.payload.text==='Кто сможет помочь?').length,2);
  await press(other,'v1');
  assert.equal((await (await action('remind')).json()).count,1);
  assert.equal((await (await action('remind')).json()).count,0);
  await drain();
  assert.deepEqual(events.filter(event=>String(event.payload.text??'').startsWith('🔔 Напоминание'))
    .map(event=>event.payload.chat_id),[String(other)]);
  const clickId=++updateId;
  await press(deputy,'v0',clickId);await press(deputy,'v0',clickId);
  await press(deputy,'a');
  await press(deputy,'r');
  const prompt=(await read()).recipients.find((row:{deputy_id:string})=>row.deputy_id===String(deputy)).prompted_message;
  await handleUpdate(pool,send,botConfig,{update_id:++updateId,message:{message_id:55,from:{id:deputy},
    chat:{id:deputy,type:'private'},reply_to_message:{message_id:Number(prompt)},text:'Смогу к 21:00'}});
  const result=await read();
  assert.deepEqual(result.recipients.find((row:{deputy_id:string})=>row.deputy_id===String(deputy)).votes,[0]);
  assert.equal(result.replies[0].body,'Смогу к 21:00');
  await handleUpdate(pool,send,botConfig,{update_id:++updateId,message:{message_id:56,from:{id:deputy},
    chat:{id:deputy,type:'private'},reply_to_message:{message_id:Number(prompt)},caption:'Скриншот',
    photo:[{file_id:'broadcast-photo',file_unique_id:'broadcast-unique'}]}});
  assert.ok((await read()).replies.some((row:{body:string;has_photo:boolean})=>row.body==='Скриншот'&&row.has_photo));
  const sent=await action('reply',{deputy:String(deputy),text:'Подходит, жду!'});
  assert.equal(sent.status,200,await sent.text());
  await drain();
  assert.equal(events.find(event=>String(event.payload.text).includes('Подходит, жду!'))?.payload.chat_id,String(deputy));
  assert.equal((await call('/owner/broadcasts/'+id,other)).status,403);
});

test('Исправление фото редактирует сообщение существующего альбома',async t=>{
  const {call,close,pool}=await setup();t.after(close);
  assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Media_Builder',weeklyNorm:2})).status,200);
  await pool.query("UPDATE company SET group_id='-1001234000',reports_topic=3,payments_topic=4");
  const fields={requestId:randomUUID(),kind:'medium',account:'BANK-333',cooldown:'18:30'};
  const created=await call('/reports/complete',deputy,'POST',await form(fields,{start:'#8b3120',end:'#293388'}));
  assert.equal(created.status,200);
  const {id}=await created.json();
  const events:{method:string;payload:FormData|Record<string,unknown>}[]=[];
  let missingCard=false;
  const send:TelegramCall=async(method,payload)=>{
    events.push({method,payload});
    if(method==='sendMediaGroup') return [{message_id:10},{message_id:11}] as never;
    if(method==='editMessageText'&&missingCard) throw new TelegramError(400,undefined,'Bad Request: message to edit not found');
    return {message_id:12} as never;
  };
  for(let i=0;i<10&&await deliverNext(pool,send,botConfig);i++) {}
  const changed=await call('/reports/'+id+'/complete',deputy,'POST',
    await form({...fields,requestId:randomUUID(),version:'1'},{end:'#f02693'}));
  assert.equal(changed.status,200,await changed.text());
  for(let i=0;i<10&&await deliverNext(pool,send,botConfig);i++) {}
  assert.equal(events.filter(event=>event.method==='sendMediaGroup').length,1);
  const edits=events.filter(event=>event.method==='editMessageMedia');
  assert.equal(edits.length,1);
  assert.equal((edits[0].payload as FormData).get('message_id'),'11');
  assert.ok(events.some(event=>event.method==='editMessageText'&&!(event.payload instanceof FormData)
    &&String(event.payload.text).includes('Изменён · версия 2')));
  await pool.query('UPDATE reports SET telegram_photos=NULL WHERE id=$1',[id]);
  missingCard=true;
  const legacy=await call('/reports/'+id+'/complete',deputy,'POST',
    await form({...fields,requestId:randomUUID(),version:'2'},{end:'#26a791'}));
  assert.equal(legacy.status,200,await legacy.text());
  for(let i=0;i<10&&await deliverNext(pool,send,botConfig);i++) {}
  assert.equal(events.filter(event=>event.method==='sendMediaGroup').length,1);
  assert.ok(events.some(event=>event.method==='sendMessage'&&!(event.payload instanceof FormData)
    &&String(event.payload.text).includes('Актуальные скриншоты доступны в кабинете.')));
});
