import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, devices, type BrowserContext, type Page } from 'playwright';
import { deputy, image, owner, setup, signed } from './helpers.js';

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

test('Веб-интерфейс: кабинет владельца, мобильная стройка и выплата', async t => {
  const app = await setup();
  t.after(app.close);
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined, args:['--no-sandbox']});
  t.after(()=>browser.close());

  const desktop = await browser.newContext({viewport:{width:1440,height:1000}});
  const {page:ownerPage,errors:ownerErrors} = await open(desktop,app.url,owner);
  await ownerPage.getByRole('button',{name:'Проверить отчёты'}).waitFor();
  await fits(ownerPage);
  await ownerPage.getByRole('button',{name:'Аналитика Доходы и результаты'}).click();
  await ownerPage.getByRole('heading',{name:'Результаты компании'}).waitFor();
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
  const app = await setup();
  t.after(app.close);
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined, args:['--no-sandbox']});
  t.after(()=>browser.close());
  for (const [index,options] of [{viewport:{width:1440,height:1000}},devices['Pixel 7']].entries()) {
    const context = await browser.newContext(options);
    const {page,errors} = await open(context,app.url);
    await page.getByRole('heading',{name:'BLACK CONSTRUCTION'}).waitFor();
    assert.equal(await page.getByRole('link',{name:'Открыть в Telegram'}).getAttribute('href'),'https://t.me/BlackConstructionManagerBot');
    await fits(page);
    if (process.env.BC_SCREENSHOT_PREFIX) await page.screenshot({path:process.env.BC_SCREENSHOT_PREFIX+index+'.png'});
    await navigation(page,index===0,'Отчёты');
    await page.getByText('Требуется вход через Telegram',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
  }
});

test('Мобильный профиль, календарь и частичная выплата со скрином',async t=>{
  const app=await setup();t.after(app.close);
  const {form}=await import('./helpers.js');
  const {randomUUID}=await import('node:crypto');
  await app.call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Mobile_Builder',weeklyNorm:5});
  const response=await app.call('/reports/complete',deputy,'POST',await form({requestId:randomUUID(),kind:'medium',account:'BANK-22',cooldown:'20:15'},{start:'#123abc',end:'#abc123'}));
  const report=await response.json();assert.equal(response.status,200);
  await app.call('/reports/'+report.id+'/review',owner,'POST',{version:1,decision:'approved'});
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox']});t.after(()=>browser.close());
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
