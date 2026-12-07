import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deliverNext, type TelegramCall } from '../server/bot.js';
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
