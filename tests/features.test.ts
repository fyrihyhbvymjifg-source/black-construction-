import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import { botConfig,setup,owner,deputy,other,form} from './helpers.js';
import {handleUpdate,deliverNext,scheduleStats,type TelegramCall} from '../server/bot.js';
import {migrate} from '../server/domain.js';

test('Заявки, чат-отчёт, исправление, частичные переводы и архив сотрудника',async t=>{
  const app=await setup();t.after(app.close);
  const {pool,call}=app;
  const sent:{method:string;payload:any}[]=[];
  const send:TelegramCall=async(method,payload)=>{sent.push({method,payload});return {message_id:sent.length+10000} as never;};
  const config={OWNER_ID:String(owner),PUBLIC_URL:'https://example.com/'};
  let update=1000;
  const message=(id:number,text:string)=>handleUpdate(pool,send,config,{update_id:update++,message:{from:{id},chat:{id,type:'private'},text}});
  const button=(id:number,data:string)=>handleUpdate(pool,send,config,{update_id:update++,callback_query:{id:'q'+update,from:{id},data,message:{chat:{id,type:'private'},message_id:update}}});
  const expect=async(path:string,who=owner,method='GET',body?:object,status=200)=>{const r=await call(path,who,method,body);const data=await r.json();assert.equal(r.status,status,JSON.stringify(data));return data;};
  const drain=async()=>{for(let i=0;i<100&&await deliverNext(pool,send,botConfig);i++){};};
  await t.test('неизвестный пользователь подаёт анкету, только владелец принимает',async()=>{
    await message(deputy,'/start');assert.match(sent.at(-1)!.payload.text,/Хочешь стать заместителем/);
    await button(deputy,'apply');await message(deputy,'New_Builder');await message(deputy,'Строю средние и высокие');await message(deputy,'Вечером, 10 строек в неделю');await button(deputy,'flow:confirm');
    const row=(await pool.query('SELECT * FROM applications')).rows[0];assert.equal(row.status,'pending');
    await expect('/dashboard',deputy,'GET',undefined,403);await drain();
    assert.ok(sent.some(e=>e.payload.chat_id===String(owner)&&e.payload.reply_markup));
    await button(other,'application:yes:'+row.id);assert.equal((await pool.query('SELECT count(*) FROM deputies')).rows[0].count,'0');
    await button(owner,'application:yes:'+row.id);await expect('/dashboard',deputy);
    await button(owner,'application:yes:'+row.id);assert.equal((await pool.query('SELECT count(*) FROM deputies')).rows[0].count,'1');
    await drain();assert.ok(sent.some(e=>String(e.payload.text).includes('Заявка принята!')));
  });
  let first='';
  await t.test('пошаговый отчёт использует свой счёт, КД, два скрина и подтверждение',async()=>{
    await expect('/profile',deputy,'PATCH',{account:'BANK-77',remindCooldown:true});
    await message(deputy,'/отчёт');await button(deputy,'flow:medium');await button(deputy,'flow:account');
    await message(deputy,'88:99');assert.match(sent.at(-1)!.payload.text,/формате/);await message(deputy,'15:51');
    for(let n=1;n<=2;n++)await handleUpdate(pool,send,config,{update_id:update++,message:{from:{id:deputy},chat:{id:deputy,type:'private'},photo:[{file_id:'file'+n,file_unique_id:'unique'+n}]}});
    assert.equal((await pool.query('SELECT count(*) FROM reports')).rows[0].count,'0');
    await button(deputy,'flow:confirm');await button(deputy,'flow:confirm');
    const reports=(await pool.query('SELECT * FROM reports')).rows;assert.equal(reports.length,1);first=reports[0].id;
    assert.equal(reports[0].account,'BANK-77');assert.equal(reports[0].cooldown,'15:51');
    assert.equal((await pool.query('SELECT count(*) FROM cooldown_reminders')).rows[0].count,'1');
    assert.equal((await expect('/dashboard',deputy)).total.accrued,'0');assert.equal((await expect('/dashboard')).total.profit,'0');
  });
  await t.test('редактирование до проверки сохраняет скрины и защищает от устаревшего решения',async()=>{
    await expect('/reports/'+first+'/complete',deputy,'POST',await form({requestId:randomUUID(),version:'1',kind:'high',account:'NEW-88',cooldown:'16:00'}));
    assert.equal((await pool.query('SELECT count(*) FROM evidence')).rows[0].count,'2');
    await expect('/reports/'+first+'/review',owner,'POST',{version:1,decision:'approved'},409);
    await expect('/reports/'+first+'/review',owner,'POST',{version:2,decision:'approved'});
    assert.equal((await expect('/dashboard')).total.rent,'150000');assert.equal((await expect('/dashboard')).total.profit,'400000');
    await expect('/reports/'+first+'/complete',deputy,'POST',await form({requestId:randomUUID(),version:'2',kind:'medium',account:'HACK',cooldown:'16:00'}),409);
    await expect('/reports/'+first+'/undo',owner,'POST',{version:2,note:'Нажал случайно'});
    assert.equal((await expect('/dashboard')).total.accrued,'0');assert.equal((await expect('/dashboard')).total.profit,'0');
    await expect('/reports/'+first+'/review',owner,'POST',{version:3,decision:'approved'});
  });
  let second='';
  await t.test('общий долг и пакетная частичная выплата, повтор и конкурентные запросы',async()=>{
    const completeFields={requestId:randomUUID(),kind:'medium',account:'NEW-88',cooldown:'17:00'};
    const [submission,replay]=await Promise.all([
      expect('/reports/complete',deputy,'POST',await form(completeFields,{start:'#123456',end:'#654321'})),
      expect('/reports/complete',deputy,'POST',await form(completeFields,{start:'#123456',end:'#654321'})),
    ]);
    second=submission.id;assert.equal(second,replay.id);
    await expect('/reports/'+second+'/review',owner,'POST',{version:1,decision:'approved'});
    let balance=(await expect('/balances'))[0];assert.equal(balance.owed,'700000');
    const requestId=randomUUID();const fields={requestId,deputy:String(deputy),ids:first+','+second,amount:'500000',confirmed:'true'};
    await expect('/transfers',deputy,'POST',await form(fields),403);
    const results=await Promise.all([expect('/transfers',owner,'POST',await form(fields,{proof:'#ffffff'})),expect('/transfers',owner,'POST',await form(fields,{proof:'#ffffff'}))]);assert.equal(results[0].id,results[1].id);
    balance=(await expect('/balances'))[0];assert.equal(balance.owed,'200000');assert.equal(balance.paid,'500000');
    assert.equal((await expect('/dashboard')).total.paid,'500000');assert.equal((await expect('/dashboard')).total.profit,'550000');
    await expect('/reports/'+second+'/undo',owner,'POST',{version:1,note:'Нельзя'},409);
    await expect('/transfers',owner,'POST',await form({...fields,requestId:randomUUID(),ids:second,amount:'200001'}),409);
    const proof=await call('/transfers/'+results[0].id+'/proof');assert.equal(proof.status,200);assert.equal((await call('/transfers/'+results[0].id+'/proof',other)).status,403);
    const rest={...fields,requestId:randomUUID(),ids:second,amount:'200000'};
    await expect('/transfers',owner,'POST',await form(rest));assert.equal((await expect('/balances'))[0].owed,'0');
    await migrate(pool);assert.equal((await expect('/dashboard')).total.paid,'700000');assert.equal((await expect('/dashboard')).total.profit,'550000');
  });
  await t.test('календарь, рейтинг, напоминания и удаление сохраняют учёт',async()=>{
    assert.equal((await expect('/ranking?days=7'))[0].count,2);
    await message(owner,'/прибыль');assert.match(sent.at(-1)!.payload.text,/чистая прибыль: 550.000/s);
    await button(deputy,'finance:summary');assert.match(sent.at(-1)!.payload.text,/Доступно владельцу/);
    await expect('/owner/team',other,'GET',undefined,403);
    await expect('/transfers',other,'GET',undefined,403);
    const month=new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',timeZone:'Europe/Moscow'}).format(new Date());
    const calendar=await expect('/calendar?month='+month,deputy);assert.equal(calendar.reduce((n:number,r:any)=>n+r.count,0),2);
    const reports=await expect('/calendar/'+calendar[0].day,deputy);assert.equal(reports.length,2);
    await pool.query("UPDATE cooldown_reminders SET due_at=now()-interval '1 minute'");await scheduleStats(pool);await scheduleStats(pool);await drain();
    const alerts=sent.filter(e=>String(e.payload.text).includes('КД по отчёту'));assert.equal(alerts.length,2);
    await expect('/owner/team/'+deputy,owner,'DELETE');await expect('/dashboard',deputy,'GET',undefined,403);
    assert.equal((await expect('/owner/team')).length,0);assert.equal((await expect('/balances'))[0].paid,'700000');assert.equal((await pool.query('SELECT count(*) FROM reports')).rows[0].count,'2');
  });
});
