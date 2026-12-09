import { randomUUID } from 'node:crypto';
import type { Router } from 'express';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { Problem } from './auth.js';
import { actorFor, audit, company, enqueue, transaction, type Actor } from './domain.js';
import { activityReport, operationSettings, recordActivity } from './operations.js';
import { effectiveRates, tariffSchema } from './rates.js';
import { inactivitySettings, listInactiveMembers, queueInactivityReminders, readInactivitySettings } from './team-inactivity.js';

const id=z.uuid();
const money=z.number().int().min(0).max(999999999);
const member=z.string().regex(/^[1-9]\d{0,15}$/);
const month=z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const note=z.string().trim().min(1).max(500);

async function monthFigures(db:Pool|PoolClient,date:string) {
  return (await db.query(`WITH period_window AS (
    SELECT $1::date::timestamp AT TIME ZONE timezone AS start,
      ($1::date+interval '1 month') AT TIME ZONE timezone AS finish FROM company
  ), builds AS (
    SELECT count(*)::int AS approved,coalesce(sum(p.revenue),0)::text AS revenue,coalesce(sum(p.rent),0)::text AS rent,
      coalesce(sum(p.amount),0)::text AS premiums,coalesce(sum(p.revenue-p.rent-p.amount),0)::text AS profit
    FROM reports r JOIN payouts p ON p.report_id=r.id CROSS JOIN period_window w WHERE r.approved_at>=w.start AND r.approved_at<w.finish
  )
  SELECT builds.*,
    (SELECT coalesce(sum(amount),0)::text FROM money_entries CROSS JOIN period_window w WHERE kind='bonus' AND created_at>=w.start AND created_at<w.finish) AS bonuses,
    ((SELECT coalesce(sum(amount),0) FROM transfers CROSS JOIN period_window w WHERE created_at>=w.start AND created_at<w.finish)
      +(SELECT coalesce(sum(p.paid_amount-(SELECT coalesce(sum(i.amount),0) FROM transfer_items i WHERE i.report_id=p.report_id)),0)
        FROM payouts p CROSS JOIN period_window w WHERE p.paid_at>=w.start AND p.paid_at<w.finish))::text AS transfers
  FROM builds`,[date])).rows[0];
}

