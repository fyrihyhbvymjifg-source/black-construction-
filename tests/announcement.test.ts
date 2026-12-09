import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { deputy, form, owner, setup } from './helpers.js';

test('Закреплённое объявление доступно команде до срока, а редактировать его может только владелец',async t=>{
  const {call,close,pool}=await setup();t.after(close);
  assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Pinned_Builder',weeklyNorm:2})).status,200);
  const dashboard=async()=>await (await call('/dashboard',deputy)).json();
  assert.equal((await dashboard()).announcement,null);
  const item={title:'Новые правила',body:'Два скрина с /time',tone:'important',action:'reports',expiresAt:null};
  assert.equal((await call('/owner/announcement',deputy,'PUT',item)).status,403);
  const future=(await pool.query("SELECT to_char((now() AT TIME ZONE timezone)+interval '2 hours','YYYY-MM-DD\"T\"HH24:MI') AS expires FROM company")).rows[0].expires;
  const created=await call('/owner/announcement',owner,'PUT',{...item,expiresAt:future});
  assert.equal(created.status,200,await created.clone().text());
  const saved=await created.json();
  const delta=Date.parse(saved.expiresAt)-Date.now();
  assert.ok(delta>119*60_000&&delta<=120*60_000);
  assert.equal((await dashboard()).announcement.title,item.title);
  await pool.query("UPDATE company SET announcement=jsonb_set(announcement,'{expiresAt}',to_jsonb(now()-interval '1 minute'))");
  assert.equal((await dashboard()).announcement,null);
  assert.equal((await call('/owner/announcement',owner,'DELETE')).status,200);
  assert.equal(await (await call('/owner/announcement')).json(),null);
  assert.equal((await call('/owner/profit/2026-12-09',deputy)).status,403);
});

test('Сравнение и расшифровка разделяют отчёты по местной полуночи',async t=>{
  const {call,close,pool}=await setup();t.after(close);
  assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(deputy),nickname:'Profit_Builder',weeklyNorm:2})).status,200);
  const ids:string[]=[];
  for(const [kind,start,end] of [['medium','#425c86','#24167e'],['high','#e8a61b','#389543']]) {
    const response=await call('/reports/complete',deputy,'POST',await form({
      requestId:randomUUID(),kind,account:'BANK-112',cooldown:'18:30',
    },{start,end}));
    assert.equal(response.status,200);
    const {id}=await response.json();
    assert.equal((await call('/reports/'+id+'/review',owner,'POST',{version:1,decision:'approved'})).status,200);
    ids.push(id);
  }
  await pool.query(`UPDATE reports SET approved_at=((now() AT TIME ZONE timezone)::date::timestamp-interval '1 minute') AT TIME ZONE timezone
    FROM company WHERE id=$1`,[ids[0]]);
  const {points}=await (await call('/dashboard')).json();
  for(const [point,id] of [[points.at(-2),ids[0]],[points.at(-1),ids[1]]]) {
    const response=await call('/owner/profit/'+point.day);
    assert.equal(response.status,200);
    const {rows}=await response.json();
    assert.equal(point.count,1);
    assert.equal(rows.length,1);
    assert.equal(rows[0].id,id);
    assert.equal(rows[0].profit,point.profit);
    assert.equal(Number(rows[0].profit),Number(rows[0].revenue)-Number(rows[0].rent)-Number(rows[0].premium));
  }
});
