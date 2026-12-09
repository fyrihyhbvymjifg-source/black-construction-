import type { Request, RequestHandler, Router } from 'express';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { Problem } from './auth.js';
import { TelegramError, type TelegramCall, type Update } from './bot.js';
import { audit, transaction } from './domain.js';

const idSchema=z.uuid();
const settingsSchema=z.object({
  text:z.string().trim().min(1).max(900),
  members:z.array(z.string().regex(/^[1-9]\d{0,15}$/)).max(500).nullable(),
  options:z.array(z.string().trim().min(1).max(40)).max(6).refine(values=>new Set(values).size===values.length),
  confirmRead:z.boolean(),
  allowReply:z.boolean(),
  multiple:z.boolean(),
  priority:z.boolean(),
  scheduledAt:z.iso.datetime({local:true}).nullable(),
  closesAt:z.iso.datetime({local:true}).nullable(),
});

type Broadcast={
  id:string;text:string;photo:Buffer|null;members:string[]|null;options:string[];
  confirm_read:boolean;allow_reply:boolean;multiple:boolean;priority:boolean;
  scheduled_at:Date|null;closes_at:Date|null;sent_at:Date|null;cancelled_at:Date|null;
};
type Task='broadcast_send'|'broadcast_remind'|'broadcast_reply'|'broadcast_preview';

async function lockedBroadcast(db:PoolClient,id:string):Promise<Broadcast> {
  const {rows}=await db.query<Broadcast>('SELECT * FROM broadcasts WHERE id=$1 FOR UPDATE',[id]);
  if(!rows[0]) throw new Problem(404,'Рассылка не найдена.');
  return rows[0];
}

async function queue(db:PoolClient,key:string,kind:Task,data:object,at:Date|null=null) {
  await db.query(`INSERT INTO outbox(event_key,kind,data,available_at)
    VALUES($1,$2,$3,coalesce($4,now())) ON CONFLICT(event_key) DO NOTHING`,[key,kind,data,at]);
}

