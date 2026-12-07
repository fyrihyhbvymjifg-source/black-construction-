import test from 'node:test';
import assert from 'node:assert/strict';
import { botConfig,setup,owner,deputy} from './helpers.js';
import {ensureTopics} from '../server/topics.js';
import {deliverNext,handleUpdate,TelegramError,type TelegramCall} from '../server/bot.js';

test('Темы создаются один раз, сводки не уходят в General даже при ошибке прав',async t=>{
  const app=await setup();t.after(app.close);const {pool}=app;
  await pool.query("UPDATE company SET group_id='-100999',reports_topic=3");
  const calls:{method:string;payload:any}[]=[];
  const send:TelegramCall=async(method,payload)=>{calls.push({method,payload});if(method==='getChat')return {is_forum:true} as never;if(method==='createForumTopic')return {message_thread_id:100+calls.length} as never;return {message_id:500} as never;};
  await Promise.all([ensureTopics(pool,send,String(owner)),ensureTopics(pool,send,String(owner))]);
  assert.equal(calls.filter(c=>c.method==='createForumTopic').length,2);
  const settings=(await pool.query('SELECT * FROM company')).rows[0];assert.equal(settings.reports_topic,3);assert.ok(settings.payments_topic>1);assert.ok(settings.stats_topic>1);
  await pool.query(`INSERT INTO outbox(event_key,kind,data) VALUES('teststats','stats',$1)`,[{day:'2026-12-07',days:1,timezone:'Europe/Moscow'}]);
  await deliverNext(pool,send,botConfig);
  const summary=calls.find(c=>c.method==='sendMessage');assert.equal(summary?.payload.message_thread_id,settings.stats_topic);assert.match(summary?.payload.text,/Аренда: 0.*Чистая прибыль: 0/s);
  await pool.query('UPDATE company SET stats_topic=NULL');
  await pool.query(`INSERT INTO outbox(event_key,kind,data) VALUES('failedstats','stats',$1)`,[{day:'2026-12-08',days:1,timezone:'Europe/Moscow'}]);
  const fail:TelegramCall=async(method,payload)=>{if(method==='createForumTopic')throw new TelegramError(403);return send(method,payload);};
  const before=calls.filter(c=>c.method==='sendMessage').length;await deliverNext(pool,fail,botConfig);
  assert.equal(calls.filter(c=>c.method==='sendMessage').length,before);
  assert.equal((await pool.query("SELECT delivered_at FROM outbox WHERE event_key='failedstats'")).rows[0].delivered_at,null);
  await ensureTopics(pool,send);await pool.query("UPDATE outbox SET available_at=now() WHERE event_key='failedstats'");await deliverNext(pool,send,botConfig);
  assert.ok(calls.filter(c=>c.method==='sendMessage').every(c=>c.payload.message_thread_id>1));
  const denied=await app.call('/owner/topics',deputy,'POST',{});assert.equal(denied.status,403);
});

test('Команда /чаты создаёт недостающие темы и заменяет удалённую тему один раз',async t=>{
  const app=await setup();
  t.after(app.close);
  const {pool}=app;
  await pool.query("UPDATE company SET group_id='-100999',reports_topic=3,payments_topic=8");
  const calls:{method:string;payload:Record<string,unknown>}[]=[];
  let topic=20;
  const send:TelegramCall=async(method,payload)=>{
    const body=payload as Record<string,unknown>;
    calls.push({method,payload:body});
    if(method==='sendChatAction' && body.message_thread_id===8) throw new TelegramError(400,undefined,'Bad Request: message thread not found');
    if(method==='sendChatAction' && body.message_thread_id===3) throw new TelegramError(403);
    if(method==='getChat') return {is_forum:true} as never;
    if(method==='createForumTopic') return {message_thread_id:++topic} as never;
    return {message_id:600} as never;
  };
  const command=(update_id:number,text:string)=>handleUpdate(pool,send,botConfig,{update_id,
    message:{from:{id:owner},chat:{id:owner,type:'private'},text}});
  await command(4001,'/чаты');
  const config=(await pool.query('SELECT reports_topic,payments_topic,stats_topic FROM company')).rows[0];
  assert.deepEqual(config,{reports_topic:3,payments_topic:21,stats_topic:22});
  assert.match(String(calls.at(-1)?.payload.text),/Отчёты · ID сохранён.*Выплаты · создана.*Сводки · создана/s);
  await command(4002,'/chats');
  assert.equal(calls.filter(call=>call.method==='createForumTopic').length,2);
  assert.match(String(calls.at(-1)?.payload.text),/Выплаты · уже подключена.*Сводки · уже подключена/s);
});

test('Новичок получает приветствие и помощь без доступа к финансам',async t=>{
  const app=await setup();t.after(app.close);const messages:any[]=[];
  const send:TelegramCall=async(_method,payload)=>{messages.push(payload);return {message_id:123} as never;};
  const config={OWNER_ID:String(owner),PUBLIC_URL:'https://example.com'};
  await handleUpdate(app.pool,send,config,{update_id:3001,message:{from:{id:deputy},chat:{id:deputy,type:'private'},text:'/start'}});
  assert.match(JSON.stringify(messages.at(-1)),/Как это работает/);
  await handleUpdate(app.pool,send,config,{update_id:3002,callback_query:{id:'help',from:{id:deputy},data:'guide:pay',message:{message_id:123,chat:{id:deputy,type:'private'}}}});
  assert.match(messages.at(-1).text,/450 000/);assert.match(messages.at(-1).text,/Аренду оплачивает владелец/);
  assert.equal((await app.call('/dashboard',deputy)).status,403);
});
