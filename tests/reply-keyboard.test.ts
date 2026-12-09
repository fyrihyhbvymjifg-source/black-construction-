import assert from 'node:assert/strict';
import test from 'node:test';
import { deliverNext, handleUpdate, type TelegramCall } from '../server/bot.js';
import { botConfig, deputy, other, owner, setup } from './helpers.js';

test('Нижняя клавиатура показывает действия по роли и обновляется при обучении',async t=>{
  const {call,close,pool}=await setup();t.after(close);
  assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Keyboard_Builder',weeklyNorm:2})).status,200);
  type Button={text:string;web_app?:{url:string}};
  const messages:{chat_id:unknown;text:unknown;reply_markup?:{keyboard?:Button[][];inline_keyboard?:Button[][]}}[]=[];
  const send:TelegramCall=async(method,payload)=>{
    if(method==='sendMessage'&&!(payload instanceof FormData)) messages.push(payload as typeof messages[number]);
    return {message_id:123} as never;
  };
  let sequence=77600;
  const say=(user:number,text:string,type='private')=>handleUpdate(pool,send,botConfig,{
    update_id:++sequence,message:{from:{id:user},chat:{id:type==='private'?user:-10012345,type},text},
  });
  const keyboard=()=>messages.at(-1)?.reply_markup?.keyboard?.flat()??[];
  const button=(label:string)=>keyboard().find(item=>item.text===label);
  const openSection=async(user:number,label:string,expected:string)=>{
    assert.ok(button(label));
    await say(user,label);
    const message=messages.at(-1);
    assert.equal(String(message?.chat_id),String(user));
    const url=new URL(message?.reply_markup?.inline_keyboard?.[0]?.[0]?.web_app?.url??'');
    assert.equal(url.origin,new URL(botConfig.PUBLIC_URL).origin);
    assert.equal(url.search,expected);
  };
  const drain=async()=>{for(let i=0;i<10&&await deliverNext(pool,send,botConfig);i++) {}};
  await say(owner,'/start');
  assert.ok(keyboard().every(key=>!key.web_app));
  await openSection(owner,'📣 Рассылки','?view=broadcasts');
  await say(owner,'⋯ Ещё');
  await openSection(owner,'⏳ Неактивные','?view=team&section=inactivity');
  await say(owner,'⋯ Ещё');
  await openSection(owner,'📌 Объявление','?view=broadcasts&section=announcement');
  await say(owner,'⬅️ Назад');
  await openSection(owner,'📊 Кабинет','');
  await say(other,'/start');
  assert.ok(button('📨 Подать заявку'));
  await say(other,'📣 Рассылки');
  assert.equal(messages.at(-1)?.reply_markup?.inline_keyboard,undefined);
  await say(other,'📋 Статус заявки');
  assert.match(String(messages.at(-1)?.text),/не подавали заявку/);
  await say(other,'📨 Подать заявку');
  assert.match(String(messages.at(-1)?.text),/Какой у тебя игровой ник/);

  await say(deputy,'⋯ Ещё');
  assert.equal(button('🔍 Проверка команды'),undefined);
  await say(deputy,'🔍 Проверка команды');
  assert.equal(messages.at(-1)?.reply_markup?.inline_keyboard,undefined);
  await pool.query('UPDATE deputies SET reviewer=true WHERE telegram_id=$1',[String(deputy)]);
  await say(deputy,'⋯ Ещё');
  await openSection(deputy,'🔍 Проверка команды','?view=reviewer');
  await say(deputy,'⬅️ Назад');
  await openSection(deputy,'📝 Подать отчёт','?flow=construction');
  await say(deputy,'💰 Прибыль');
  assert.match(String(messages.at(-1)?.text),/недоступна для вашей роли/);
  assert.equal(button('💰 Прибыль'),undefined);
  await say(deputy,'💰 Условия выплат');
  assert.match(String(messages.at(-1)?.text),/Премии заместителям/);
  await say(deputy,'💬 Отчёт в чате');
  assert.ok(messages.at(-1)?.reply_markup?.inline_keyboard);
  const sent=messages.length;
  await say(owner,'⋯ Ещё','supergroup');
  assert.equal(messages.length,sent);

  const accepted=await call('/owner/team/'+deputy+'/training',owner,'PUT',{previous:null});
  assert.equal(accepted.status,200);
  const {id}=await accepted.json();
  await drain();
  await openSection(deputy,'🎓 Пройти обучение','?view=training');
  for(let step=0;step<4;step++) {
    assert.equal((await call('/training/'+id+'/advance',deputy,'POST',{step})).status,200);
    if(step===0) {await drain();assert.ok(button('🎓 Продолжить обучение'));}
  }
  await drain();
  assert.match(String(messages.at(-1)?.text),/Обучение пройдено/);
  assert.equal(keyboard().some(item=>item.text.startsWith('🎓')),false);
});
