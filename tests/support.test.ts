import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deliverNext, type TelegramCall } from '../server/bot.js';
import { migrate } from '../server/domain.js';
import { botConfig, deputy, form, other, owner, setup } from './helpers.js';

test('Обращение сохраняется со скриншотом, доступно владельцу и уведомляет его один раз',async t=>{
  const {call,pool,close}=await setup();
  t.after(close);
  for(const [member,nickname] of [[deputy,'Support_Builder'],[other,'Other_Builder']]) {
    assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(member),nickname,weeklyNorm:2})).status,200);
  }
  const requestId=randomUUID();
  const ticket={requestId,description:'Пустой экран после открытия отчёта.',screen:'reports',appVersion:'1.0.0 · test'};
  for(let attempt=0;attempt<2;attempt++) {
    const response=await call('/support',deputy,'POST',await form(ticket,{screenshot:'#17cc9b'}));
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{id:requestId});
  }
  assert.equal((await call('/support',deputy,'POST',{...ticket,description:'Другое описание'})).status,409);
  assert.equal((await call('/owner/support/'+requestId,other)).status,403);
  assert.equal((await call('/owner/support/'+requestId+'/screenshot',deputy)).status,403);
  const inbox=await (await call('/owner/support')).json();
  assert.equal(inbox.rows.length,1);
  assert.deepEqual([inbox.rows[0].description,inbox.rows[0].screen,inbox.rows[0].app_version,inbox.rows[0].has_screenshot],
    [ticket.description,ticket.screen,ticket.appVersion,true]);
  const screenshot=await call('/owner/support/'+requestId+'/screenshot');
  assert.equal(screenshot.headers.get('content-type'),'image/jpeg');
  assert.equal(screenshot.headers.get('cache-control'),'no-store');
  assert.ok((await screenshot.arrayBuffer()).byteLength>0);

  const events:{method:string;payload:unknown}[]=[];
  const send:TelegramCall=async(method,payload)=>{events.push({method,payload});return undefined as never;};
  await deliverNext(pool,send,botConfig);
  assert.equal(await deliverNext(pool,send,botConfig),false);
  assert.equal(events.length,1);
  const notification=events[0].payload as {chat_id:string;reply_markup:{inline_keyboard:{web_app:{url:string}}[][]}};
  assert.equal(notification.chat_id,String(owner));
  const link=new URL(notification.reply_markup.inline_keyboard[0][0].web_app.url);
  assert.equal(link.searchParams.get('view'),'support');
  assert.equal(link.searchParams.get('ticket'),requestId);

  assert.equal((await call('/owner/support/'+requestId,owner,'PATCH',{closed:true})).status,200);
  const archive=await (await call('/owner/support?status=closed')).json();
  assert.equal(archive.rows[0].id,requestId);
  assert.equal((await call('/owner/support/'+requestId,owner,'PATCH',{closed:false})).status,200);
  assert.equal((await (await call('/owner/support')).json()).rows[0].id,requestId);
});

