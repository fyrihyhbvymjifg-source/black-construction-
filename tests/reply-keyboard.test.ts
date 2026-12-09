import assert from 'node:assert/strict';
import test from 'node:test';
import { deliverNext, handleUpdate, type TelegramCall } from '../server/bot.js';
import { botConfig, deputy, other, owner, setup } from './helpers.js';

test('Нижняя клавиатура показывает действия по роли и обновляется при обучении',async t=>{
  const {call,close,pool}=await setup();t.after(close);
  assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Keyboard_Builder',weeklyNorm:2})).status,200);
  const messages:{chat_id:unknown;text:unknown;reply_markup?:{keyboard?:{text:string;web_app?:{url:string}}[][];inline_keyboard?:unknown}}[]=[];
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
  const drain=async()=>{for(let i=0;i<10&&await deliverNext(pool,send,botConfig);i++) {}};
  await say(owner,'/start');
  assert.ok(button('📣 Рассылки')?.web_app?.url.endsWith('?view=broadcasts'));
  await say(owner,'⋯ Ещё');
  assert.ok(button('⏳ Неактивные')?.web_app?.url.endsWith('?view=team&section=inactivity'));
  assert.ok(button('📌 Объявление')?.web_app?.url.endsWith('?view=broadcasts&section=announcement'));
  await say(owner,'⬅️ Назад');
  assert.ok(button('📣 Рассылки'));
  await say(other,'/start');
  assert.ok(button('📨 Подать заявку'));
  await say(other,'📋 Статус заявки');
  assert.match(String(messages.at(-1)?.text),/не подавали заявку/);
  await say(other,'📨 Подать заявку');
  assert.match(String(messages.at(-1)?.text),/Какой у тебя игровой ник/);

  await say(deputy,'⋯ Ещё');
  assert.equal(button('🔍 Проверка команды'),undefined);
  await pool.query('UPDATE deputies SET reviewer=true WHERE telegram_id=$1',[String(deputy)]);
  await say(deputy,'⋯ Ещё');
  assert.ok(button('🔍 Проверка команды'));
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
  assert.ok(button('🎓 Пройти обучение'));
  for(let step=0;step<4;step++) {
    assert.equal((await call('/training/'+id+'/advance',deputy,'POST',{step})).status,200);
    if(step===0) {await drain();assert.ok(button('🎓 Продолжить обучение'));}
  }
  await drain();
  assert.match(String(messages.at(-1)?.text),/Обучение пройдено/);
  assert.equal(keyboard().some(item=>item.text.startsWith('🎓')),false);
});
