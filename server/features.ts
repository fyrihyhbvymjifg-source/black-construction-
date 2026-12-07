import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { Problem } from './auth.js';
import { audit, enqueue, requireRole, type Actor } from './domain.js';

export async function decideApplication(db:PoolClient,actor:Actor,id:string,accept:boolean) {
  requireRole(actor,'owner');
  const row=(await db.query('SELECT * FROM applications WHERE id=$1 FOR UPDATE',[id])).rows[0];
  if (!row) throw new Problem(404,'Заявка не найдена.');
  if(row.status!=='pending') throw new Problem(409,'Заявка уже рассмотрена.');
  if(accept) {
    if(row.telegram_id===actor.id) throw new Problem(400,'Владелец уже имеет доступ.');
    const duplicate=await db.query('SELECT 1 FROM deputies WHERE lower(nickname)=lower($1) AND telegram_id<>$2',[row.nickname,row.telegram_id]);
    if(duplicate.rowCount) throw new Problem(409,'Такой ник уже занят. Попросите заявителя уточнить ник.');
    await db.query(`INSERT INTO deputies(telegram_id,nickname) VALUES($1,$2)
      ON CONFLICT(telegram_id) DO UPDATE SET nickname=excluded.nickname,blocked=false,removed_at=NULL`,[row.telegram_id,row.nickname]);
  }
  await db.query('UPDATE applications SET status=$2,decided_at=now() WHERE id=$1',[id,accept?'accepted':'rejected']);
  await enqueue(db,'application-decision:'+id,'personal',{deputy:row.telegram_id,text:accept?'Заявка принята! Вы назначены заместителем. Нажмите /start для открытия кабинета.':'Заявка на заместителя отклонена владельцем.'});
  await audit(db,actor.id,accept?'Заявка принята':'Заявка отклонена',{application:id,deputy:row.telegram_id});
}

export async function undoApproval(db:PoolClient,actor:Actor,id:string,version:number,note:string) {
  requireRole(actor,'owner');
  const report=(await db.query('SELECT * FROM reports WHERE id=$1 FOR UPDATE',[id])).rows[0];
  if(!report || report.status!=='approved' || report.version!==version) throw new Problem(409,'Отчёт изменился или не одобрен.');
  const payout=(await db.query('SELECT * FROM payouts WHERE report_id=$1 FOR UPDATE',[id])).rows[0];
  if(!payout || Number(payout.paid_amount)>0) throw new Problem(409,'По отчёту уже был перевод. Отменить одобрение нельзя.');
  await db.query('DELETE FROM payouts WHERE report_id=$1',[id]);
  await db.query("UPDATE reports SET status='submitted',approved_at=NULL,review_note=$2,version=version+1 WHERE id=$1",[id,note]);
  await enqueue(db,`undo:${id}:${version}`,'decision',{id,deputy:report.deputy_id,decision:'submitted',note:'Одобрение отменено: '+note});
  await audit(db,actor.id,'Одобрение отменено',{report:id,note});
}

export async function transfer(db:PoolClient,actor:Actor,data:{requestId:string;deputy:string;ids:string[];amount:number},proof?:()=>Promise<string>) {
  requireRole(actor,'owner');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 393))',[data.deputy]);
  const prior=(await db.query('SELECT * FROM transfers WHERE request_id=$1',[data.requestId])).rows[0];
  if(prior) {
    if(prior.deputy_id!==data.deputy || Number(prior.amount)!==data.amount) throw new Problem(409,'Запрос уже использован для другого перевода.');
    return prior.id;
  }
  // Match review's lock order (report then payout) so undo and transfers serialize safely.
  await db.query('SELECT id FROM reports WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[data.ids]);
  const rows=(await db.query(`SELECT p.*,r.account FROM payouts p JOIN reports r ON r.id=p.report_id
    WHERE p.report_id=ANY($1::uuid[]) ORDER BY p.accrued_at,p.report_id FOR UPDATE OF p`,[data.ids])).rows;
  if(rows.length!==data.ids.length || rows.some(r=>r.deputy_id!==data.deputy || r.paid_at)) throw new Problem(409,'Выберите только невыплаченные отчёты одного заместителя.');
  if(new Set(rows.map(r=>r.account)).size!==1) throw new Problem(409,'В выбранных отчётах разные банковские счета. Проведите отдельные переводы.');
  const debt=rows.reduce((n,r)=>n+Number(r.amount)-Number(r.paid_amount),0);
  if(data.amount>debt) throw new Problem(409,'Сумма превышает остаток долга.');
  const proofId=proof?await proof():null;
  const id=randomUUID();
  await db.query('INSERT INTO transfers(id,request_id,deputy_id,amount,account,proof_file_id) VALUES($1,$2,$3,$4,$5,$6)',[id,data.requestId,data.deputy,data.amount,rows[0].account,proofId]);
  let left=data.amount;
  for(const row of rows) {
    const amount=Math.min(left,Number(row.amount)-Number(row.paid_amount));
    if(!amount) continue;
    await db.query(`UPDATE payouts SET paid_amount=paid_amount+$2,authorized_at=coalesce(authorized_at,now()),
      paid_at=CASE WHEN paid_amount+$2=amount THEN now() END WHERE report_id=$1`,[row.report_id,amount]);
    await db.query('INSERT INTO transfer_items(transfer_id,report_id,amount) VALUES($1,$2,$3)',[id,row.report_id,amount]);
    left-=amount;
  }
  await enqueue(db,'transfer:'+id,'transfer',{id,deputy:data.deputy,amount:data.amount,proof:proofId});
  await audit(db,actor.id,'Перевод подтверждён',{transfer:id,deputy:data.deputy,amount:data.amount,reports:data.ids});
  return id;
}

export async function balances(db:Pool,actor:Actor) {
  const scope=actor.role==='owner'?null:actor.id;
  return (await db.query(`SELECT d.telegram_id,d.nickname,d.account,d.removed_at,
    coalesce((SELECT sum(CASE kind WHEN 'high' THEN 450000 ELSE 250000 END) FROM reports WHERE deputy_id=d.telegram_id AND status='submitted'),0)::text AS pending,
    coalesce((SELECT sum(amount) FROM payouts WHERE deputy_id=d.telegram_id),0)::text AS accrued,
    coalesce((SELECT sum(paid_amount) FROM payouts WHERE deputy_id=d.telegram_id),0)::text AS paid,
    coalesce((SELECT sum(amount-paid_amount) FROM payouts WHERE deputy_id=d.telegram_id),0)::text AS owed
    FROM deputies d WHERE ($1::text IS NULL OR d.telegram_id=$1) ORDER BY nickname`,[scope])).rows;
}