export function registerOperations(api:Router,owner:Router,pool:Pool|null,ownerId:string) {
  api.post('/activity',async(req,res)=>{
    const session=id.parse(req.body?.session);
    const actor:Actor=res.locals.actor;
    await recordActivity(pool!,'app:'+actor.id+':'+session,actor.id,actor.name,'app');
    res.json({ok:true});
  });
  api.get('/today',async(_req,res)=>{
    const actor:Actor=res.locals.actor;
    const scope=actor.role==='owner'?null:actor.id;
    const {rows}=await pool!.query(`SELECT
      (SELECT count(*)::int FROM reports WHERE status='submitted' AND ($1::text IS NULL OR deputy_id=$1)) AS review,
      (SELECT count(*)::int FROM reports WHERE status='revision' AND ($1::text IS NULL OR deputy_id=$1)) AS revision,
      (SELECT count(*)::int FROM reports WHERE status='active' AND ($1::text IS NULL OR deputy_id=$1)) AS drafts,
      (SELECT coalesce(sum(amount-paid_amount),0)::text FROM payouts WHERE ($1::text IS NULL OR deputy_id=$1)) AS owed,
      (SELECT min(due_at) FROM cooldown_reminders WHERE delivered_at IS NULL AND (deputy_id=$1 OR $1 IS NULL)) AS cooldown,
      (SELECT ends_at FROM contests WHERE ends_at>now() ORDER BY starts_at DESC LIMIT 1) AS contest,
      (SELECT count(*)::int FROM reports WHERE status='approved' AND
        date_trunc('month',approved_at AT TIME ZONE c.timezone)=date_trunc('month',now() AT TIME ZONE c.timezone)) AS monthly,
      coalesce((c.operations->>'monthlyTarget')::int,0) AS target
      FROM company c`,[scope]);
    const pending=await pool!.query(`SELECT r.id,d.nickname,r.status,r.kind FROM reports r JOIN deputies d ON d.telegram_id=r.deputy_id
      WHERE ($1::text IS NULL OR r.deputy_id=$1) AND r.status IN ('submitted','revision','active')
      ORDER BY CASE r.status WHEN 'revision' THEN 0 WHEN 'submitted' THEN 1 ELSE 2 END,r.started_at LIMIT 6`,[scope]);
    res.json({...rows[0],reports:pending.rows,...(scope?{monthly:null,target:null}:{})});
  });
  api.get('/search',async(req,res)=>{
    const q=z.string().trim().min(2).max(80).parse(req.query.q);
    const actor:Actor=res.locals.actor;
    const scope=actor.role==='owner'?null:actor.id;
    const result=await pool!.query(`SELECT * FROM (
      SELECT 'report' AS kind,r.id,d.nickname||' · '||r.kind AS label,r.started_at AS happened_at
      FROM reports r JOIN deputies d ON d.telegram_id=r.deputy_id
      WHERE ($2::text IS NULL OR r.deputy_id=$2 OR ($3 AND r.status='submitted')) AND
        (position(lower($1) in lower(d.nickname))>0 OR position(lower($1) in r.id::text)>0)
      UNION ALL
      SELECT 'transfer',t.id,d.nickname||' · '||t.amount||' ₽',t.created_at FROM transfers t JOIN deputies d ON d.telegram_id=t.deputy_id
      WHERE ($2::text IS NULL OR t.deputy_id=$2) AND
        (position(lower($1) in lower(d.nickname))>0 OR position(lower($1) in t.id::text)>0)
    ) result ORDER BY happened_at DESC LIMIT 40`,[q,scope,actor.reviewer??false]);
    res.json(result.rows);
  });
  api.get('/assignments',async(_req,res)=>{
    const actor:Actor=res.locals.actor;
    const {rows}=await pool!.query(`SELECT w.*,d.nickname,
      (SELECT jsonb_agg(jsonb_build_object('nickname',p.nickname,'created_at',e.created_at) ORDER BY e.id)
       FROM work_assignment_events e JOIN deputies p ON p.telegram_id=e.deputy_id WHERE e.assignment_id=w.id) AS history
      FROM work_assignments w JOIN deputies d ON d.telegram_id=w.deputy_id
      WHERE ($1::text IS NULL OR w.deputy_id=$1) ORDER BY w.report_id IS NOT NULL,w.assigned_at DESC LIMIT 100`,
    [actor.role==='owner'?null:actor.id]);
    res.json(rows);
  });
  api.get('/bonuses',async(_req,res)=>{
    const actor:Actor=res.locals.actor;
    res.json((await pool!.query(`SELECT e.id,e.amount,e.note,e.created_at,e.paid_at,d.nickname
      FROM money_entries e JOIN deputies d ON d.telegram_id=e.deputy_id
      WHERE kind='bonus' AND ($1::text IS NULL OR e.deputy_id=$1) ORDER BY e.created_at DESC LIMIT 50`,
      [actor.role==='owner'?null:actor.id])).rows);
  });
  api.get('/application-questions',async(_req,res)=>res.json(operationSettings.parse((await company(pool!)).operations).questions));
  api.put('/availability',async(req,res)=>{
    const actor:Actor=res.locals.actor;
    if(actor.role!=='deputy') throw new Problem(403,'График заполняет заместитель.');
    const {availability}=z.object({availability:z.string().trim().max(250)}).parse(req.body);
    await pool!.query('UPDATE deputies SET availability=$2 WHERE telegram_id=$1 AND NOT blocked AND removed_at IS NULL',[actor.id,availability]);
    res.json({ok:true});
  });

  function change<T>(actor:Actor, action:(db:PoolClient)=>Promise<T>) {
    return transaction(pool!,async db=>{
      if((await actorFor(db,actor,ownerId)).role!=='owner') throw new Problem(403,'Доступно владельцу.');
      return action(db);
    });
  }
  owner.get('/operations',async(_req,res)=>res.json(operationSettings.parse((await company(pool!)).operations)));
  owner.put('/operations',async(req,res)=>{
    const settings=operationSettings.parse(req.body);
    await change(res.locals.actor,async db=>{
      await db.query('UPDATE company SET operations=operations || $1::jsonb',[settings]);
      await audit(db,res.locals.actor.id,'Настройки управления изменены',{});
    });
    res.json({ok:true});
  });
  owner.get('/activity',async(req,res)=>{
    const query=z.object({day:z.iso.date().optional(),page:z.coerce.number().int().min(0).max(10000).default(0)}).parse(req.query);
    res.json(await activityReport(pool!,query.day,query.page*50));
  });
  owner.get('/team-inactivity',async(_req,res)=>{
    const settings=readInactivitySettings((await company(pool!)).operations);
    res.json({settings,members:await listInactiveMembers(pool!,settings,new Date())});
  });
  owner.put('/team-inactivity',async(req,res)=>{
    const settings=inactivitySettings.parse(req.body);
    await change(res.locals.actor,async db=>{
      await db.query("UPDATE company SET operations=jsonb_set(operations,'{teamInactivity}',$1::jsonb)",[settings]);
      await audit(db,res.locals.actor.id,'Настройки активности команды обновлены',settings);
    });
    res.json({ok:true});
  });
  owner.post('/team-inactivity/:deputy/remind',async(req,res)=>{
    const deputy=member.parse(req.params.deputy);
    const queued=await change(res.locals.actor,async db=>{
      const settings=readInactivitySettings((await company(db)).operations);
      if(!await queueInactivityReminders(db,settings,new Date(),deputy)) return false;
      await audit(db,res.locals.actor.id,'Поставлено напоминание заместителю',{deputy});
      return true;
    });
    if(!queued) throw new Problem(409,'Заместитель уже получил напоминание, оно в очереди или он больше не в списке.');
    res.json({ok:true});
  });
  owner.get('/delivery',async(_req,res)=>{
    const {rows}=await pool!.query(`SELECT id,kind,attempts,available_at,delivered_at,last_error,delivery_result
      FROM outbox ORDER BY id DESC LIMIT 100`);
    res.json(rows);
  });
  owner.get('/people',async(_req,res)=>{
    const {rows}=await pool!.query(`SELECT d.telegram_id,d.nickname,d.reviewer,d.trial_since,d.trial_until::text,d.trial_goal,
      d.availability,d.brigade,d.weekly_norm,
      (SELECT count(*)::int FROM reports WHERE deputy_id=d.telegram_id AND status='approved'
       AND approved_at>=d.trial_since AND (approved_at AT TIME ZONE c.timezone)::date<=d.trial_until) AS trial_done
      FROM deputies d CROSS JOIN company c WHERE d.removed_at IS NULL ORDER BY d.nickname`);
    res.json(rows);
  });
  owner.put('/people/:id',async(req,res)=>{
    const person=member.parse(req.params.id);
    const fields=z.object({reviewer:z.boolean(),trialUntil:z.iso.date().nullable(),trialGoal:z.number().int().min(1).max(1000),
      brigade:z.string().trim().max(40),availability:z.string().trim().max(250)}).parse(req.body);
    await change(res.locals.actor,async db=>{
      const changed=await db.query(`UPDATE deputies SET reviewer=$2,trial_until=$3,trial_goal=$4,brigade=$5,availability=$6,
        trial_since=CASE WHEN $3::date IS NULL THEN NULL ELSE coalesce(trial_since,now()) END
        WHERE telegram_id=$1 AND removed_at IS NULL`,[person,fields.reviewer,fields.trialUntil,fields.trialGoal,fields.brigade,fields.availability]);
      if(!changed.rowCount) throw new Problem(404,'Заместитель не найден.');
      await audit(db,res.locals.actor.id,'Роль и график заместителя обновлены',{deputy:person,reviewer:fields.reviewer});
    });
    res.json({ok:true});
  });
  owner.put('/applications/:id/note',async(req,res)=>{
    const application=id.parse(req.params.id);
    const value=z.string().trim().max(1000).parse(req.body?.note);
    await change(res.locals.actor,async db=>{
      if(!(await db.query('UPDATE applications SET owner_note=$2 WHERE id=$1',[application,value])).rowCount) throw new Problem(404,'Заявка не найдена.');
      await audit(db,res.locals.actor.id,'Заметка к заявке обновлена',{application});
    });
    res.json({ok:true});
  });
  owner.post('/assignments',async(req,res)=>{
    const fields=z.object({id:id.optional(),title:z.string().trim().min(1).max(100),deputy:member}).parse(req.body);
    await change(res.locals.actor,async db=>{
      if(!(await db.query('SELECT 1 FROM deputies WHERE telegram_id=$1 AND NOT blocked AND removed_at IS NULL',[fields.deputy])).rowCount) {
        throw new Problem(404,'Активный заместитель не найден.');
      }
      const work=fields.id??randomUUID();
      if(fields.id) {
        if(!(await db.query('UPDATE work_assignments SET title=$2,deputy_id=$3,assigned_at=now() WHERE id=$1 AND report_id IS NULL',
          [work,fields.title,fields.deputy])).rowCount) throw new Problem(409,'Стройка уже закрыта или не найдена.');
      } else {
        await db.query('INSERT INTO work_assignments(id,title,deputy_id) VALUES($1,$2,$3)',[work,fields.title,fields.deputy]);
      }
      await db.query('INSERT INTO work_assignment_events(assignment_id,deputy_id) VALUES($1,$2)',[work,fields.deputy]);
      await audit(db,res.locals.actor.id,'Стройка назначена',{assignment:work,deputy:fields.deputy});
    });
    res.json({ok:true});
  });
  owner.get('/tariffs',async(_req,res)=>res.json({current:await effectiveRates(pool!),
    history:(await pool!.query('SELECT starts_on::text,rates FROM rate_periods ORDER BY starts_on DESC LIMIT 50')).rows}));
  owner.put('/tariffs',async(req,res)=>{
    const fields=z.object({startsOn:z.iso.date(),rates:tariffSchema}).parse(req.body);
    await change(res.locals.actor,async db=>{
      const date=(await db.query('SELECT (now() AT TIME ZONE timezone)::date::text AS today FROM company')).rows[0].today;
      if(fields.startsOn<date) throw new Problem(400,'Дата тарифа должна быть сегодняшней или будущей.');
      await db.query('INSERT INTO rate_periods(starts_on,rates) VALUES($1,$2) ON CONFLICT(starts_on) DO UPDATE SET rates=excluded.rates',
        [fields.startsOn,fields.rates]);
      await audit(db,res.locals.actor.id,'Тарифы обновлены',fields);
    });
    res.json({ok:true});
  });
  owner.get('/finance-tools',async(req,res)=>{
    const settings=await company(pool!);
    const prefs=operationSettings.parse(settings.operations);
    const selected=month.optional().parse(req.query.month)??(await pool!.query(
      "SELECT to_char(now() AT TIME ZONE $1,'YYYY-MM') AS month",[settings.timezone])).rows[0].month;
    const date=selected+'-01';
    const [current,entries,closing,totals,plan]=await Promise.all([
      monthFigures(pool!,date),pool!.query(`SELECT e.*,d.nickname FROM money_entries e LEFT JOIN deputies d ON d.telegram_id=e.deputy_id
        ORDER BY e.created_at DESC LIMIT 50`),pool!.query('SELECT * FROM month_closings WHERE month=$1',[date]),
      pool!.query(`SELECT coalesce(sum(revenue-rent-paid_amount),0)::text AS cash,
        (SELECT coalesce(sum(amount),0)::text FROM money_entries WHERE kind='bonus' AND paid_at IS NOT NULL) AS bonus_paid FROM payouts`),
      pool!.query(`SELECT d.nickname,coalesce(sum(p.amount-p.paid_amount),0)::text AS due,
        (SELECT coalesce(sum(amount),0)::text FROM money_entries WHERE deputy_id=d.telegram_id AND kind='bonus' AND paid_at IS NULL) AS bonus
        FROM deputies d LEFT JOIN payouts p ON p.deputy_id=d.telegram_id GROUP BY d.telegram_id
        ORDER BY coalesce(sum(p.amount-p.paid_amount),0) DESC,d.nickname`),
    ]);
    const estimated=Number(totals.rows[0].cash)-Number(totals.rows[0].bonus_paid);
    res.json({month:selected,current,closing:closing.rows[0]??null,estimated,entries:entries.rows,plan:plan.rows,
      reserves:[prefs.cashReserve,prefs.rentReserve,prefs.prizeReserve]});
  });
  owner.post('/finance-tools/entries',async(req,res)=>{
    const fields=z.discriminatedUnion('kind',[
      z.object({id,kind:z.literal('bonus'),amount:money.min(1),note,deputy:member}),
      z.object({id,kind:z.literal('balance'),amount:money,note}),
    ]).parse(req.body);
    await change(res.locals.actor,async db=>{
      if(fields.kind==='bonus' && !(await db.query('SELECT 1 FROM deputies WHERE telegram_id=$1',[fields.deputy])).rowCount) {
        throw new Problem(404,'Заместитель не найден.');
      }
      const saved=await db.query(`INSERT INTO money_entries(id,kind,amount,note,deputy_id,comparison)
        VALUES($1,$2,$3,$4,$5,CASE WHEN $2='balance' THEN
          (SELECT coalesce(sum(revenue-rent-paid_amount),0) FROM payouts)-
          (SELECT coalesce(sum(amount),0) FROM money_entries WHERE kind='bonus' AND paid_at IS NOT NULL)
          END)
        ON CONFLICT DO NOTHING`,[fields.id,fields.kind,fields.amount,fields.note,fields.kind==='bonus'?fields.deputy:null]);
      if(saved.rowCount) {
        await audit(db,res.locals.actor.id,'Запись финансов добавлена',{id:fields.id,kind:fields.kind,amount:fields.amount});
        if(fields.kind==='bonus') await enqueue(db,'bonus:'+fields.id,'team_notice',
          {deputy:fields.deputy,text:`Начислен бонус: ${fields.amount.toLocaleString('ru-RU')} ₽\n${fields.note}`});
      } else {
        const existing=(await db.query('SELECT kind,amount,note,deputy_id FROM money_entries WHERE id=$1',[fields.id])).rows[0];
        if(existing.kind!==fields.kind || Number(existing.amount)!==fields.amount || existing.note!==fields.note ||
          existing.deputy_id!==(fields.kind==='bonus'?fields.deputy:null)) throw new Problem(409,'Этот запрос уже записан с другими данными.');
      }
    });
    res.json({ok:true});
  });
  owner.post('/finance-tools/bonus/:id/paid',async(req,res)=>{
    const bonus=id.parse(req.params.id);
    await change(res.locals.actor,async db=>{
      const result=await db.query("UPDATE money_entries SET paid_at=now() WHERE id=$1 AND kind='bonus' AND paid_at IS NULL RETURNING deputy_id,amount",[bonus]);
      if(result.rowCount) {
        await audit(db,res.locals.actor.id,'Доплата переведена в игре',{id:bonus});
        await enqueue(db,'bonus-paid:'+bonus,'team_notice',
          {deputy:result.rows[0].deputy_id,text:`Перевод бонуса подтверждён: ${Number(result.rows[0].amount).toLocaleString('ru-RU')} ₽`});
      }
    });
    res.json({ok:true});
  });
  owner.post('/finance-tools/close',async(req,res)=>{
    const selected=month.parse(req.body?.month);
    await change(res.locals.actor,async db=>{
      const now=(await db.query("SELECT to_char(now() AT TIME ZONE timezone,'YYYY-MM') AS month FROM company")).rows[0].month;
      if(selected>=now) throw new Problem(400,'Можно закрыть только закончившийся месяц.');
      const date=selected+'-01';
      const figures=await monthFigures(db,date);
      const closed=await db.query('INSERT INTO month_closings(month,snapshot) VALUES($1,$2) ON CONFLICT DO NOTHING',[date,figures]);
      if(closed.rowCount) await audit(db,res.locals.actor.id,'Месяц закрыт',{month:selected});
    });
    res.json({ok:true});
  });
}