export function registerBroadcasts(owner:Router,pool:Pool|null,upload:RequestHandler,
  screenshot:(req:Request,name:string)=>Promise<{bytes:Buffer}|undefined>,download:(id:string)=>Promise<Buffer>) {
  owner.get('/broadcasts/members',async(_req,res)=>{
    res.json((await pool!.query("SELECT telegram_id,nickname,brigade FROM deputies WHERE NOT blocked AND removed_at IS NULL ORDER BY lower(nickname)")).rows);
  });
  owner.get('/broadcasts',async(_req,res)=>{
    const {rows}=await pool!.query(`SELECT b.id,b.text,b.sent_at,b.scheduled_at,b.cancelled_at,b.closes_at,b.created_at,
      count(d.deputy_id)::int AS total,count(*) FILTER(WHERE d.sent_at IS NOT NULL)::int AS delivered
      FROM broadcasts b LEFT JOIN broadcast_deliveries d ON d.broadcast_id=b.id GROUP BY b.id
      ORDER BY b.created_at DESC LIMIT 50`);
    res.json(rows);
  });
  owner.get('/broadcasts/:id',async(req,res)=>{
    const id=idSchema.parse(req.params.id);
    const [main,recipients,replies]=await Promise.all([
      pool!.query(`SELECT id,text,photo IS NOT NULL AS has_photo,members,options,confirm_read,allow_reply,multiple,priority,
        scheduled_at,closes_at,sent_at,cancelled_at FROM broadcasts WHERE id=$1`,[id]),
      pool!.query(`SELECT d.*,p.nickname,NOT p.blocked AND p.removed_at IS NULL AS active
        FROM broadcast_deliveries d JOIN deputies p ON p.telegram_id=d.deputy_id
        WHERE broadcast_id=$1 ORDER BY lower(p.nickname),d.deputy_id`,[id]),
      pool!.query(`SELECT id,deputy_id,body,from_owner,photo_file_id IS NOT NULL AS has_photo,created_at
        FROM broadcast_replies WHERE broadcast_id=$1 ORDER BY id DESC LIMIT 500`,[id]),
    ]);
    if(!main.rows[0]) throw new Problem(404,'Рассылка не найдена.');
    res.json({...main.rows[0],recipients:recipients.rows,replies:replies.rows.reverse()});
  });
  owner.get('/broadcasts/:id/photo',async(req,res)=>{
    const {rows}=await pool!.query('SELECT photo FROM broadcasts WHERE id=$1',[idSchema.parse(req.params.id)]);
    if(!rows[0]?.photo) throw new Problem(404,'Фото нет.');
    res.type('image/jpeg').send(rows[0].photo);
  });
  owner.get('/broadcasts/:id/replies/:reply/photo',async(req,res)=>{
    const reply=z.string().regex(/^\d{1,18}$/).parse(req.params.reply);
    const {rows}=await pool!.query('SELECT photo_file_id FROM broadcast_replies WHERE broadcast_id=$1 AND id=$2',
      [idSchema.parse(req.params.id),reply]);
    if(!rows[0]?.photo_file_id) throw new Problem(404,'Фото нет.');
    res.type('image/jpeg').send(await download(rows[0].photo_file_id));
  });
  owner.put('/broadcasts/:id',upload,async(req,res)=>{
    const id=idSchema.parse(req.params.id);
    const decoded=z.string().transform((value,ctx)=>{
      try {return JSON.parse(value) as unknown;}
      catch {ctx.addIssue({code:'custom',message:'Проверьте параметры рассылки.'});return z.NEVER;}
    }).pipe(settingsSchema);
    const data=decoded.parse(req.body.settings);
    const photo=await screenshot(req,'photo');
    const saved=await pool!.query(`INSERT INTO broadcasts(id,text,members,options,confirm_read,allow_reply,multiple,priority,scheduled_at,closes_at,photo)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamp AT TIME ZONE (SELECT timezone FROM company),
        $10::timestamp AT TIME ZONE (SELECT timezone FROM company),$11)
      ON CONFLICT(id) DO UPDATE SET text=excluded.text,members=excluded.members,options=excluded.options,
        confirm_read=excluded.confirm_read,allow_reply=excluded.allow_reply,multiple=excluded.multiple,priority=excluded.priority,
        scheduled_at=excluded.scheduled_at,closes_at=excluded.closes_at,photo=CASE WHEN $12 THEN NULL ELSE coalesce(excluded.photo,broadcasts.photo) END
      WHERE broadcasts.sent_at IS NULL RETURNING id`,
    [id,data.text,data.members,JSON.stringify(data.options),data.confirmRead,data.allowReply,data.multiple,data.priority,
      data.scheduledAt,data.closesAt,photo?.bytes,req.body.removePhoto==='1']);
    if(!saved.rowCount) throw new Problem(409,'Рассылка уже запущена.');
    res.json({id});
  });
  owner.post('/broadcasts/:id/:action',async(req,res)=>{
    const id=idSchema.parse(req.params.id);
    const action=z.enum(['send','preview','cancel','remind','retry','close','reply','copy']).parse(req.params.action);
    const actor:string=res.locals.actor.id;
    const result=await transaction(pool!,async db=>{
      const broadcast=await lockedBroadcast(db,id);
      if(action==='copy') {
        const {rows}=await db.query(`INSERT INTO broadcasts(id,text,members,options,confirm_read,allow_reply,multiple,priority,photo)
          SELECT gen_random_uuid(),text,members,options,confirm_read,allow_reply,multiple,priority,photo FROM broadcasts WHERE id=$1 RETURNING id`,[id]);
        return {id:rows[0].id};
      }
      if(action==='preview') {
        await queue(db,'broadcast-preview:'+id+':'+Date.now(),'broadcast_preview',{id,actor});
        return {ok:true};
      }
      if(action==='cancel') {
        await db.query('UPDATE broadcasts SET cancelled_at=coalesce(cancelled_at,now()) WHERE id=$1',[id]);
        return {ok:true};
      }
      if(action==='close') {
        await db.query('UPDATE broadcasts SET closes_at=now() WHERE id=$1',[id]);
        return {ok:true};
      }
      if(broadcast.cancelled_at) throw new Problem(409,'Рассылка отменена.');
      if(action==='send') {
        if(broadcast.sent_at) return {ok:true};
        if(broadcast.closes_at&&broadcast.closes_at.getTime()<=Math.max(Date.now(),broadcast.scheduled_at?.getTime()??0)) {
          throw new Problem(400,'Сбор ответов должен завершаться после отправки.');
        }
        const {rows}=await db.query(`INSERT INTO broadcast_deliveries(broadcast_id,deputy_id)
          SELECT $1,telegram_id FROM deputies WHERE NOT blocked AND removed_at IS NULL
          AND ($2::text[] IS NULL OR telegram_id=ANY($2)) RETURNING deputy_id`,[id,broadcast.members]);
        if(!rows.length) throw new Problem(400,'Выберите хотя бы одного действующего заместителя.');
        await db.query('UPDATE broadcasts SET sent_at=now() WHERE id=$1',[id]);
        for(const [index,row] of rows.entries()) {
          const at=new Date(Math.max(Date.now(),broadcast.scheduled_at?.getTime()??0)+index*300);
          await queue(db,'broadcast:'+id+':'+row.deputy_id,'broadcast_send',{id,deputy:row.deputy_id},at);
        }
        await audit(db,actor,'Рассылка запущена',{broadcast:id,count:rows.length});
        return {ok:true};
      }
      if(!broadcast.sent_at) throw new Problem(409,'Сначала запустите рассылку.');
      if(action==='remind'&&(!broadcast.confirm_read||(broadcast.closes_at&&broadcast.closes_at.getTime()<=Date.now()))) {
        throw new Problem(409,'Для напоминания нужна активная кнопка «Ознакомился».');
      }
      if(action==='reply') {
        const message=z.object({deputy:z.string().regex(/^\d{1,16}$/),text:z.string().trim().min(1).max(1200)}).parse(req.body);
        const {rows}=await db.query(`INSERT INTO broadcast_replies(broadcast_id,deputy_id,body,from_owner)
          SELECT $1,$2,$3,true FROM broadcast_deliveries WHERE broadcast_id=$1 AND deputy_id=$2 AND responded_at IS NOT NULL
          RETURNING id`,[id,message.deputy,message.text]);
        if(!rows[0]) throw new Problem(404,'Ответ участника не найден.');
        await queue(db,'broadcast-reply:'+rows[0].id,'broadcast_reply',{id,deputy:message.deputy,reply:rows[0].id});
        return {ok:true};
      }
      const {rows}=await db.query(action==='retry'
        ? 'UPDATE broadcast_deliveries SET failure=NULL WHERE broadcast_id=$1 AND sent_at IS NULL AND failure IS NOT NULL RETURNING deputy_id'
        : `UPDATE broadcast_deliveries d SET reminded_at=now() FROM deputies p WHERE d.broadcast_id=$1 AND d.deputy_id=p.telegram_id
          AND NOT p.blocked AND p.removed_at IS NULL AND d.sent_at IS NOT NULL
          AND d.confirmed_at IS NULL AND d.reminded_at IS NULL RETURNING d.deputy_id`,[id]);
      for(const [index,row] of rows.entries()) {
        const stamp=action==='retry'?':'+Date.now():'';
        await queue(db,'broadcast-'+action+':'+id+':'+row.deputy_id+stamp,action==='retry'?'broadcast_send':'broadcast_remind',
          {id,deputy:row.deputy_id},new Date(Date.now()+index*300));
      }
      return {ok:true,count:rows.length};
    });
    res.json(result);
  });
}

