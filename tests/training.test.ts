import assert from 'node:assert/strict';
import test from 'node:test';
import { deputy, other, owner, setup } from './helpers.js';

test('Только владелец назначает обучение, шаги сохраняются и не влияют на рабочий журнал',async t=>{
  const {call,close,pool}=await setup();t.after(close);
  for(const [member,nickname] of [[deputy,'Lesson_Builder'],[other,'Other_Builder']]) {
    assert.equal((await call('/owner/team',owner,'POST',{telegramId:String(member),nickname,weeklyNorm:2})).status,200);
  }
  const path='/owner/team/'+deputy+'/training';
  const profile=async()=>await (await call('/dashboard',deputy)).json().then(result=>result.profile.training);
  assert.equal(await profile(),null);
  assert.equal((await call(path,deputy,'PUT',{previous:null})).status,403);
  const [first,duplicate]=await Promise.all([call(path,owner,'PUT',{previous:null}),call(path,owner,'PUT',{previous:null})]);
  assert.equal(first.status,200);
  assert.equal(duplicate.status,200);
  const assignment=await first.json();
  assert.equal((await duplicate.json()).id,assignment.id);
  assert.equal((await profile()).step,0);
  const lesson='/training/'+assignment.id;
  assert.equal((await call(lesson+'/view',deputy,'POST',{})).status,200);
  assert.ok((await profile()).viewed_at);
  assert.equal((await call(lesson+'/advance',other,'POST',{step:0})).status,404);
  assert.equal((await call(lesson+'/advance',owner,'POST',{step:0})).status,403);
  assert.equal((await call(lesson+'/advance',deputy,'POST',{step:3})).status,409);
  for(let step=0;step<4;step++) {
    const response=await call(lesson+'/advance',deputy,'POST',{step});
    assert.equal(response.status,200);
    assert.equal((await response.json()).step,step+1);
  }
  assert.ok((await profile()).completed_at);
  assert.equal((await call(lesson+'/advance',deputy,'POST',{step:3})).status,200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM reports')).rows[0].n,0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM audit WHERE action='Обучение пройдено'")).rows[0].n,1);
  const next=await (await call(path,owner,'PUT',{previous:assignment.id})).json();
  assert.notEqual(next.id,assignment.id);
  assert.equal(next.step,0);
  assert.equal((await call(lesson+'/advance',deputy,'POST',{step:0})).status,404);
});
