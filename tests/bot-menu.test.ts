import assert from 'node:assert/strict';
import test from 'node:test';
import { cabinetButton, memberMenu, memberMoreMenu } from '../server/bot-menu.js';

const url='https://construction.example.org/';
const labels=(menu:ReturnType<typeof memberMenu>)=>
  menu.reply_markup!.inline_keyboard.flat().map(button=>button.text);

test('Главный экран заместителя компактный, а обучение видно только по назначению',()=>{
  const base=memberMenu(url,'deputy');
  assert.deepEqual(labels(base),['📝 Подать отчёт','📊 Кабинет','••• Ещё']);
  assert.ok(base.reply_markup!.inline_keyboard.every(row=>row.length<=2));
  assert.ok(!labels(base).some(label=>label.includes('обучение')));
  const trained=memberMenu(url,'deputy',true);
  assert.ok(labels(trained).includes('🎓 Пройти обучение'));
  const lesson=trained.reply_markup!.inline_keyboard.flat().find(button=>button.text.includes('обучение'));
  assert.ok(lesson&&'web_app' in lesson&&lesson.web_app.url.includes('training=assigned'));
});

test('Главный экран владельца ведёт прямо к проверке, рассылкам и выплатам',()=>{
  const menu=memberMenu(url,'owner');
  assert.deepEqual(labels(menu),['📋 Проверить отчёты','📣 Рассылки','💳 Выплаты','📊 Кабинет','••• Ещё']);
  assert.ok(menu.reply_markup!.inline_keyboard.every(row=>row.length<=2));
  const mailings=menu.reply_markup!.inline_keyboard.flat().find(button=>button.text==='📣 Рассылки');
  assert.ok(mailings&&'web_app' in mailings&&mailings.web_app.url.includes('view=broadcasts'));
});

test('Второстепенные действия уходят на отдельный редактируемый экран',()=>{
  for(const role of ['owner','deputy'] as const) {
    const more=memberMoreMenu(url,role);
    const buttons=labels(more);
    assert.ok(buttons.includes('📖 Инструкция'));
    assert.ok(buttons.includes('💰 Условия выплат'));
    assert.ok(buttons.includes('🏆 Конкурс'));
    assert.ok(buttons.includes('⬅ Назад в меню'));
    assert.ok(more.reply_markup!.inline_keyboard.every(row=>row.length<=2));
  }
  assert.ok(labels(memberMoreMenu(url,'deputy')).includes('👤 Профиль'));
  assert.ok(labels(memberMoreMenu(url,'owner')).includes('🗂 История'));
});

test('Прямые ссылки используют текущий домен кабинета',()=>{
  assert.equal(cabinetButton(url,'Кабинет').web_app.url,url);
  assert.equal(new URL(cabinetButton(url,'Отчёт','construction').web_app.url).searchParams.get('flow'),'construction');
});