function buttons(item:Broadcast) {
  const result:{text:string;callback_data:string}[][]=item.options.map((label,index)=>[{text:label,callback_data:`bc:${item.id}:v${index}`}]);
  const actions=[
    ...(item.confirm_read?[{text:'Ознакомился',callback_data:`bc:${item.id}:a`}]:[]),
    ...(item.allow_reply?[{text:'Ответить',callback_data:`bc:${item.id}:r`}]:[]),
  ];
  if(actions.length) result.push(actions);
  return {inline_keyboard:result};
}

export async function deliverBroadcast(db:PoolClient,send:TelegramCall,kind:string,data:Record<string,string>) {
  const broadcast=await lockedBroadcast(db,data.id);
  if(broadcast.cancelled_at) return 'processed';
  const chat=kind==='broadcast_preview'?data.actor:data.deputy;
  const delivery=kind==='broadcast_preview'?null:(await db.query(`SELECT d.*,NOT p.blocked AND p.removed_at IS NULL AS active
    FROM broadcast_deliveries d JOIN deputies p ON p.telegram_id=d.deputy_id
    WHERE d.broadcast_id=$1 AND d.deputy_id=$2 FOR UPDATE OF d`,
  [broadcast.id,chat])).rows[0];
  if(kind!=='broadcast_preview'&&!delivery?.active) {
    if(kind==='broadcast_send') await db.query("UPDATE broadcast_deliveries SET failure='Нет доступа к боту' WHERE broadcast_id=$1 AND deputy_id=$2",[broadcast.id,chat]);
    return 'processed';
  }
  if(kind==='broadcast_send'&&delivery?.sent_at) return 'sent';
  if(kind==='broadcast_remind'&&(!broadcast.confirm_read||!delivery?.sent_at||delivery.confirmed_at||
    (broadcast.closes_at&&broadcast.closes_at.getTime()<=Date.now()))) return 'processed';
  const preview=kind==='broadcast_preview';
  const answer=kind==='broadcast_reply'
    ? (await db.query('SELECT body FROM broadcast_replies WHERE id=$1 AND from_owner',[data.reply])).rows[0]?.body : undefined;
  const body=preview?'🧪 Предпросмотр · '+broadcast.text
    : kind==='broadcast_remind'?'🔔 Напоминание\n\n'+broadcast.text
    : kind==='broadcast_reply'?'↩ Ответ владельца\n\n'+(answer??'')
    : (broadcast.priority?'❗ Важно\n\n':'')+broadcast.text;
  const keyboard=kind==='broadcast_reply'?undefined:buttons(broadcast);
  try {
    let result:{message_id:number};
    if(broadcast.photo&&(preview||kind==='broadcast_send')) {
      const form=new FormData();
      form.set('chat_id',chat);form.set('caption',body);
      form.set('photo',new Blob([new Uint8Array(broadcast.photo)],{type:'image/jpeg'}),'broadcast.jpg');
      if(keyboard) form.set('reply_markup',JSON.stringify(keyboard));
      result=await send('sendPhoto',form);
    } else result=await send('sendMessage',{chat_id:chat,text:body,reply_markup:keyboard});
    if(kind==='broadcast_send') await db.query('UPDATE broadcast_deliveries SET sent_at=now(),message_id=$3,failure=NULL WHERE broadcast_id=$1 AND deputy_id=$2',
      [broadcast.id,chat,result?.message_id??null]);
    return 'sent';
  } catch(error) {
    if(!(error instanceof TelegramError)||![400,403].includes(error.apiCode)) throw error;
    if(kind==='broadcast_send') await db.query('UPDATE broadcast_deliveries SET failure=$3 WHERE broadcast_id=$1 AND deputy_id=$2',
      [broadcast.id,chat,error.apiCode===403?'Личный чат недоступен':'Telegram отклонил сообщение']);
    return 'unreachable';
  }
}

