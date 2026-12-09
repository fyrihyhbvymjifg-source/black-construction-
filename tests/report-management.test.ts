import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { botConfig, deputy, form, other, owner, setup } from './helpers.js';
import { handleUpdate, type TelegramCall } from '../server/bot.js';

test('Тариф подачи, отложенная очередь, дневная прибыль, журнал и CSV сходятся',async t=>{
  const {call,close,pool}=await setup();
  t.after(close);
  for(const [member,nickname] of [[deputy,'Profit_Builder'],[other,'Second_Builder']]) {
    assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(member),nickname,weeklyNorm:2})).status,200);
  }
  async function submit(member:number,colours:[string,string]) {
    const response=await call('/reports/complete',member,'POST',await form({
      requestId:randomUUID(),kind:'medium',account:'BANK-322',cooldown:'18:30',
    },{start:colours[0],end:colours[1]}));
    assert.equal(response.status,200);
    return (await response.json()).id as string;
  }
  const first=await submit(deputy,['#8b3912','#3f81c4']);
  const second=await submit(other,['#446633','#703a54']);
  const {day,month}= (await pool.query(`SELECT (now() AT TIME ZONE timezone)::date::text AS day,
    to_char(now() AT TIME ZONE timezone,'YYYY-MM') AS month FROM company`)).rows[0];
  const tariff={high:{revenue:1000000,rent:150000,premium:450000},medium:{revenue:500000,rent:80000,premium:300000}};
  assert.equal((await call('/owner/tariffs',owner,'PUT',{startsOn:day,rates:tariff})).status,200);
  assert.equal((await call('/reports/'+first+'/amounts',other)).status,404);
  assert.equal((await call('/reports/'+first+'/defer',deputy,'POST',{version:1})).status,403);
  const defer=await call('/reports/'+first+'/defer',owner,'POST',{version:1});
  assert.equal(defer.status,200);
  assert.ok(new Date((await defer.json()).until).getTime()>Date.now());
  const group=-1001234000;
  await pool.query('UPDATE company SET group_id=$1',[String(group)]);
  let callbackAnswer='';
  const send:TelegramCall=async(method,payload)=>{
    if(method==='answerCallbackQuery'&&!(payload instanceof FormData)) callbackAnswer=String(payload.text);
    return undefined as never;
  };
  await handleUpdate(pool,send,botConfig,{update_id:1000,callback_query:{id:'defer',from:{id:owner},
    data:'d:'+first+':1',message:{chat:{id:group,type:'supergroup'},message_id:7}}});
  assert.match(callbackAnswer,/Отчёт отложен/);
  assert.equal((await pool.query("SELECT count(*) FROM outbox WHERE kind='report_overdue' AND data->>'id'=$1",[first])).rows[0].count,'1');
  await pool.query('UPDATE company SET group_id=NULL');
  const ready=await (await call('/dashboard?filter=submitted')).json();
  assert.deepEqual(ready.reports.map((report:{id:string})=>report.id),[second]);
  const archived=await (await call('/dashboard?filter=submitted&queue=deferred&month='+month+'&deputy='+deputy)).json();
  assert.equal(archived.reports[0].id,first);
  await pool.query("UPDATE reports SET review_after=now()-interval '1 minute' WHERE id=$1",[first]);
  assert.equal((await (await call('/dashboard?filter=submitted')).json()).reports[0].id,first);

  assert.equal((await call('/reports/'+first+'/review',owner,'POST',{version:1,decision:'approved'})).status,200);
  assert.equal((await call('/reports/'+second+'/review',owner,'POST',
    {version:1,decision:'revision',note:'Плохо виден /time'})).status,200);
  const [amounts,history,overview,quality]=await Promise.all([
    call('/reports/'+first+'/amounts',deputy).then(response=>response.json()),
    call('/reports/'+first+'/history',owner).then(response=>response.json()),
    call('/dashboard?unpaid=1').then(response=>response.json()),
    call('/owner/reports/insights').then(response=>response.json()),
  ]);
  assert.equal(amounts[0].amount,'250000');
  assert.equal(history.decisions[0].reviewer,'Владелец');
  assert.equal(history.decisions[0].action,'Отчёт одобрен');
  assert.deepEqual(overview.reports.map((report:{id:string})=>report.id),[first]);
  assert.deepEqual(overview.points.at(-1),{day,count:1,profit:'150000',value:'500000',rent:'100000',premium:'250000'});
  assert.equal(quality.week.submitted,2);
  assert.equal(quality.today.premium,'250000');
  assert.deepEqual(quality.reasons,[{count:1,reason:'Плохо виден /time'}]);

  const exportPath='/owner/reports/export?from='+day+'&to='+day;
  assert.equal((await call(exportPath,deputy)).status,403);
  const csv=await (await call(exportPath)).text();
  assert.match(csv,/Profit_Builder.*250000/);
  assert.match(csv,/Second_Builder.*Доработка/);
  const diagnostics=await (await call('/owner/reports/diagnostics')).json();
  assert.equal(diagnostics.access,'unknown');
  assert.equal(diagnostics.group,false);
  assert.ok(diagnostics.latest);
});

test('Учебный сценарий в Telegram не создаёт рабочий отчёт',async t=>{
  const {close,pool}=await setup();
  t.after(close);
  const messages:{method:string;payload:Record<string,unknown>}[]=[];
  const send:TelegramCall=async(method,payload)=>{
    if(!(payload instanceof FormData))messages.push({method,payload});
    return undefined as never;
  };
  let updateId=1000;
  for(const step of ['start','startPhotos','endPhotos','preview','done']) {
    await handleUpdate(pool,send,botConfig,{
      update_id:++updateId,callback_query:{id:String(updateId),from:{id:deputy},data:'training:'+step,
        message:{chat:{id:deputy,type:'private'},message_id:7}},
    });
  }
  assert.match(String(messages.filter(event=>event.method==='editMessageText').at(-1)?.payload.text),/Учебный отчёт готов/);
  assert.equal((await pool.query('SELECT count(*) FROM reports')).rows[0].count,'0');
});
