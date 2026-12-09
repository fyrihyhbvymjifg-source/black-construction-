import { TelegramError, type TelegramCall, type Update } from './bot.js';

type Button = {text:string;callback_data:string} | {text:string;web_app:{url:string}};
type Screen = {text:string;reply_markup?:{inline_keyboard:Button[][]}};
type Callback = NonNullable<Update['callback_query']>;

export const backToMenu = {text:'⬅ Назад в меню',callback_data:'menu:home'};

export function cabinetButton(publicUrl:string,label:string,view?:string,reportId?:string) {
  const url = new URL(publicUrl);
  if(view==='construction') url.searchParams.set('flow','construction');
  else if(view==='training') url.searchParams.set('training','assigned');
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
    text:'🏗 Строительная компания Kristvave\n\nХочешь стать заместителем? Заполни короткую заявку: игровой ник, опыт и доступное время. Решение принимает владелец.',
    reply_markup:{inline_keyboard:[
      [{text:'Подать заявку на заместителя',callback_data:'apply'}],
      [{text:'Как это работает',callback_data:'guide:how'},{text:'Премии и выплаты',callback_data:'guide:pay'}],
      [{text:'Как подать отчёт',callback_data:'guide:report'}],
    ]},
  };
}

/** The first screen stays at two actions per row, even on narrow Telegram clients. */
export function memberMenu(publicUrl:string,role:'owner'|'deputy',hasAssignedLesson=false):Screen {
  const owner=role==='owner';
  const button=(label:string,view?:string):Button=>cabinetButton(publicUrl,label,view);
  const rows:Button[][]=owner
    ? [
      [button('📋 Проверить отчёты','review'),button('📣 Рассылки','broadcasts')],
      [button('💳 Выплаты','payments'),button('📊 Кабинет')],
    ] : [
      [button('📝 Подать отчёт','construction'),button('📊 Кабинет')],
    ];
  if(!owner && hasAssignedLesson) rows.push([button('🎓 Пройти обучение','training')]);
  rows.push([{text:'••• Ещё',callback_data:'menu:more'}]);
  return {
    text:'BLACK CONSTRUCTION\nСтроительная компания Kristvave\n\n'+
      (owner?'Проверка отчётов, рассылки и выплаты.':'Отчёты, начисления и история.'),
    reply_markup:{inline_keyboard:rows},
  };
}

/** Less-used routes share the same edited chat message instead of filling the chat. */
export function memberMoreMenu(publicUrl:string,role:'owner'|'deputy'):Screen {
  const owner=role==='owner';
  const button=(label:string,view?:string):Button=>cabinetButton(publicUrl,label,view);
  const rows:Button[][]=[
    [{text:'📖 Инструкция',callback_data:'guide:report'},{text:'💰 Условия выплат',callback_data:'guide:pay'}],
    [{text:'🏆 Конкурс',callback_data:'contest:menu'},owner?button('👥 Команда','team'):button('👤 Профиль','profile')],
  ];
  if(owner) {
    rows.push(
      [{text:'📈 Прибыль',callback_data:'finance:summary'},button('⚙️ Настройки','settings')],
      [button('🗂 История','history'),{text:'📊 Активность',callback_data:'activity:today'}],
      [button('📌 Сегодня','today'),button('🧰 Управление','operations')],
    );
  } else {
    rows.push(
      [{text:'🕘 История отчётов',callback_data:'desk:reports:all:0'},{text:'📝 Отчёт в чате',callback_data:'report:resume'}],
      [button('💳 Мои выплаты','payments'),button('📋 Все отчёты','reports')],
    );
  }
  rows.push([backToMenu]);
  return {
    text:'BLACK CONSTRUCTION\nСтроительная компания Kristvave\n\nДругие разделы',
    reply_markup:{inline_keyboard:rows},
  };
}
