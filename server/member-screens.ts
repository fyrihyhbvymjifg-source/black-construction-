import type { Pool } from 'pg';
import { Problem } from './auth.js';
import { backToMenu, cabinetButton, showBotScreen } from './bot-menu.js';
import type { TelegramCall, Update } from './bot.js';
import { actorFor } from './domain.js';

const statusLabels={
  active:'Черновик',submitted:'На проверке',revision:'На доработке',approved:'Одобрен',rejected:'Отклонён',
} as const;
type Status=keyof typeof statusLabels;
type Filter=Status|'all';
type Screen=Parameters<typeof showBotScreen>[2];

const reportsCommands=new Set(['/моиотчеты','/отчеты','/reports']);
const rub=(amount:string|number)=>Number(amount).toLocaleString('ru-RU')+' ₽';

async function reportsScreen(pool:Pool,user:string,publicUrl:string,filter:Filter,page:number):Promise<Screen> {
  const size=5;
  const {rows}=await pool.query<{
    id:string;kind:'high'|'medium';status:Status;date:string;amount:string|null;remaining:string|null;
  }>(`SELECT r.id,r.kind,r.status,to_char(coalesce(r.submitted_at,r.started_at) AT TIME ZONE c.timezone,'DD.MM HH24:MI') AS date,
      p.amount,p.amount-p.paid_amount AS remaining FROM reports r
      LEFT JOIN payouts p ON p.report_id=r.id CROSS JOIN company c
      WHERE r.deputy_id=$1 AND ($2='all' OR r.status=$2)
      ORDER BY coalesce(r.submitted_at,r.started_at) DESC,r.id DESC LIMIT $3 OFFSET $4`,[user,filter,size+1,page*size]);
  const entries=rows.slice(0,size);
  const pagination=[
    ...(page>0?[{text:'‹ Назад',callback_data:`desk:reports:${filter}:${page-1}`}]:[]),
    ...(rows.length>size?[{text:'Вперёд ›',callback_data:`desk:reports:${filter}:${page+1}`}]:[]),
  ];
  return {
    text:[`📋 Мои отчёты · ${filter==='all'?'Все статусы':statusLabels[filter]} · стр. ${page+1}`,'',
      ...entries.map(row=>{
        const title=`#${row.id.slice(0,8).toUpperCase()} · ${row.kind==='high'?'Высокая':'Средняя'} · ${row.date}`;
        const owed=row.amount&&row.remaining!==null
          ? Number(row.remaining)>0?' · Остаток '+rub(row.remaining):' · Выплачено' : '';
        return title+'\n'+statusLabels[row.status]+owed;
      }),
      ...(!entries.length?['На этой странице отчётов нет.']:[]),
    ].join('\n'),
    reply_markup:{inline_keyboard:[
      [{text:'Все',callback_data:'desk:reports:all:0'},{text:'На проверке',callback_data:'desk:reports:submitted:0'},{text:'Доработка',callback_data:'desk:reports:revision:0'}],
      [{text:'Черновики',callback_data:'desk:reports:active:0'},{text:'Одобрены',callback_data:'desk:reports:approved:0'},{text:'Отклонены',callback_data:'desk:reports:rejected:0'}],
      ...entries.map(row=>[cabinetButton(publicUrl,'Открыть #'+row.id.slice(0,8).toUpperCase(),'reports',row.id)]),
      ...(pagination.length?[pagination]:[]),[backToMenu],
    ]},
  };
}

export async function handleMemberScreen(pool:Pool,send:TelegramCall,owner:string,publicUrl:string,update:Update) {
  const callback=update.callback_query;
  const message=update.message;
  const command=message?.text?.trim().split(/\s/)[0].split('@')[0].toLowerCase().replaceAll('ё','е');
  const action=callback?.data??(reportsCommands.has(command??'')?'desk:reports:all:0':undefined);
  if(!action?.startsWith('desk:reports:')) return false;
  const chat=callback?.message?.chat??message?.chat;
  const id=String(callback?.from.id??message?.from?.id??'');
  if(chat?.type!=='private'||String(chat.id)!==id) {
    if(callback) await send('answerCallbackQuery',{callback_query_id:callback.id,text:'Откройте личный чат с ботом.',show_alert:true});
    return true;
  }
  try {
    const actor=await actorFor(pool,{id,name:''},owner);
    if(actor.role==='owner') throw new Problem(403,'Личный список отчётов доступен заместителям. Для проверки откройте кабинет.');
    const match=/^desk:reports:(all|active|submitted|revision|approved|rejected):(\d{1,4})$/.exec(action);
    if(!match) throw new Problem(400,'Экран отчётов устарел. Откройте /reports.');
    const screen=await reportsScreen(pool,id,publicUrl,match[1] as Filter,Number(match[2]));
    await showBotScreen(send,chat.id,screen,callback);
  } catch(error) {
    if(!(error instanceof Problem)) throw error;
    if(callback) await send('answerCallbackQuery',{callback_query_id:callback.id,text:error.message,show_alert:true});
    else await send('sendMessage',{chat_id:chat.id,text:error.message});
  }
  return true;
}
