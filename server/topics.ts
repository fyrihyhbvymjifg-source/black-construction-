import type { Pool } from 'pg';
import type { TelegramCall } from './bot.js';
import { Problem } from './auth.js';
import { audit, transaction } from './domain.js';

// A company row lock serializes setup across worker and owner requests.
// Each successful creation commits separately, so a later permission failure preserves prior work.
export async function ensureTopics(pool:Pool,send:TelegramCall,actor='system') {
  for(const [field,name] of [['reports_topic','📝 Отчёты'],['payments_topic','💳 Выплаты'],['stats_topic','📊 Сводки']] as const) {
    await transaction(pool,async db=>{
      const settings=(await db.query('SELECT * FROM company FOR UPDATE')).rows[0];
      if(!settings.group_id) throw new Problem(409,'Сначала отправьте /setup в группе компании.');
      if(settings[field] && settings[field]!==1) return;
      try {
        const chat=await send<{is_forum?:boolean}>('getChat',{chat_id:settings.group_id});
        if(!chat?.is_forum) throw new Problem(409,'В группе нужно включить темы. Затем повторите /темы.');
        const topic=await send<{message_thread_id:number}>('createForumTopic',{chat_id:settings.group_id,name});
        if(!topic?.message_thread_id || topic.message_thread_id===1) throw new Error('Invalid topic');
        await db.query(`UPDATE company SET ${field}=$1`,[topic.message_thread_id]);
        await audit(db,actor,'Тема Telegram создана',{groupId:settings.group_id,topic:topic.message_thread_id,name});
      }catch(error){
        if(error instanceof Problem)throw error;
        throw new Problem(503,'Не удалось создать тему. Выдайте боту право «Управление темами» и повторите /темы. В General сводки не отправляются.');
      }
    });
  }
}