export async function handleBroadcastReply(pool:Pool,send:TelegramCall,update:Update) {
  const callback=update.callback_query;
  const message=update.message;
  const action=/^bc:([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}):(a|r|v[0-5])$/.exec(callback?.data??'');
  const prompt=message?.reply_to_message?.message_id;
  if(!action&&!prompt) return false;
  const chat=callback?.message?.chat??message?.chat;
  const user=String(callback?.from.id??message?.from?.id??'');
  if(chat?.type!=='private'||String(chat.id)!==user) return false;
  return transaction(pool,async db=>{
    const {rows}=await db.query<Broadcast & {deputy_id:string;prompted_message:number|null}>(`SELECT b.*,d.deputy_id,d.prompted_message
      FROM broadcast_deliveries d JOIN broadcasts b ON b.id=d.broadcast_id JOIN deputies p ON p.telegram_id=d.deputy_id
      WHERE d.deputy_id=$1 AND NOT p.blocked AND p.removed_at IS NULL AND d.sent_at IS NOT NULL
        AND ($2::uuid IS NOT NULL AND b.id=$2 OR $3::bigint IS NOT NULL AND (d.prompted_message=$3 OR d.message_id=$3))
      FOR UPDATE OF d`,[user,action?.[1]??null,prompt??null]);
    const item=rows[0];
    if(!item&&!callback) return false;
    const answer=async(text:string,alert=false)=>{
      if(callback) await send('answerCallbackQuery',{callback_query_id:callback.id,text,show_alert:alert});
      else await send('sendMessage',{chat_id:user,text});
    };
    if(!item||item.cancelled_at||(item.closes_at&&item.closes_at.getTime()<=Date.now())) {
      await answer('Сбор ответов закрыт.',true);
      return true;
    }
    const receipt=await db.query('INSERT INTO chat_receipts(update_id) VALUES($1) ON CONFLICT DO NOTHING',[update.update_id]);
    if(!receipt.rowCount) {
      if(callback) await send('answerCallbackQuery',{callback_query_id:callback.id});
      return true;
    }
    const choice=action?.[2];
    if(choice==='a'&&item.confirm_read) {
      await db.query('UPDATE broadcast_deliveries SET confirmed_at=coalesce(confirmed_at,now()) WHERE broadcast_id=$1 AND deputy_id=$2',[item.id,user]);
      await answer('Ознакомление отмечено.');
    } else if(choice==='r'&&item.allow_reply) {
      const result=await send<{message_id:number}>('sendMessage',{chat_id:user,text:'Ответь текстом или приложи фото ответом на это сообщение.',
        reply_markup:{force_reply:true,input_field_placeholder:'Ответ владельцу'}});
      await db.query('UPDATE broadcast_deliveries SET prompted_message=$3 WHERE broadcast_id=$1 AND deputy_id=$2',[item.id,user,result?.message_id??null]);
      await answer('Напиши ответ под подсказкой.');
    } else if(choice?.startsWith('v')&&item.options[Number(choice.slice(1))]) {
      const index=Number(choice.slice(1));
      await db.query(`UPDATE broadcast_deliveries SET votes=CASE WHEN $4 THEN
        CASE WHEN $3::smallint=ANY(votes) THEN array_remove(votes,$3::smallint) ELSE array_append(votes,$3::smallint) END ELSE ARRAY[$3::smallint] END,
        responded_at=CASE WHEN $4 AND votes=ARRAY[$3::smallint] AND NOT EXISTS(
          SELECT 1 FROM broadcast_replies WHERE broadcast_id=$1 AND deputy_id=$2 AND NOT from_owner) THEN NULL ELSE now() END
        WHERE broadcast_id=$1 AND deputy_id=$2`,[item.id,user,index,item.multiple]);
      await answer(item.multiple?'Выбор обновлён.':'Ответ записан.');
    } else if(!choice&&message&&item.allow_reply) {
      const photo=message.photo?.at(-1)?.file_id;
      const body=(message.text??message.caption??'').trim();
      if(!body&&!photo) {await answer('Пришли текст или фото ответом на подсказку.');return true;}
      await db.query(`INSERT INTO broadcast_replies(broadcast_id,deputy_id,body,photo_file_id,telegram_message)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[item.id,user,body.slice(0,2000),photo??null,message.message_id??null]);
      await db.query('UPDATE broadcast_deliveries SET responded_at=now() WHERE broadcast_id=$1 AND deputy_id=$2',[item.id,user]);
      await answer('Ответ сохранён для владельца.');
    } else await answer('Эта кнопка недоступна.',true);
    return true;
  });
}
