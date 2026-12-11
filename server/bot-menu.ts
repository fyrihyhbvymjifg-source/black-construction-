import { TelegramError, type TelegramCall, type Update } from './bot.js';

type Button = {text:string;callback_data:string} | {text:string;web_app:{url:string}};
type Screen = {text:string;reply_markup?:{inline_keyboard:Button[][]}};
type Callback = NonNullable<Update['callback_query']>;

export const backToMenu = {text:'⬅ Назад в меню',callback_data:'menu:home'};

export function cabinetButton(publicUrl:string,label:string,view?:string,reportId?:string,section?:string) {
  const url = new URL(publicUrl);
  if(view==='construction') url.searchParams.set('flow','construction');
  else if(view) url.searchParams.set('view',view);
  if(reportId) url.searchParams.set('report',reportId);
  if(section) url.searchParams.set('section',section);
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

type MenuRole='owner'|'deputy'|'candidate';
const chatActions=new Map<string,{command:string;role?:MenuRole}>([
  ['📨 Подать заявку',{command:'/заявка',role:'candidate'}],
  ['📋 Статус заявки',{command:'/статусзаявки'}],
  ['❓ Как это работает',{command:'/каквступить'}],
  ['❓ Инструкция',{command:'/help'}],
  ['💰 Условия выплат',{command:'/условиявыплат'}],
  ['🏆 Конкурс',{command:'/contest'}],
  ['💰 Прибыль',{command:'/прибыль',role:'owner'}],
  ['👀 Активность бота',{command:'/activity',role:'owner'}],
  ['🧩 Проверить темы',{command:'/чаты',role:'owner'}],
  ['💬 Отчёт в чате',{command:'/отчёт',role:'deputy'}],
  ['📂 Список в чате',{command:'/reports',role:'deputy'}],
]);
export const keyboardMore='⋯ Ещё';
export const keyboardBack='⬅️ Назад';
export function replyKeyboardAction(text:string) { return chatActions.get(text); }

type MenuOptions = {
  training?:{step:number};reviewer?:boolean;
};
type Key={text:string; app?:{view?:string;section?:string}};

function replyRows(role:MenuRole,more:boolean,{training,reviewer}:MenuOptions) {
  const key=(text:string):Key=>({text});
  const app=(text:string,view?:string,section?:string):Key=>({text,app:{view,section}});
  const cabinet=[app('📊 Кабинет'),app('📅 Сегодня','today')];
  const help=[key('🏆 Конкурс'),key('❓ Инструкция')];
  const back=[key(keyboardBack)];
  return role==='candidate'?[
    [key('📨 Подать заявку'),key('📋 Статус заявки')],
    [key('❓ Как это работает'),key('💰 Условия выплат')],
  ]:role==='owner'?more?[
    [app('📂 Журнал отчётов','reports'),app('📨 Заявки','team','applications')],
    [app('⏳ Неактивные','team','inactivity'),app('📌 Объявление','broadcasts','announcement')],
    [key('💰 Прибыль'),app('📈 Аналитика','analytics')],
    [key('👀 Активность бота'),app('🛠️ Управление','operations')],
    [app('💬 Обращения','support'),app('🕓 История действий','history')],
    [app('⚙️ Настройки','settings'),key('🧩 Проверить темы')],help,back,
  ]:[
    [app('📋 Проверить отчёты','review'),app('📣 Рассылки','broadcasts')],
    [app('💳 Выплаты','payments'),app('👥 Заместители','team')],
    cabinet,[key(keyboardMore)],
  ]:more?[
    [key('💬 Отчёт в чате'),key('📂 Список в чате')],
    [app('📈 Моя статистика','analytics'),key('💰 Условия выплат')],
    help,...(reviewer?[[app('🔍 Проверка команды','reviewer')]]:[]),back,
  ]:[
    [app('📝 Подать отчёт','construction'),app('📋 Мои отчёты','reports')],
    [app('💳 Мои выплаты','payments'),app('🏦 Мой счёт','profile')],
    cabinet,[...(training?[app(training.step>0?'🎓 Продолжить обучение':'🎓 Пройти обучение','training')]:[]),key(keyboardMore)],
  ];
}

const appLabels = new Set([
  ...replyRows('owner',false,{}), ...replyRows('owner',true,{}),
  ...replyRows('deputy',false,{training:{step:0}}), ...replyRows('deputy',false,{training:{step:1}}),
  ...replyRows('deputy',true,{reviewer:true}),
].flat().filter(key=>key.app).map(key=>key.text));

export function isReplyAppKey(text:string) {return appLabels.has(text);}

export function replyAppScreen(publicUrl:string,text:string,role:MenuRole,options:MenuOptions):Screen|undefined {
  const key=[...replyRows(role,false,options),...replyRows(role,true,options)].flat().find(key=>key.text===text);
  if(!key?.app) return;
  const {view,section}=key.app;
  return {
    text,
    reply_markup:{inline_keyboard:[[cabinetButton(publicUrl,'Открыть в кабинете',view,undefined,section)]]},
  };
}

export function replyMenu(publicUrl:string,role:MenuRole,more=false,options:MenuOptions={}) {
  // Telegram launches reply-keyboard Web Apps without signed user data.
  const keyboard=replyRows(role,more,options).map(row=>row.map(({text})=>({text})));
  return {
    text:role==='candidate'?candidateMenu().text:more?'KRISTVAVE · Ещё\nВыберите раздел или нажмите «Назад».':
      role==='owner'?'KRISTVAVE · Владелец\nПроверка отчётов, выплаты и команда.':'KRISTVAVE · Заместитель\nПодайте отчёт или проверьте свои начисления.',
    reply_markup:{keyboard,input_field_placeholder:role==='candidate'?'Заявка или вопрос':more?'Выберите раздел или вернитесь назад':'Выберите действие в меню',resize_keyboard:true,one_time_keyboard:false,is_persistent:false},
  };
}
