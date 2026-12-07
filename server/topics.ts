import type { Pool } from 'pg';
import { TelegramError, type TelegramCall } from './bot.js';
import { Problem } from './auth.js';
import { audit, transaction } from './domain.js';

// A company row lock serializes setup across worker and owner requests.
// Each successful creation commits separately, so a later permission failure preserves prior work.
export async function ensureTopics(pool:Pool,send:TelegramCall,actor='system',verifyExisting=false) {
  const result:{name:string;status:'created'|'kept'|'unverified'}[]=[];
  for(const [field,name] of [['reports_topic','📝 Отчёты'],['payments_topic','💳 Выплаты'],['stats_topic','📊 Сводки']] as const) {
    const status=await transaction(pool,async db=>{
      const settings=(await db.query('SELECT * FROM company FOR UPDATE')).rows[0];
      if(!settings.group_id) throw new Problem(409,'Сначала отправьте /setup в группе компании.');
      if(settings[field] && settings[field]!==1) {
        if(!verifyExisting) return 'kept';
        try {
          await send('sendChatAction',{chat_id:settings.group_id,message_thread_id:settings[field],action:'typing'});
          return 'kept';
        } catch(error) {
          if(!(error instanceof TelegramError) || error.apiCode!==400 ||
            !/message thread not found|topic not found/i.test(error.description??'')) return 'unverified';
        }
      }
      try {
        const chat=await send<{is_forum?:boolean}>('getChat',{chat_id:settings.group_id});
        if(!chat?.is_forum) throw new Problem(409,'В группе нужно включить темы. Затем повторите /чаты.');
        const topic=await send<{message_thread_id:number}>('createForumTopic',{chat_id:settings.group_id,name});
        if(!topic?.message_thread_id || topic.message_thread_id===1) throw new Error('Invalid topic');
        await db.query(`UPDATE company SET ${field}=$1`,[topic.message_thread_id]);
        await audit(db,actor,'Тема Telegram создана',{groupId:settings.group_id,topic:topic.message_thread_id,name});
        return 'created';
      }catch(error){
        if(error instanceof Problem)throw error;
        throw new Problem(503,'Не удалось создать тему. Проверьте право «Управление темами» у бота и повторите /чаты.');
      }
    });
    result.push({name,status});
  }
  return result;
}