test('Спор о переводе доступен только получателю и сохраняет подтверждение для владельца',async t=>{
  const {call,pool,close}=await setup();
  t.after(close);
  for(const [member,nickname] of [[deputy,'Pay_Builder'],[other,'Other_Builder']]) {
    assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(member),nickname,weeklyNorm:2})).status,200);
  }
  const created=await call('/reports/complete',deputy,'POST',await form({
    requestId:randomUUID(),kind:'medium',account:'BANK-787',cooldown:'14:30',
  },{start:'#397694',end:'#6d291e'}));
  assert.equal(created.status,200);
  const {id:report}=await created.json();
  assert.equal((await call('/reports/'+report+'/review',owner,'POST',{version:1,decision:'approved'})).status,200);
  const sent=await call('/transfers',owner,'POST',await form({
    requestId:randomUUID(),deputy:String(deputy),ids:report,amount:'1000',confirmed:'true',
  },{proof:'#37385d'}));
  assert.equal(sent.status,200);
  const {id:transferId}=await sent.json();
  assert.equal((await call('/payouts/'+report+'/pay',owner,'POST',{})).status,200);
  const direct=await (await call('/transfers/'+report,deputy)).json();
  assert.equal(direct.amount,'249000');
  await pool.query('DELETE FROM transfer_items WHERE transfer_id=$1',[report]);
  await pool.query('DELETE FROM transfers WHERE id=$1',[report]);
  await migrate(pool);
  await migrate(pool);
  const restored=await (await call('/transfers/'+report,deputy)).json();
  assert.equal(restored.amount,direct.amount);
  assert.equal(restored.account,direct.account);
  assert.equal((await (await call('/transfers',deputy)).json()).length,2);

  const ticket={transferId,description:'Проверил игровой счёт, перевод не поступил.',screen:'payments',appVersion:'test'};
  const trySend=(user:number,requestId=randomUUID())=>call('/support',user,'POST',{...ticket,requestId});
  assert.equal((await trySend(other)).status,404);
  assert.equal((await trySend(owner)).status,403);
  const requestId=randomUUID();
  const results=await Promise.all([trySend(deputy,requestId),trySend(deputy)]);
  assert.ok(results.every(response=>response.status===200));
  const [first,duplicate]=await Promise.all(results.map(response=>response.json()));
  assert.equal(first.id,duplicate.id);
  const detail=await (await call('/owner/support/'+first.id)).json();
  assert.deepEqual(detail.transfer,{
    id:transferId,amount:'1000',account:'BANK-787',created_at:detail.transfer.created_at,has_proof:true,
  });
  assert.equal((await call('/transfers/'+transferId+'/proof',other)).status,404);
  assert.ok((await (await call('/transfers/'+transferId+'/proof',owner)).arrayBuffer()).byteLength>0);
  const transfer=await (await call('/transfers/'+transferId,deputy)).json();
  assert.equal(transfer.dispute_id,first.id);
  assert.equal(transfer.dispute_closed_at,null);

  const notices:{chat_id:string;text:string;reply_markup?:{inline_keyboard:{web_app:{url:string}}[][]}}[]=[];
  const send:TelegramCall=async(method,payload)=>{
    if(method==='sendMessage')notices.push(payload as typeof notices[number]);
    return undefined as never;
  };
  for(let i=0;i<30&&await deliverNext(pool,send,botConfig);i++) {}
  const received=notices.find(row=>row.chat_id===String(deputy)&&row.text?.includes('Перевод подтверждён:'));
  assert.ok(received?.reply_markup);
  const disputeLink=new URL(received.reply_markup.inline_keyboard[0][0].web_app.url);
  assert.equal(disputeLink.searchParams.get('transfer'),transferId);
  assert.equal(disputeLink.searchParams.get('dispute'),'1');
  const disputes=notices.filter(row=>row.text?.includes('не получил перевод'));
  assert.equal(disputes.length,1);
  assert.equal(disputes[0].chat_id,String(owner));
  assert.match(disputes[0].text,/1\s000 ₽[\s\S]*BANK-787[\s\S]*Скриншот/);
  const next=await call('/reports/complete',deputy,'POST',await form({
    requestId:randomUUID(),kind:'medium',account:'BANK-788',cooldown:'14:30',
  },{start:'#bd5817',end:'#4e2eb4'}));
  assert.equal(next.status,200);
  const {id:concurrentReport}=await next.json();
  assert.equal((await call('/reports/'+concurrentReport+'/review',owner,'POST',{version:1,decision:'approved'})).status,200);
  assert.equal((await call('/payouts/'+concurrentReport+'/authorize',owner,'POST',{})).status,200);
  const [whole,part]=await Promise.all([
    call('/payouts/'+concurrentReport+'/pay',owner,'POST',{}),
    call('/transfers',owner,'POST',await form({
      requestId:randomUUID(),deputy:String(deputy),ids:concurrentReport,amount:'1000',confirmed:'true',
    })),
  ]);
  assert.equal(whole.status,200);
  assert.ok([200,409].includes(part.status));
  const sum=await pool.query('SELECT sum(amount)::text AS total FROM transfer_items WHERE report_id=$1',[concurrentReport]);
  assert.equal(sum.rows[0].total,'250000');
});
