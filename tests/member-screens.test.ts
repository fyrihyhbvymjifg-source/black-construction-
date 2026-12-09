import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { handleUpdate, type TelegramCall } from '../server/bot.js';
import { botConfig, deputy, form, other, owner, setup } from './helpers.js';

test('Личный список в Telegram фильтрует отчёты и закрывает чужие данные',async t=>{
  const {call,close,pool}=await setup();
  t.after(close);
  for(const [member,nickname] of [[deputy,'Today_Builder'],[other,'Other_Builder']]) {
    assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(member),nickname,weeklyNorm:2})).status,200);
  }
  const created=await call('/reports/complete',deputy,'POST',await form({
    requestId:randomUUID(),kind:'medium',account:'BANK-272',cooldown:'18:30',
  },{start:'#39914a',end:'#8129f4'}));
  assert.equal(created.status,200);
  const {id:report}=await created.json();
  await pool.query(`INSERT INTO reports(id,request_id,deputy_id,kind,status,account,started_at,submitted_at)
    SELECT gen_random_uuid(),gen_random_uuid(),$1,'medium','revision','BANK-272',now()-g*interval '1 hour',now()-g*interval '1 hour'
    FROM generate_series(1,6) g`,[String(deputy)]);

  let updateId=900;
  const events:{method:string;text?:string;reply_markup?:{inline_keyboard:{callback_data?:string;web_app?:{url:string}}[][]}}[]=[];
  const send:TelegramCall=async(method,payload)=>{
    events.push({method,...payload});return undefined as never;
  };
  const message=(user:number,text:string)=>handleUpdate(pool,send,botConfig,{
    update_id:++updateId,message:{from:{id:user},chat:{id:user,type:'private'},text},
  });
  const click=(user:number,data:string,group=false)=>handleUpdate(pool,send,botConfig,{
    update_id:++updateId,callback_query:{id:String(updateId),from:{id:user},data,
      message:{chat:{id:group?-1001234000:user,type:group?'supergroup':'private'},message_id:4}},
  });
  const screen=()=>events.filter(event=>['sendMessage','editMessageText'].includes(event.method)).at(-1)!;
  await message(deputy,'/reports');
  assert.match(screen().text??'',/Мои отчёты/);
  await click(deputy,'desk:reports:all:0');
  assert.equal(screen().method,'editMessageText');
  const buttons=()=>screen().reply_markup!.inline_keyboard.flat();
  assert.ok(buttons().some(button=>button.web_app?.url.includes('report='+report)));
  assert.ok(buttons().some(button=>button.callback_data==='desk:reports:all:1'));
  await click(deputy,'desk:reports:revision:1');
  assert.match(screen().text??'',/На доработке · стр\. 2/);
  assert.equal(buttons().filter(button=>button.web_app).length,1);
  await message(other,'/reports');
  assert.match(screen().text??'',/отчётов нет/);
  assert.ok(!buttons().some(button=>button.web_app?.url.includes('report='+report)));
  const before=screen();
  await click(deputy,'desk:reports:all:0',true);
  assert.equal(screen(),before);
  assert.equal(events.at(-1)?.method,'answerCallbackQuery');
});

test('Черновик переживает /start, а фотографии можно заменить отдельно',async t=>{
  const {call,close,pool}=await setup();
  t.after(close);
  assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Draft_Builder',weeklyNorm:1})).status,200);
  let updateId=1000;
  let latest='';
  const send:TelegramCall=async(method,payload)=>{
    if(method==='sendMessage'&&!(payload instanceof FormData)) latest=String(payload.text);
    return undefined as never;
  };
  const chat={id:deputy,type:'private'};
  const message=(input:object)=>handleUpdate(pool,send,botConfig,{
    update_id:++updateId,message:{from:{id:deputy},chat,...input},
  });
  const press=(data:string)=>handleUpdate(pool,send,botConfig,{
    update_id:++updateId,callback_query:{id:String(updateId),from:{id:deputy},data,message:{chat,message_id:7}},
  });
  const photo=(id:string)=>message({photo:[{file_id:id,file_unique_id:id}]});
  await message({text:'/отчёт'});
  await press('flow:medium');
  await message({text:'BANK-123'});
  await message({text:'22:15'});
  await photo('first');
  await message({text:'/start'});
  await press('report:resume');
  assert.match(latest,/Первый скриншот сохранён/);
  await photo('second');
  assert.match(latest,/BANK-123/);
  await press('report:new');
  assert.match(latest,/Начать заново и удалить заполненный черновик/);
  await press('report:resume');
  assert.match(latest,/BANK-123/);
  await press('flow:photos');
  await photo('replacement-first');
  await photo('replacement-second');
  await press('flow:confirm');
  assert.match(latest,/отправлен на проверку/);
  const {rows}=await pool.query('SELECT account,cooldown FROM reports');
  assert.deepEqual(rows,[{account:'BANK-123',cooldown:'22:15'}]);
  assert.deepEqual((await pool.query('SELECT telegram_file_id FROM evidence ORDER BY stage DESC')).rows.map(row=>row.telegram_file_id),
    ['replacement-first','replacement-second']);
});
