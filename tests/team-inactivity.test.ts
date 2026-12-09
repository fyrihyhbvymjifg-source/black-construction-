import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { deliverNext, type TelegramCall } from '../server/bot.js';
import { scheduleOperations } from '../server/operations.js';
import { botConfig, deputy, form, other, owner, setup } from './helpers.js';

test('Неактивность исключает отпуск и новичков, а напоминания проверяются перед отправкой',async t=>{
  const {call,close,pool}=await setup();t.after(close);
  const recent=40404,soonActive=50505;
  for(const [member,nickname] of [[deputy,'Old_Builder'],[other,'Away_Builder'],[recent,'New_Builder'],[soonActive,'Active_Soon']]) {
    assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(member),nickname,weeklyNorm:2})).status,200);
  }
  await pool.query("UPDATE deputies SET created_at=now()-interval '12 days' WHERE telegram_id<>$1",[String(recent)]);
  await pool.query(`INSERT INTO leaves(deputy_id,starts_on,ends_on,note)
    SELECT $1,(now() AT TIME ZONE timezone)::date-2,(now() AT TIME ZONE timezone)::date+2,'Отпуск' FROM company`,[String(other)]);
  type Entry={telegram_id:string;reminder_status:string|null};
  const dashboard=async()=>await (await call('/owner/team-inactivity')).json() as {members:Entry[];settings:{enabled:boolean}};
  assert.equal((await call('/owner/team-inactivity',deputy)).status,403);
  assert.deepEqual((await dashboard()).members.map(row=>row.telegram_id).sort(),[String(deputy),String(soonActive)]);
  await scheduleOperations(pool,String(owner));
  assert.equal((await pool.query("SELECT 1 FROM outbox WHERE kind='team_inactivity'")).rowCount,0);
  const path='/owner/team-inactivity/'+deputy+'/remind';
  assert.equal((await call(path,deputy,'POST',{})).status,403);
  const manual=await Promise.all([call(path,owner,'POST',{}),call(path,owner,'POST',{})]);
  assert.deepEqual(manual.map(response=>response.status).sort(),[200,409]);
  await call('/owner/team-inactivity',owner,'PUT',{days:7,hour:0,enabled:true});
  await call('/owner/operations',owner,'PUT',{quietFrom:3,quietTo:3,weeklyDigest:false,normNotice:false});
  assert.equal((await dashboard()).settings.enabled,true);
  await scheduleOperations(pool,String(owner));
  await scheduleOperations(pool,String(owner));
  assert.equal((await pool.query("SELECT 1 FROM outbox WHERE kind='team_inactivity'")).rowCount,2);

  const report=await call('/reports/complete',soonActive,'POST',await form({
    requestId:randomUUID(),kind:'medium',account:'BANK-55',cooldown:'18:30',
  },{start:'#a43b25',end:'#216b4b'}));
  assert.equal(report.status,200,await report.clone().text());
  const notices:{chat_id:unknown;text:unknown;reply_markup:unknown}[]=[];
  const send:TelegramCall=async(method,payload)=>{
    if(method==='sendMessage'&&!(payload instanceof FormData)&&String(payload.text).includes('Давно не было отчётов')) {
      notices.push({chat_id:payload.chat_id,text:payload.text,reply_markup:payload.reply_markup});
    }
    return {message_id:123} as never;
  };
  for(let i=0;i<15&&await deliverNext(pool,send,botConfig);i++) {}
  assert.deepEqual(notices.map(row=>row.chat_id),[String(deputy)]);
  assert.match(JSON.stringify(notices[0].reply_markup),/flow=construction/);
  assert.deepEqual((await dashboard()).members.map(row=>[row.telegram_id,row.reminder_status]),[[String(deputy),'sent']]);
  assert.equal((await call('/owner/team/'+deputy,owner,'DELETE')).status,200);
  assert.deepEqual((await dashboard()).members,[]);
});
