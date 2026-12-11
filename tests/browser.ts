import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, devices, type BrowserContext, type Page } from 'playwright';
import { randomUUID } from 'node:crypto';
import { handleUpdate } from '../server/bot.js';
import { botConfig, deputy, form, image, owner, setup, signed } from './helpers.js';

async function setupBrowser(t:TestContext) {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const app = await setup();
  t.after(app.close);
  return {app,browser};
}

async function open(context: BrowserContext, url: string, id?: number) {
  await context.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType:'application/javascript', body:'window.Telegram={WebApp:{initData:'+JSON.stringify(id?signed(id):'')+
      ',ready(){},expand(){},setHeaderColor(){},setBackgroundColor(){}}};',
  }));
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  return {page,errors};
}
async function navigation(page: Page, desktop: boolean, name: string) {
  await page.getByRole('navigation',{name:desktop?'Главное меню':'Быстрая навигация'}).getByRole('button',{name,exact:true}).click();
}
async function fits(page: Page) {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth));
}

test('На телефоне владелец видит неактивного заместителя, напоминает и открывает профиль',async t=>{
  const {app,browser}=await setupBrowser(t);
  assert.equal((await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Quiet_Builder',weeklyNorm:2})).status,200);
  await app.pool.query("UPDATE deputies SET created_at=now()-interval '10 days' WHERE telegram_id=$1",[String(deputy)]);
  const mobile=await browser.newContext({...devices['iPhone 13'],viewport:{width:360,height:800}});
  const {page,errors}=await open(mobile,app.url+'?view=team&section=inactivity',owner);
  await page.getByRole('heading',{name:'Неактивные заместители',exact:true}).waitFor();
  await page.getByText('Quiet_Builder · дней без отчёта: 10',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Напомнить',exact:true}).click();
  await page.getByText('Напоминание в очереди',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Открыть профиль Quiet_Builder'}).click();
  const profile=page.getByRole('dialog',{name:'Quiet_Builder'});
  await profile.getByRole('button',{name:'Удалить сотрудника',exact:true}).waitFor();
  await fits(page);
  let announcementLink:string|undefined;
  await handleUpdate(app.pool,async (method,payload)=>{
    if(method==='sendMessage'&&!(payload instanceof FormData)) {
      const markup=payload.reply_markup as {inline_keyboard?:{web_app?:{url:string}}[][]}|undefined;
      announcementLink=markup?.inline_keyboard?.[0]?.[0]?.web_app?.url;
    }
    return {} as never;
  },{...botConfig,PUBLIC_URL:app.url},{
    update_id:61100,message:{from:{id:owner},chat:{id:owner,type:'private'},text:'📌 Объявление'},
  });
  assert.ok(announcementLink);
  await page.goto(announcementLink);
  await page.getByRole('heading',{name:'Закреплённое объявление',exact:true}).waitFor();
  assert.deepEqual(errors,[]);
});

test('KRISTVAVE показывает разные кабинеты и вводит отчёт с выбранного объекта',async t=>{
  const {app,browser}=await setupBrowser(t);
  assert.equal((await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'North_Builder',weeklyNorm:5})).status,200);
  const screenshots=process.env.BC_DESIGN_SCREENSHOTS;
  for(const [days,kind,start,end] of [[4,'medium','#b36752','#9d3acd'],[2,'high','#bc6ffa','#2546ab'],[0,'high','#5a94db','#dcb775']] as const) {
    const saved=await app.call('/reports/complete',deputy,'POST',await form({
      requestId:randomUUID(),kind,account:'BANK-55',cooldown:'18:30',
    },{start,end}));
    assert.equal(saved.status,200);
    const {id}=await saved.json();
    assert.equal((await app.call('/reports/'+id+'/review',owner,'POST',{version:1,decision:'approved'})).status,200);
    if(days) await app.pool.query("UPDATE reports SET approved_at=now()-$2::int*interval '1 day' WHERE id=$1",[id,days]);
  }
  const phone={...devices['iPhone 13'],viewport:{width:390,height:844}};
  const mobile=await browser.newContext(phone);
  const {page,errors}=await open(mobile,app.url,deputy);
  const bottom=page.getByRole('navigation',{name:'Быстрая навигация'});
  await page.getByRole('heading',{name:'Обзор',exact:true}).waitFor();
  assert.deepEqual(await bottom.getByRole('button').allTextContents(),['Обзор','Сегодня','Отчёты','Выплаты','Меню']);
  const sites=page.getByRole('region',{name:'Подача отчёта о стройке'});
  await sites.locator('img').evaluateAll(async images=>{for(const image of images) await (image as HTMLImageElement).decode();});
  await fits(page);
  if(screenshots) await page.screenshot({path:screenshots+'/deputy-mobile.png',animations:'disabled',scale:'css'});
  await sites.getByRole('button',{name:/Высокая стройка/}).click();
  const dialog=page.getByRole('dialog',{name:'Отчёт о стройке'});
  await dialog.getByRole('heading',{name:'Тип стройки'}).waitFor();
  assert.equal(await dialog.getByRole('button',{name:/Высокая стройка/}).getAttribute('aria-pressed'),'true');
  await dialog.locator('.construction-type img').evaluateAll(async images=>{for(const image of images) await (image as HTMLImageElement).decode();});
  if(screenshots) await page.screenshot({path:screenshots+'/report-mobile.png',animations:'disabled',scale:'css'});
  await dialog.getByRole('button',{name:'Далее',exact:true}).click();
  await dialog.getByLabel('Игровой банковский счёт').fill('BANK-55');
  await dialog.getByRole('button',{name:'Далее',exact:true}).click();
  await dialog.getByText('Примеры двух скриншотов',{exact:true}).click();
  const examples=dialog.locator('.evidence-example');
  assert.equal(await examples.count(),2);
  await examples.locator('img').evaluateAll(async images=>{for(const image of images) await (image as HTMLImageElement).decode();});
  await examples.nth(0).getByText('16:36:56',{exact:true}).waitFor();
  await examples.nth(1).getByText('16:59:01',{exact:true}).waitFor();
  if(screenshots) await page.screenshot({path:screenshots+'/report-example-mobile.png',animations:'disabled',scale:'css'});
  await dialog.getByRole('button',{name:/Увеличить пример · 2/}).click();
  const enlarged=page.getByRole('dialog',{name:'2. Завершение стройки',exact:true});
  await enlarged.getByText('Строительство завершено. Строительная компания выполнила заказ.',{exact:true}).waitFor();
  await enlarged.getByRole('button',{name:'Закрыть'}).click();
  await dialog.getByText('Прикреплено 0 из 2',{exact:true}).waitFor();
  await page.keyboard.press('Escape');

  await page.goto(app.url+'?view=analytics');
  await page.getByRole('heading',{name:'Моя статистика'}).waitFor();
  assert.equal(await page.getByText('Прибыль владельца',{exact:true}).count(),0);
  assert.equal(await page.getByText('Казна компании',{exact:true}).count(),0);
  assert.deepEqual(errors,[]);

  const desktop=await browser.newContext({viewport:{width:1440,height:1000}});
  const {page:ownerPage,errors:ownerErrors}=await open(desktop,app.url,owner);
  await ownerPage.getByRole('heading',{name:'Финансовый обзор'}).waitFor();
  const menu=ownerPage.getByRole('navigation',{name:'Главное меню'});
  await menu.getByRole('button',{name:'Рассылки',exact:true}).waitFor();
  const ownerMobile=await browser.newContext(phone);
  const {page:ownerPhone}=await open(ownerMobile,app.url,owner);
  await ownerPhone.getByRole('heading',{name:'Финансовый обзор'}).waitFor();
  await ownerPhone.evaluate(()=>document.fonts.ready);
  if(screenshots) {
    await ownerPhone.screenshot({path:screenshots+'/owner-mobile.png',animations:'disabled',scale:'css'});
    await ownerPage.screenshot({path:screenshots+'/owner-desktop.png',animations:'disabled',scale:'css'});
  }
  await fits(ownerPhone);
  assert.deepEqual(ownerErrors,[]);
});

test('Назначенное после принятия обучение сохраняет прогресс и исчезает после прохождения',async t=>{
  const {app,browser}=await setupBrowser(t);
  await app.pool.query('INSERT INTO applications(id,telegram_id,nickname,experience,availability) VALUES($1,$2,$3,$4,$5)',
    [randomUUID(),String(deputy),'Lesson_Applicant','Средние стройки','Вечером']);
  const admin=await browser.newContext({viewport:{width:1250,height:850}});
  const {page:ownerPage}=await open(admin,app.url+'?view=team',owner);
  await ownerPage.getByRole('button',{name:/Lesson_Applicant.*Рассмотреть/}).click();
  await ownerPage.getByRole('button',{name:'Сохранить решение'}).click();
  const accepted=ownerPage.getByRole('dialog',{name:'Заявка принята · Lesson_Applicant'});
  await accepted.getByRole('button',{name:'Назначить обучение',exact:true}).click();
  await accepted.getByText('Назначено · ожидает прохождения').waitFor();
  await accepted.getByRole('button',{name:'Закрыть'}).click();

  const mobile=await browser.newContext({...devices['iPhone 13']});
  const {page,errors}=await open(mobile,app.url,deputy);
  const lesson=page.getByRole('dialog',{name:'Обучение отчётам'});
  await page.getByRole('button',{name:'Пройти обучение',exact:true}).click();
  await lesson.getByRole('button',{name:'К скриншотам'}).click();
  await lesson.getByRole('heading',{name:'Добавь скриншоты'}).waitFor();
  await page.reload();
  await page.getByRole('button',{name:'Продолжить обучение',exact:true}).click();
  await lesson.getByRole('button',{name:'Проверить кадры'}).click();
  await lesson.getByRole('heading',{name:'Исправь второй кадр'}).waitFor();
  assert.ok(await lesson.getByRole('button',{name:'Проверить подпись'}).isDisabled());
  await lesson.getByRole('button',{name:'Заменить второй кадр'}).click();
  assert.equal(await lesson.getByRole('img').count(),2);
  await lesson.getByRole('button',{name:'Проверить подпись'}).click();
  await lesson.getByRole('button',{name:'Завершить обучение'}).click();
  await lesson.getByRole('heading',{name:'Обучение пройдено'}).waitFor();
  await lesson.getByRole('button',{name:'В меню'}).click();
  await page.reload();
  await page.getByRole('button',{name:'Подать отчёт',exact:true}).first().waitFor();
  assert.equal(await page.getByRole('button',{name:/Пройти обучение|Продолжить обучение/}).count(),0);
  await fits(page);
  assert.deepEqual(errors,[]);

  await ownerPage.getByRole('button',{name:/Lesson_Applicant.*Неделя/}).click();
  const profile=ownerPage.getByRole('dialog',{name:'Lesson_Applicant'});
  await profile.getByRole('button',{name:'Назначить повторно'}).click();
  await profile.getByText('Назначено · ожидает прохождения').waitFor();
});

test('Отдельное меню рассылок и закреплённое объявление работают с телефона',async t=>{
  const {app,browser}=await setupBrowser(t);
  assert.equal((await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Mobile_Builder',weeklyNorm:2})).status,200);
  const mobile=await browser.newContext({...devices['iPhone 13'],viewport:{width:360,height:800}});
  const {page,errors}=await open(mobile,app.url,owner);
  await page.getByRole('button',{name:'Меню',exact:true}).click();
  await page.getByRole('navigation',{name:'Главное меню'}).getByRole('button',{name:'Рассылки',exact:true}).click();
  await page.getByLabel('Шаблон сообщения').selectOption({label:'Нужен заместитель'});
  await fits(page);
  const message=page.getByRole('textbox',{name:'Сообщение',exact:true});
  assert.match(await message.inputValue(),/Кто сможет взять стройку/);
  await message.fill('Нужен заместитель на вечер');
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await page.getByRole('button',{name:/Нужен заместитель на вечер.*Черновик/}).waitFor();
  await page.getByRole('button',{name:'Запустить рассылку'}).click();
  await page.getByRole('button',{name:'Подтвердить',exact:true}).click();
  await page.getByRole('heading',{name:'Ответы и доставка'}).waitFor();
  await page.getByText('Mobile_Builder',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Объявление',exact:true}).click();
  await page.getByLabel('Заголовок', {exact:true}).fill('Проверка скриншотов');
  await page.getByLabel('Текст объявления').fill('Добавьте /time на оба кадра.');
  await page.getByLabel('Оформление').selectOption('important');
  await page.getByLabel('Кнопка в объявлении').selectOption('reports');
  await page.getByRole('button',{name:'Закрепить объявление'}).click();
  await page.getByText('Сейчас закреплено',{exact:true}).waitFor();

  const deputyContext=await browser.newContext({...devices['iPhone 13']});
  const deputyPage=(await open(deputyContext,app.url,deputy)).page;
  const pinned=deputyPage.getByRole('article',{name:'Закреплённое объявление'});
  await pinned.getByRole('heading',{name:'Проверка скриншотов'}).waitFor();
  await pinned.getByRole('button',{name:'Открыть отчёты'}).click();
  await deputyPage.getByRole('heading',{name:'Журнал отчётов'}).waitFor();
  assert.equal(await deputyPage.getByRole('button',{name:'Рассылки',exact:true}).count(),0);
  await page.getByRole('button',{name:'Снять объявление'}).click();
  await page.getByText('Объявление ещё не закреплено').waitFor();
  await deputyPage.goto(app.url);
  await deputyPage.getByRole('heading',{name:'Мои показатели'}).waitFor();
  assert.equal(await pinned.count(),0);
  await fits(page);
  assert.deepEqual(errors,[]);
});

test('Сравнение прибыли показывает расчёт по выбранной стройке',async t=>{
  const {app,browser}=await setupBrowser(t);
  assert.equal((await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Compare_Builder',weeklyNorm:2})).status,200);
  const report=await app.call('/reports/complete',deputy,'POST',await form({
    requestId:randomUUID(),kind:'medium',account:'BANK-123',cooldown:'18:30',
  },{start:'#4986bd',end:'#922b74'}));
  assert.equal(report.status,200);
  const {id}=await report.json();
  assert.equal((await app.call('/reports/'+id+'/review',owner,'POST',{version:1,decision:'approved'})).status,200);
  const mobile=await browser.newContext({...devices['iPhone 13']});
  const {page}=await open(mobile,app.url,owner);
  await page.getByText('Разница с вчерашним днём').waitFor();
  await page.getByRole('button',{name:/Сегодня.*Одобрено строек · 1/}).click();
  const day=page.getByRole('dialog',{name:'Прибыль · сегодня'});
  await day.getByText('Средняя · Compare_Builder').click();
  await day.getByText('Премия',{exact:true}).waitFor();
  await fits(page);
});

test('Сообщение о проблеме с телефона открывается в кабинете владельца',async t=>{
  const {app,browser}=await setupBrowser(t);
  assert.equal((await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Issue_Builder',weeklyNorm:5})).status,200);
  const mobile=await browser.newContext({...devices['iPhone 13']});
  const {page,errors}=await open(mobile,app.url+'?view=reports',deputy);
  await page.getByRole('button',{name:'Меню',exact:true}).click();
  await page.getByRole('button',{name:'Сообщить о проблеме'}).click();
  const form=page.getByRole('dialog',{name:'Сообщить о проблеме'});
  await form.getByLabel('Описание проблемы').fill('После открытия списка отчётов пропала кнопка.');
  await form.getByLabel('Скриншот (необязательно)').setInputFiles({name:'issue.png',mimeType:'image/png',buffer:await image('#2e6d9f')});
  await form.getByRole('button',{name:'Отправить обращение'}).click();
  await form.getByRole('status').getByText(/Обращение #[A-F0-9]+ отправлено/).waitFor();
  await form.getByRole('button',{name:'Готово'}).click();
  const stored=(await (await app.call('/owner/support')).json()).rows[0];
  assert.equal(stored.screen,'reports');
  assert.match(stored.app_version,/\d{4}-\d{2}-\d{2}T/);
  const desktop=await browser.newContext({viewport:{width:1440,height:1000}});
  const {page:ownerPage}=await open(desktop,app.url+'?view=support&ticket='+stored.id,owner);
  const ticket=ownerPage.getByRole('dialog',{name:/Обращение #/});
  await ticket.getByText('После открытия списка отчётов пропала кнопка.',{exact:true}).waitFor();
  await ticket.getByRole('button',{name:'Показать скриншот'}).click();
  await ticket.getByRole('img',{name:'Скриншот из обращения'}).waitFor();
  await ticket.getByRole('button',{name:'Отметить решённым'}).click();
  await ownerPage.getByRole('button',{name:'Решённые',exact:true}).click();
  await ownerPage.getByRole('button',{name:/После открытия списка отчётов/}).waitFor();
  assert.deepEqual(errors,[]);
});

test('Личный счёт подставляется в отчёт, активность и демо доступны в своих разделах',async t=>{
  const {app,browser}=await setupBrowser(t);
  assert.equal((await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Saved_Account',weeklyNorm:5})).status,200);
  const mobile=await browser.newContext({...devices['iPhone 13']});
  const {page,errors}=await open(mobile,app.url+'?view=profile',deputy);
  const account=page.getByRole('textbox',{name:'Сохранённый игровой счёт'});
  await account.fill('555777');
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await page.getByText('Профиль сохранён',{exact:true}).waitFor();
  await navigation(page,false,'Обзор');
  await page.getByRole('button',{name:'Подать отчёт',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:'Отчёт о стройке'});
  await dialog.getByRole('button',{name:'Далее',exact:true}).click();
  assert.equal(await dialog.getByRole('textbox',{name:'Игровой банковский счёт'}).inputValue(),'555777');
  await fits(page);
  assert.deepEqual(errors,[]);

  const desktop=await browser.newContext({viewport:{width:1440,height:1000}});
  const {page:ownerPage}=await open(desktop,app.url+'?view=operations',owner);
  await ownerPage.getByRole('heading',{name:'Кто запускает бота'}).waitFor();
  await ownerPage.getByText('Saved_Account',{exact:true}).waitFor();
  await ownerPage.getByRole('button',{name:'Финансы',exact:true}).click();
  await ownerPage.getByRole('heading',{name:'Казна и сверка'}).waitFor();
  const anon=await browser.newContext();
  const {page:demo}=await open(anon,app.url+'?demo=1');
  await demo.getByRole('navigation',{name:'Разделы демо'}).getByRole('button',{name:'Отчёты',exact:true}).click();
  await demo.getByRole('button',{name:/DEMO-01/}).click();
  await demo.getByRole('dialog',{name:'Отчёт DEMO-01'}).waitFor();
});

test('После сбоя загрузки повторяется только второй скриншот',async t=>{
  const {app,browser}=await setupBrowser(t);
  assert.equal((await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Retry_Builder',weeklyNorm:5})).status,200);
  await app.call('/profile',deputy,'PATCH',{account:'BANK-RETRY',remindCooldown:false});
  const context=await browser.newContext({...devices['iPhone 13']});
  const {page}=await open(context,app.url,deputy);
  let first=0,second=0;
  await page.route('**/api/evidence/stage/**',async route=>{
    if(route.request().url().includes('/stage/start/')) first++;
    else if(++second===1) {
      await route.fulfill({status:503,json:{error:'Временный сбой второго файла.'}});return;
    }
    await route.continue();
  });
  await page.getByRole('button',{name:'Подать отчёт',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:'Отчёт о стройке'});
  const next=dialog.getByRole('button',{name:'Далее',exact:true});
  await next.click();await next.click();
  for(const [number,colour] of [[1,'#433aaf'],[2,'#674c62']] as const) {
    await dialog.getByLabel('Скриншот '+number,{exact:true}).setInputFiles({name:number+'.png',mimeType:'image/png',buffer:await image(colour)});
  }
  await next.click();
  await dialog.getByRole('textbox',{name:'Окончание КД'}).fill('18:30');
  await next.click();
  const send=dialog.getByRole('button',{name:'Отправить в Telegram'});
  await send.click();
  await dialog.getByRole('alert').getByText('Временный сбой второго файла.').waitFor();
  await send.click();
  await page.getByRole('status').getByText('Отчёт отправлен на проверку').waitFor();
  assert.deepEqual({first,second},{first:1,second:2});
});

test('Веб-интерфейс: кабинет владельца, мобильная стройка и выплата', async t => {
  const {app,browser}=await setupBrowser(t);

  const desktop = await browser.newContext({viewport:{width:1440,height:1000}});
  const {page:ownerPage,errors:ownerErrors} = await open(desktop,app.url,owner);
  await ownerPage.getByRole('button',{name:'Проверить отчёты'}).waitFor();
  await fits(ownerPage);
  await ownerPage.getByRole('button',{name:'Аналитика Доходы и результаты'}).click();
  await ownerPage.getByRole('heading',{name:'Результаты компании'}).waitFor();
  const daily=ownerPage.getByRole('region',{name:'Таблица прибыли по дням'});
  await daily.getByRole('columnheader',{name:'Чистая прибыль'}).waitFor();
  assert.equal(await daily.locator('tbody tr').count(),7);
  await ownerPage.getByRole('heading',{name:'Экономика строек'}).waitFor();
  await navigation(ownerPage,true,'Обзор');

  const mobileOwner = await browser.newContext({...devices['iPhone 13']});
  const {page:ownerPhone} = await open(mobileOwner,app.url,owner);
  await ownerPhone.getByRole('button',{name:'Проверить отчёты'}).waitFor();
  if (process.env.BC_DESIGN_SCREENSHOTS) await ownerPhone.screenshot({path:process.env.BC_DESIGN_SCREENSHOTS+'/overview.png',fullPage:true,animations:'disabled'});
  for (const title of ['Общая прибыль','Оборот компании','Казна компании','К выплате']) {
    await ownerPhone.getByRole('button',{name:title+' — подробнее'}).click();
    const finance = ownerPhone.getByRole('dialog',{name:title,exact:true});
    await finance.getByRole('button',{name:'Одобренные отчёты'}).waitFor();
    if (title==='Общая прибыль' && process.env.BC_DESIGN_SCREENSHOTS) await ownerPhone.screenshot({
      path:process.env.BC_DESIGN_SCREENSHOTS+'/finance.png',animations:'disabled',
    });
    await finance.getByRole('button',{name:'Закрыть'}).click();
  }
  await ownerPage.getByText('Команда и результаты',{exact:true}).click();
  await navigation(ownerPage,true,'Заместители');
  await ownerPage.getByRole('button',{name:'Добавить',exact:true}).click();
  let dialog = ownerPage.getByRole('dialog');
  await dialog.getByLabel('Telegram ID').fill(String(deputy));
  await dialog.getByLabel('Игровой ник').fill('Ivan_Builder');
  await dialog.getByRole('button',{name:'Сохранить',exact:true}).click();
  await ownerPage.getByText('Ivan_Builder',{exact:true}).waitFor();

  const ios = await browser.newContext({...devices['iPhone 13']});
  const {page:deputyPage,errors:deputyErrors} = await open(ios,app.url,deputy);
  await deputyPage.getByText('Мои показатели',{exact:true}).waitFor();
  await fits(deputyPage);
  assert.equal(await deputyPage.getByRole('navigation',{name:'Быстрая навигация'}).getByRole('button',{name:'Команда'}).count(),0);
  await deputyPage.getByRole('button',{name:'Подать отчёт'}).first().click();
  dialog = deputyPage.getByRole('dialog',{name:'Отчёт о стройке'});
  await dialog.getByRole('button',{name:/Средняя/}).click();
  if (process.env.BC_DESIGN_SCREENSHOTS) await deputyPage.screenshot({path:process.env.BC_DESIGN_SCREENSHOTS+'/wizard.png'});
  await dialog.getByRole('button',{name:'Далее',exact:true}).click();
  await dialog.getByLabel('Игровой банковский счёт').fill('330772');
  await dialog.getByRole('button',{name:'Далее',exact:true}).click();
  await dialog.getByLabel('Скриншот 1',{exact:true}).setInputFiles({name:'one.png',mimeType:'image/png',buffer:await image('#97551a')});
  await dialog.getByLabel('Скриншот 2',{exact:true}).setInputFiles({name:'two.png',mimeType:'image/png',buffer:await image('#006ab1')});
  if (process.env.BC_DESIGN_SCREENSHOTS) await deputyPage.screenshot({path:process.env.BC_DESIGN_SCREENSHOTS+'/photos.png'});
  await dialog.getByRole('button',{name:'Далее',exact:true}).click();
  await dialog.locator('input[name="cooldown"]').fill('15:51');
  await dialog.getByRole('button',{name:'Далее',exact:true}).click();
  await dialog.getByRole('heading',{name:'Проверка отчёта'}).waitFor();
  await dialog.getByRole('button',{name:'Отправить в Telegram'}).click();
  await deputyPage.getByText('На проверке',{exact:true}).waitFor();

  await ownerPage.reload();
  await ownerPage.getByRole('button',{name:'Проверить отчёты'}).click();
  await ownerPage.getByLabel('Поиск по нику или ID').fill('Missing_Name');
  await ownerPage.getByText('Отчётов пока нет',{exact:true}).waitFor();
  await ownerPage.getByLabel('Поиск по нику или ID').fill('Ivan_Builder');
  await ownerPage.getByRole('button',{name:'Высокие',exact:true}).click();
  await ownerPage.getByText('Отчётов пока нет',{exact:true}).waitFor();
  await ownerPage.getByRole('button',{name:'Средние',exact:true}).click();
  await ownerPage.getByRole('button',{name:/Средняя · Ivan_Builder/}).click();
  dialog = ownerPage.getByRole('dialog');
  await dialog.getByRole('img',{name:'Начало стройки'}).waitFor();
  await dialog.getByRole('img',{name:'Завершение стройки'}).waitFor();
  await dialog.getByRole('button',{name:'Одобрить и начислить премию'}).click();
  await ownerPage.getByText(/Отчёт одобрен · Чистая прибыль/).waitFor();
  await navigation(ownerPage,true,'Выплаты');
  await ownerPage.getByRole('button',{name:'Разрешить',exact:true}).click();
  await ownerPage.getByRole('dialog').getByRole('button',{name:'Разрешить выплату',exact:true}).click();
  await ownerPage.getByRole('button',{name:'Подтвердить',exact:true}).click();
  dialog = ownerPage.getByRole('dialog');
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button',{name:'Подтвердить перевод'}).click();
  await ownerPage.getByText('Выплата подтверждена',{exact:true}).waitFor();
  await navigation(deputyPage,false,'Выплаты');
  await deputyPage.getByText(/Выплачено \d/).waitFor();
  await fits(deputyPage);
  assert.deepEqual(ownerErrors,[]);
  assert.deepEqual(deputyErrors,[]);
});

test('Публичный экран: desktop и Android, навигация и отсутствие закрытых данных', async t => {
  const {app,browser}=await setupBrowser(t);
  for (const [index,options] of [{viewport:{width:1440,height:1000}},devices['Pixel 7']].entries()) {
    const context = await browser.newContext(options);
    const {page,errors} = await open(context,app.url);
    await page.getByRole('heading',{name:'KRISTVAVE'}).waitFor();
    assert.equal(await page.getByRole('link',{name:'Открыть в Telegram'}).getAttribute('href'),'/bot');
    await fits(page);
    if (process.env.BC_SCREENSHOT_PREFIX) await page.screenshot({path:process.env.BC_SCREENSHOT_PREFIX+index+'.png'});
    await navigation(page,index===0,'Отчёты');
    await page.getByText('Требуется вход через Telegram',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
  }
});

test('Заместитель продолжает старый черновик с сохранённым скриншотом', async t => {
  const {app,browser}=await setupBrowser(t);
  const member = await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Draft_Builder',weeklyNorm:5});
  assert.equal(member.status,200,await member.text());
  const draft = await app.call('/reports',deputy,'POST',await form({
    requestId:randomUUID(),kind:'high',account:'BANK-42',balanceBefore:'0',
  },{start:'#112240'}));
  assert.equal(draft.status,200);
  const {id} = await draft.json();
  const savedScreenshot = await image('#112240');
  await app.pool.query(`UPDATE evidence SET bytes=$2, mime='image/png', telegram_file_id=NULL
    WHERE report_id=$1 AND stage='start'`,[id,savedScreenshot]);

  const context = await browser.newContext({...devices['iPhone 13']});
  const {page,errors} = await open(context,app.url,deputy);
  await page.getByRole('button',{name:'Продолжить отчёт',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:'Отчёт о стройке'});
  await dialog.getByRole('button',{name:'Закрыть',exact:true}).click();
  await navigation(page,false,'Отчёты');
  await page.getByRole('button',{name:'Продолжить отчёт',exact:true}).click();
  const next = dialog.getByRole('button',{name:'Далее',exact:true});
  await next.click();
  const account = dialog.getByLabel('Игровой банковский счёт');
  assert.equal(await account.inputValue(),'BANK-42');
  await account.fill('   ');
  await next.click();
  await dialog.getByRole('alert').getByText('Укажите игровой банковский счёт.').waitFor();
  await account.fill('BANK-43');
  await next.click();
  await dialog.getByText('Скриншот сохранён · нажмите для замены').waitFor();
  await dialog.getByLabel('Скриншот 2',{exact:true}).setInputFiles({
    name:'end.png',mimeType:'image/png',buffer:await image('#c13220'),
  });
  await next.click();
  await dialog.getByRole('textbox',{name:'Окончание КД'}).fill('15:51');
  await next.click();
  await dialog.getByRole('img',{name:'Начало стройки'}).waitFor();
  await dialog.getByRole('button',{name:'Отправить в Telegram'}).click();
  await page.getByRole('status').getByText('Отчёт отправлен на проверку').waitFor();
  const row = await app.pool.query('SELECT id, status, account FROM reports');
  assert.deepEqual(row.rows,[{id,status:'submitted',account:'BANK-43'}]);
  const start = await app.call('/reports/'+id+'/evidence/start',deputy);
  assert.equal(start.status,200);
  assert.deepEqual(Buffer.from(await start.arrayBuffer()),savedScreenshot);
  assert.deepEqual(errors,[]);
});

test('Конкурс на телефоне, призы, проверка /time и приглашение',async t=>{
  const {app,browser}=await setupBrowser(t);
  assert.equal((await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Cup_Builder',weeklyNorm:5})).status,200);
  const desktop=await browser.newContext({viewport:{width:1440,height:1000}});
  const {page:ownerPage}=await open(desktop,app.url+'?view=settings',owner);
  const invite=ownerPage.getByRole('textbox',{name:'Ссылка-приглашение в группу'});
  await invite.fill('https://t.me/+FromSettings');
  await ownerPage.getByRole('button',{name:'Сохранить',exact:true}).click();
  await ownerPage.getByText('Настройки сохранены',{exact:true}).waitFor();
  assert.equal((await (await app.call('/owner/settings')).json()).group_invite_url,'https://t.me/+FromSettings');

  await ownerPage.getByRole('textbox',{name:'Название конкурса'}).fill('Строительный кубок');
  await ownerPage.getByRole('spinbutton',{name:'Продолжительность в днях'}).fill('13');
  await ownerPage.getByRole('spinbutton',{name:'Призовой фонд, ₽'}).fill('5000000');
  await ownerPage.getByRole('spinbutton',{name:'1 место, ₽'}).fill('3000000');
  await ownerPage.getByRole('spinbutton',{name:'2 место, ₽'}).fill('1500000');
  await ownerPage.getByRole('spinbutton',{name:'3 место, ₽'}).fill('500000');
  await ownerPage.getByRole('button',{name:'Сохранить конкурс'}).click();
  await ownerPage.getByText('Настройки конкурса сохранены',{exact:true}).waitFor();
  await handleUpdate(app.pool,async()=>undefined as never,botConfig,{update_id:3001,callback_query:{
    id:'start-cup',from:{id:owner},data:'contest:start:custom:'+randomUUID(),message:{chat:{id:owner,type:'private'},message_id:4},
  }});
  const response=await app.call('/reports/complete',deputy,'POST',await form({
    requestId:randomUUID(),kind:'high',account:'BANK-54',cooldown:'12:30',
  },{start:'#a45671',end:'#4d51af'}));
  assert.equal(response.status,200);
  const {id}=await response.json();
  await ownerPage.goto(app.url+'?view=reports&report='+id);
  await ownerPage.getByRole('checkbox',{name:/На обоих скриншотах видно \/time/}).check();
  await ownerPage.getByRole('button',{name:'Одобрить и начислить премию'}).click();
  await ownerPage.getByText(/Отчёт одобрен · Чистая прибыль/).waitFor();

  const mobile=await browser.newContext({...devices['iPhone 13']});
  const {page,errors}=await open(mobile,app.url,deputy);
  await page.locator('.quick-actions').getByRole('button',{name:/Конкурс команды/}).click();
  await page.getByRole('heading',{name:'Строительный кубок'}).waitFor();
  await page.getByRole('heading',{name:'Призовой фонд'}).waitFor();
  await page.getByRole('heading',{name:'Мой результат'}).waitFor();
  await page.getByText('Вы на первом месте',{exact:true}).waitFor();
  assert.match(await page.locator('.forecast-stats').innerText(),/Прогноз приза[\s\S]*3\s000\s000 ₽/);
  if(process.env.BC_DESIGN_SCREENSHOTS) await page.locator('.contest-forecast').screenshot({
    path:process.env.BC_DESIGN_SCREENSHOTS+'/contest-forecast.png',animations:'disabled',scale:'css',
  });
  await page.getByRole('heading',{name:'Таблица участников'}).waitFor();
  await page.getByRole('list',{name:'Баллы участников'}).getByText('Cup_Builder · вы',{exact:true}).waitFor();
  await page.getByText('2 б.',{exact:true}).waitFor();
  await fits(page);
  if (process.env.BC_DESIGN_SCREENSHOTS) await page.screenshot({
    path:process.env.BC_DESIGN_SCREENSHOTS+'/contest-prizes.png',animations:'disabled',scale:'css',
  });
  await page.goto(app.url+'?view=reports&report='+id);
  const dialog=page.getByRole('dialog',{name:'Высокая стройка'});
  await dialog.getByText('BANK-54',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
});

test('Мобильный профиль, календарь и частичная выплата со скрином',async t=>{
  const {app,browser}=await setupBrowser(t);
  await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Mobile_Builder',weeklyNorm:5});
  const response=await app.call('/reports/complete',deputy,'POST',await form({requestId:randomUUID(),kind:'medium',account:'BANK-22',cooldown:'20:15'},{start:'#123abc',end:'#abc123'}));
  const report=await response.json();assert.equal(response.status,200);
  await app.call('/reports/'+report.id+'/review',owner,'POST',{version:1,decision:'approved'});
  const context=await browser.newContext({...devices['iPhone 13']});
  const {page,errors}=await open(context,app.url+'?view=profile',deputy);
  await page.getByRole('heading',{name:'Mobile_Builder',exact:true}).waitFor();
  await page.getByLabel('Сохранённый игровой счёт').fill('BANK-23');
  await page.getByLabel('Напоминать об окончании КД в личном чате').check();
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await page.getByText('Профиль сохранён',{exact:true}).waitFor();
  await fits(page);
  const ownerContext=await browser.newContext({...devices['Pixel 7']});
  const {page:ownerPhone,errors:ownerErrors}=await open(ownerContext,app.url+'?view=payments',owner);
  await ownerPhone.getByRole('button',{name:'Оформить перевод',exact:true}).click();
  const dialog=ownerPhone.getByRole('dialog',{name:'Перевод · Mobile_Builder'});
  await dialog.locator('.payment-choice input').first().check();
  await dialog.getByLabel('Сумма перевода').fill('100000');
  await dialog.getByLabel('Скриншот перевода (необязательно)').setInputFiles({name:'paid.png',mimeType:'image/png',buffer:await image('#456789')});
  await dialog.getByLabel('Я уже перевёл указанную сумму в игре').check();
  if(process.env.BC_DESIGN_SCREENSHOTS)await ownerPhone.screenshot({path:process.env.BC_DESIGN_SCREENSHOTS+'/partial-transfer.png',animations:'disabled'});
  const transferResponse=ownerPhone.waitForResponse(response=>response.url().endsWith('/api/transfers')&&response.request().method()==='POST');
  await dialog.getByRole('button',{name:'Записать фактический перевод'}).click();
  const transferResult=await transferResponse;
  assert.equal(transferResult.status(),200,await transferResult.text());
  await ownerPhone.getByText('Перевод записан',{exact:true}).waitFor();
  const balances=await (await app.call('/balances')).json();assert.equal(balances[0].owed,'150000');
  await ownerPhone.getByRole('button',{name:'Скрин',exact:true}).click();
  await ownerPhone.getByRole('img',{name:'Скриншот перевода'}).waitFor();
  await ownerPhone.getByRole('dialog').getByRole('button',{name:'Закрыть',exact:true}).click();
  await navigation(page,false,'Выплаты');
  await page.getByRole('button',{name:'Не получил перевод',exact:true}).click();
  const dispute=page.getByRole('dialog',{name:'Не получил перевод'});
  await dispute.getByRole('button',{name:'Закрыть',exact:true}).click();
  const {id:transferId}=await transferResult.json();
  await page.goto(app.url+'?view=payments&transfer='+transferId+'&dispute=1');
  await dispute.getByText('BANK-22',{exact:true}).waitFor();
  if(process.env.BC_DESIGN_SCREENSHOTS) await page.screenshot({
    path:process.env.BC_DESIGN_SCREENSHOTS+'/transfer-dispute.png',animations:'disabled',scale:'css',
  });
  await dispute.getByRole('textbox',{name:'Комментарий (необязательно)'}).fill('Проверил: деньги не пришли.');
  await dispute.getByRole('button',{name:'Отправить обращение'}).click();
  await dispute.getByRole('status').getByText(/Обращение #[A-F0-9]+ отправлено/).waitFor();
  await dispute.getByRole('button',{name:'Готово'}).click();
  const transferDetails=page.getByRole('dialog',{name:'Перевод',exact:true});
  await transferDetails.getByText(/Обращение отправлено · #[A-F0-9]+/).waitFor();
  await transferDetails.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.getByText(/Обращение отправлено · #[A-F0-9]+/).waitFor();
  const ticketId=(await (await app.call('/owner/support')).json()).rows[0].id;
  await ownerPhone.goto(app.url+'?view=support&ticket='+ticketId);
  const ticket=ownerPhone.getByRole('dialog',{name:/Обращение #/});
  await ticket.getByText('BANK-22',{exact:true}).waitFor();
  await ticket.getByText('Проверил: деньги не пришли.',{exact:true}).waitFor();
  await ticket.getByRole('button',{name:'Показать скриншот перевода'}).click();
  await ticket.getByRole('img',{name:'Скриншот перевода'}).waitFor();
  await fits(page);
  await ownerPhone.goto(app.url+'?view=analytics');
  await ownerPhone.getByRole('heading',{name:'Календарь активности'}).waitFor();
  await ownerPhone.locator('.active-day').first().click();
  await ownerPhone.getByRole('dialog').getByRole('button',{name:/Средняя · Mobile_Builder/}).click();
  await ownerPhone.getByRole('img',{name:'Начало стройки',exact:true}).waitFor();
  await ownerPhone.locator('.gallery-thumb').first().click();
  const gallery=ownerPhone.getByRole('dialog',{name:'Начало стройки',exact:true});
  await gallery.getByRole('button',{name:'Увеличить',exact:true}).click();
  assert.ok(await gallery.locator('img').evaluate(img=>img.classList.contains('zoomed')));
  await gallery.getByRole('button',{name:'Закрыть',exact:true}).click();
  await fits(ownerPhone);assert.deepEqual(errors,[]);assert.deepEqual(ownerErrors,[]);
});

test('Кабинет адаптируется к телефону, планшету и ПК, а меню доступно с клавиатуры', async t=>{
  const {app,browser}=await setupBrowser(t);
  const context=await browser.newContext({viewport:{width:320,height:667},reducedMotion:'reduce'});
  const {page,errors}=await open(context,app.url,owner);
  const hero=page.locator('.workspace-hero');
  await hero.getByRole('button',{name:'Проверить отчёты'}).waitFor();
  for (const [width,height] of [[320,667],[390,844],[768,1024],[844,390],[1024,768],[1440,900]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>document.fonts.ready);
    await fits(page);
    const title=await hero.getByRole('heading').boundingBox();
    assert.ok(title && title.x>=0 && title.x+title.width<=width);
    if(process.env.BC_DESIGN_SCREENSHOTS && [320,768,1440].includes(width)) {
      await page.screenshot({path:process.env.BC_DESIGN_SCREENSHOTS+'/workspace-'+width+'.png',animations:'disabled'});
    }
  }
  await page.setViewportSize({width:768,height:1024});
  const menu=page.getByRole('button',{name:'Меню',exact:true});
  await menu.focus();
  await page.keyboard.press('Enter');
  const drawer=page.getByRole('dialog',{name:'Меню кабинета'});
  const close=drawer.getByRole('button',{name:'Закрыть меню'});
  await close.waitFor();
  assert.ok(await close.evaluate(node=>document.activeElement===node));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await drawer.getByRole('link',{name:'Telegram-бот'}).evaluate(node=>document.activeElement===node));
  await page.keyboard.press('Escape');
  await drawer.waitFor({state:'hidden'});
  assert.ok(await menu.evaluate(node=>document.activeElement===node));
  await hero.getByRole('button',{name:'Сегодня',exact:true}).click();
  await page.getByRole('heading',{name:'Сводка на сегодня'}).waitFor();
  await page.getByRole('heading',{name:'Срочных задач нет'}).waitFor();
  await fits(page);
  if(process.env.BC_DESIGN_SCREENSHOTS) await page.screenshot({path:process.env.BC_DESIGN_SCREENSHOTS+'/today-768.png',animations:'disabled'});
  assert.equal((await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Today_Builder',weeklyNorm:5})).status,200);
  assert.equal((await app.call('/reports/complete',deputy,'POST',await form({
    requestId:randomUUID(),kind:'medium',account:'BANK-36',cooldown:'12:30',
  },{start:'#531a60',end:'#28b1b8'}))).status,200);
  await page.goto(app.url+'?view=today');
  await page.getByRole('heading',{name:'Отчёты ждут проверки'}).waitFor();
  await page.getByRole('button',{name:'Открыть очередь'}).click();
  assert.equal(await page.getByLabel('Статус отчёта').inputValue(),'submitted');
  await page.getByRole('button',{name:/Средняя · Today_Builder/}).waitFor();
  assert.deepEqual(errors,[]);
});

test('Кабинет повторяет неудачную загрузку и рисует отрицательную прибыль',async t=>{
  const {app,browser}=await setupBrowser(t);
  const context=await browser.newContext();
  let requests=0;
  await context.route(url=>url.pathname==='/api/dashboard',async route=>{
    if(++requests===1) return route.fulfill({status:503,json:{error:'Временный сбой сервера'}});
    const response=await route.fetch();
    const dashboard=await response.json();
    dashboard.points[0].profit='-1200000';
    await route.fulfill({response,json:dashboard});
  });
  const {page,errors}=await open(context,app.url,owner);
  await page.getByText('Временный сбой сервера',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Повторить загрузку'}).click();
  const chart=page.locator('.chart-card');
  await chart.locator('.chart-zero').waitFor({state:'attached'});
  await chart.getByRole('slider',{name:'Выбрать день графика'}).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  assert.match(await chart.locator('output').innerText(),/-1\s200\s000/);
  assert.deepEqual(errors,[]);
});

test('Мобильный черновик сохраняет счёт и фото при потере сети и повторном входе',async t=>{
  const {app,browser}=await setupBrowser(t);
  assert.equal((await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Offline_Builder',weeklyNorm:5})).status,200);
  const context=await browser.newContext({...devices['iPhone 13']});
  const {page,errors}=await open(context,app.url,deputy);
  const openWizard=()=>page.getByRole('button',{name:'Подать отчёт',exact:true}).first().click();
  await page.waitForFunction(()=>performance.getEntriesByType('resource').some(entry=>entry.name.includes('/assets/construction-')&&entry.name.endsWith('.js')));
  await context.setOffline(true);
  await openWizard();
  const dialog=page.getByRole('dialog',{name:'Отчёт о стройке'});
  const next=dialog.getByRole('button',{name:'Далее',exact:true});
  await dialog.getByText('Нет сети',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:/Высокая стройка/}).click();
  await next.click();
  await dialog.getByRole('textbox',{name:'Игровой банковский счёт'}).fill('BANK-OFFLINE');
  await next.click();
  const sharp=(await import('sharp')).default;
  for(const [number,colour] of [[1,'#3053b9'],[2,'#d46632']] as const) {
    await dialog.getByLabel('Скриншот '+number,{exact:true}).setInputFiles({
      name:'offline-'+number+'.jpg',mimeType:'image/jpeg',buffer:await sharp(await image(colour)).jpeg().toBuffer(),
    });
  }
  await next.click();
  await dialog.getByRole('textbox',{name:'Окончание КД'}).fill('18:23');
  await next.click();
  await dialog.getByText('Черновик сохранён на устройстве',{exact:true}).waitFor();
  const send=dialog.getByRole('button',{name:'Отправить в Telegram'});
  assert.equal(await send.isDisabled(),true);
  if(process.env.BC_DESIGN_SCREENSHOTS) await page.screenshot({
    path:process.env.BC_DESIGN_SCREENSHOTS+'/draft-offline.png',animations:'disabled',scale:'css',
  });
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await openWizard();
  assert.equal(await send.isDisabled(),true);
  await dialog.getByRole('img',{name:'Скриншот 2 перед отправкой'}).waitFor();
  await context.setOffline(false);
  await page.reload();
  await page.getByRole('region',{name:'Подача отчёта о стройке'}).getByRole('button',{name:/Средняя стройка/}).click();
  await dialog.getByText('Сохранён другой тип стройки').waitFor();
  await dialog.getByRole('button',{name:'Продолжить черновик'}).click();
  await dialog.getByText('BANK-OFFLINE',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await openWizard();
  await dialog.getByText('BANK-OFFLINE',{exact:true}).waitFor();
  await dialog.getByRole('img',{name:'Скриншот 1 перед отправкой'}).waitFor();
  await send.click();
  await page.getByText('Отчёт отправлен на проверку',{exact:true}).waitFor();
  const reports=(await app.pool.query('SELECT account,kind,cooldown,status FROM reports')).rows;
  assert.deepEqual(reports,[{account:'BANK-OFFLINE',kind:'high',cooldown:'18:23',status:'submitted'}]);
  await openWizard();
  await dialog.getByRole('heading',{name:'Тип стройки'}).waitFor();
  assert.deepEqual(errors,[]);
});

test('Заставка KRISTVAVE ждёт кабинет, поддерживает уменьшение анимации и скрывается после загрузки',async t=>{
  const {app,browser}=await setupBrowser(t);
  const context=await browser.newContext({...devices['iPhone 13']});
  let releaseDashboard!:()=>void;
  const blocked=new Promise<void>(resolve=>{releaseDashboard=resolve;});
  t.after(releaseDashboard);
  await context.route(url=>url.pathname==='/api/dashboard',async route=>{
    await blocked;
    await route.continue();
  });
  const {page,errors}=await open(context,app.url,owner);
  const startup=page.locator('#startup');
  await startup.getByText('Загружаем кабинет KRISTVAVE…',{exact:true}).waitFor();
  const slashes=startup.locator('.startup-slash');
  assert.equal(await slashes.count(),2);
  assert.equal(await slashes.first().evaluate(node=>getComputedStyle(node).animationName),'startup-forge');
  await fits(page);
  const bay=await startup.locator('.startup-lockup').boundingBox();
  assert.ok(bay&&bay.x>=0&&bay.x+bay.width<=(page.viewportSize()?.width??0));
  const scene=await startup.locator('.startup-field').boundingBox();
  assert.ok(bay&&scene&&scene.x+scene.width<bay.x+bay.width);
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await slashes.first().evaluate(node=>getComputedStyle(node).animationName),'none');
  assert.equal(await startup.locator('.startup-orbit').evaluate(node=>getComputedStyle(node,'::after').animationName),'none');
  await page.emulateMedia({reducedMotion:'no-preference'});
  if(process.env.BC_DESIGN_SCREENSHOTS) await page.screenshot({
    path:process.env.BC_DESIGN_SCREENSHOTS+'/logo-startup.png',animations:'disabled',scale:'css',
  });
  releaseDashboard();
  await startup.waitFor({state:'detached'});
  const hero=page.locator('.scenic-hero');
  await hero.getByRole('button',{name:'Проверить отчёты'}).waitFor();
  await page.waitForFunction(()=>document.querySelector('.scenic-hero')?.getAttribute('data-scene')==='playing');
  const transform=await hero.evaluate(node=>getComputedStyle(node,'::before').transform);
  await page.waitForFunction(previous=>{
    const hero=document.querySelector('.scenic-hero');
    return hero&&getComputedStyle(hero,'::before').transform!==previous;
  },transform);
  await hero.locator('.hero-summary,.hero-inner > *').evaluateAll(async elements=>{
    await Promise.all(elements.flatMap(node=>node.getAnimations().map(animation=>animation.finished)));
  });
  if(process.env.BC_DESIGN_SCREENSHOTS) await page.screenshot({
    path:process.env.BC_DESIGN_SCREENSHOTS+'/scenic-cabinet.png',scale:'css',
  });
  const pause=hero.getByRole('button',{name:'Приостановить анимацию фона'});
  await pause.click();
  const play=hero.getByRole('button',{name:'Запустить анимацию фона'});
  await play.waitFor();
  assert.equal(await hero.evaluate(node=>getComputedStyle(node,'::before').animationPlayState),'paused');
  await page.reload();
  await play.waitFor();
  await play.click();
  assert.equal(await hero.evaluate(node=>getComputedStyle(node,'::before').animationPlayState),'running');
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  await page.waitForFunction(()=>document.querySelector('.scenic-hero')?.getAttribute('data-scene')==='paused');
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await hero.evaluate(node=>getComputedStyle(node,'::before').animationName),'none');
  assert.equal(await pause.count(),0);
  assert.deepEqual(errors,[]);
});

test('Очередь отделяет отложенные отчёты и сбрасывает несовместимые фильтры',async t=>{
  const {app,browser}=await setupBrowser(t);
  assert.equal((await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Later_Builder',weeklyNorm:2})).status,200);
  const saved=await app.call('/reports/complete',deputy,'POST',await form({
    requestId:randomUUID(),kind:'medium',account:'BANK-55',cooldown:'18:30',
  },{start:'#8594af',end:'#302090'}));
  assert.equal(saved.status,200);
  const {id}=await saved.json();
  const date=new Date(Date.now()+2*86400000).toISOString().slice(0,10);
  assert.equal((await app.call('/reports/'+id+'/defer',owner,'POST',{version:1,date})).status,200);
  const context=await browser.newContext({viewport:{width:320,height:667},reducedMotion:'reduce'});
  const {page,errors}=await open(context,app.url,owner);
  const hero=page.locator('.workspace-hero');
  await hero.getByText('Нет срочных отчётов').waitFor();
  await hero.getByRole('button',{name:/Отложено · 1/}).click();
  await page.getByRole('button',{name:/Средняя · Later_Builder/}).waitFor();
  const later=page.getByRole('checkbox',{name:/Отложенные отчёты/});
  const unpaid=page.getByRole('checkbox',{name:/Остаток к выплате/});
  assert.ok(await later.isChecked());
  await unpaid.check();
  assert.ok(!await later.isChecked());
  assert.equal(await page.getByLabel('Статус отчёта').inputValue(),'approved');
  await page.getByText('Отчётов пока нет',{exact:true}).waitFor();
  await page.getByLabel('Статус отчёта').selectOption('submitted');
  assert.ok(!await unpaid.isChecked());
  await page.getByRole('button',{name:'Сбросить фильтры'}).click();
  await page.getByRole('button',{name:/Средняя · Later_Builder/}).waitFor();
  await fits(page);
  assert.deepEqual(errors,[]);
});
