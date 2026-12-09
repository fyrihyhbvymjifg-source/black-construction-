import { TelegramError, type TelegramCall, type Update } from './bot.js';

type Button = {text:string;callback_data:string} | {text:string;web_app:{url:string}};
type Screen = {text:string;reply_markup?:{inline_keyboard:Button[][]}};
type Callback = NonNullable<Update['callback_query']>;

export const backToMenu = {text:'⬅ Назад в меню',callback_data:'menu:home'};

export function cabinetButton(publicUrl:string,label:string,view?:string,reportId?:string) {
  const url = new URL(publicUrl);
  if(view==='construction') url.searchParams.set('flow','construction');
  else if(view) url.searchParams.set('view',view);
  if(reportId) url.searchParams.set('report',reportId);
  return {text:label,web_app:{url:url.href}};
}

export async function showBotScreen(send:TelegramCall,chatId:number|string,screen:Screen,callback?:Callback) {
  if(!callback) {
    await send('sendMessage',{chat_id:chatId,...screen});
    return;
  }
  const message=callback.message;
  const answer={callback_query_id:callback.id};
  if(message?.chat.type!=='private' || String(message.chat.id)!==String(chatId) || !message.message_id) {
    await send('answerCallbackQuery',{...answer,text:'Откройте меню через /start.',show_alert:true});
    return;
  }
  try {
    await send('editMessageText',{chat_id:chatId,message_id:message.message_id,...screen});
  } catch(error) {
    if(!(error instanceof TelegramError) || ![400,403].includes(error.apiCode)) throw error;
    if(!/message is not modified/i.test(error.description??'')) {
      await send('answerCallbackQuery',{...answer,text:'Этот экран устарел. Откройте меню через /start.',show_alert:true});
      return;
    }
  }
  await send('answerCallbackQuery',answer);
}

export function candidateMenu():Screen {
  return {
    text:'KRISTVAVE · Строительная компания на BLACK RUSSIA\n\nХочешь стать заместителем? Заполни короткую заявку: игровой ник, опыт и доступное время. Решение принимает владелец.',
    reply_markup:{inline_keyboard:[
      [{text:'Подать заявку на заместителя',callback_data:'apply'}],
      [{text:'Как это работает',callback_data:'guide:how'},{text:'Премии и выплаты',callback_data:'guide:pay'}],
      [{text:'Как подать отчёт',callback_data:'guide:report'}],
    ]},
  };
}

export function memberMenu(publicUrl:string,role:'owner'|'deputy',more=false,training=false):Screen {
  const owner=role==='owner';
  const button=(label:string,view?:string)=>cabinetButton(publicUrl,label,view);
  const actions:Button[][]=more
    ? [
      [{text:'🏆 Конкурс',callback_data:'contest:menu'},{text:'❓ Инструкция',callback_data:'guide:report'}],
      ...(owner?[
        [button('👥 Заместители','team'),button('⚙️ Настройки','settings')],
        [{text:'💰 Прибыль',callback_data:'finance:summary'},button('Управление','operations')],
        [{text:'📊 Активность бота',callback_data:'activity:today'}],
      ]:[
        [{text:'📋 Мои отчёты',callback_data:'desk:reports:all:0'},button('💳 Мой счёт','profile')],
        [{text:'📝 Отчёт в чате',callback_data:'report:resume'},{text:'Условия выплат',callback_data:'guide:pay'}],
        [button('Все отчёты','reports')],
      ]),
      [backToMenu],
    ]
    : owner?[
      [button('📋 Проверить отчёты','review'),button('📣 Рассылки','broadcasts')],
      [button('💳 Выплаты','payments'),button('📊 Кабинет')],
      [{text:'Ещё',callback_data:'menu:more'}],
    ]:[
      [button('📝 Подать отчёт','construction')],
      [button('📊 Кабинет'),button('💳 Мои выплаты','payments')],
      ...(training?[[button('🎓 Пройти обучение','training')]]:[]),
      [{text:'Ещё',callback_data:'menu:more'}],
    ];
  return {
    text:more?'KRISTVAVE · Ещё\n\nВыберите раздел.'
      :'KRISTVAVE\nСтроительная компания на BLACK RUSSIA\n\n'+(owner?'Отчёты, выплаты и связь с командой.':'Подайте отчёт или проверьте свои начисления.'),
    reply_markup:{inline_keyboard:actions},
  };
}
