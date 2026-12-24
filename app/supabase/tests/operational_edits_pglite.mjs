import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openM0FixtureDb, seedM0OperatorsAndSeasons } from './seasonal_operational_separation_fixture.mjs';

const ctx = await openM0FixtureDb();
const { db, asAdmin, asWriter } = ctx;
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const day = '2030-03-31', next = '2030-04-01';
const [a,b,c,other] = Array.from({length:4}, () => randomUUID());
const change = (legId, expected, patch) => ({ legId, expected, patch });
const gate = (legId, value) => change(legId, {gate:null}, {gate:value});
const counters = (...values) => values.map((counter_value,item_index) => ({counter_group:'T1',item_index,counter_value}));
const read = async () => (await one('select public.get_operational_schedule_allocation_window_v1($1,$2) r',[day,next])).r;
let revision;
const apply = async (changes, {id=randomUUID(), schedule=false, retry=false, rev=revision} = {}) =>
  (await one('select public.apply_operational_edits_v1($1,$2,$3,$4,$5) r',[id,rev,JSON.stringify(changes),schedule,retry])).r;
const edit = (item,options) => apply([item],options);
const conflict = fn => assert.rejects(fn,{code:'PT409'});
try {
  await seedM0OperatorsAndSeasons(ctx);
  await asAdmin();
  await db.query(`insert into auth.users(id,email) values($1,'other@example.test')`,[other]);
  await db.query(`insert into public.app_operators(user_id,email,username,display_name) values($1,'other@example.test','other','Other')`,[other]);
  await db.query(`insert into public.app_operator_permission_overrides(user_id,permission_key,effect) values($1,'daily.write','allow'),($1,'daily.read','allow')`,[other]);
  for (const [leg,date,flight] of [[a,day,'VN901'],[b,day,'VN902'],[c,next,'VN903']]) {
    await db.query(`insert into public.operational_flight_legs(leg_id,leg_key,operational_date,scheduled_date,scheduled_time,side,airline,flight_number,source_type)
      values ($1,'D'||chr(31)||$2::date::text||chr(31)||'VN'||chr(31)||$3,$2,$2,'10:00','DEP','VN',$3,'operational_manual')`,[leg,date,flight]);
  }
  await asWriter();
  revision = (await read()).snapshot.revision;
  const first = await edit(gate(a,5));
  await one("select set_config('request.jwt.claim.sub',$1,false)",[other]);
  await edit(gate(c,7));
  await edit(gate(b,6));
  const replace = gate(a,8);
  const latest = await edit(replace);
  assert.deepEqual(latest.undoChanges[0].patch,{gate:5},'undo uses server before-image, not stale null');
  await edit(change(a,{pax:null},{pax:165}));
  await apply(latest.undoChanges);
  const after = (await read()).legs;
  assert.deepEqual([a,b,c].map(id=>after.find(l=>l.leg_id===id).gate),[5,6,7]);
  assert.equal(after.find(l=>l.leg_id===a).pax,165);
  await asWriter();
  await conflict(()=>apply(first.undoChanges)); // ABA: another edit restored the old value.
  await edit(gate(a,9));
  await conflict(()=>apply(first.undoChanges));
  assert.deepEqual(await edit(gate(a,5),{id:first.requestId,retry:true}),first);
  await assert.rejects(()=>edit(gate(a,6),{id:first.requestId,retry:true}),{code:'22023'});
  await conflict(()=>edit(gate(a,4),{retry:true}));
  const retry = await edit(change(a,{stand:null},{stand:'12'}),{retry:true});
  assert.equal(retry.events[0].after.gate,9);
  assert.equal(retry.events[0].after.stand,'12');
  console.log('PASS: two operators, independent dates, flights, fields, same gate, server undo, ABA and retries');

  const time = await edit(change(a,{scheduled_time:'10:00:00'},{scheduled_time:'11:00'}),{schedule:true});
  assert.equal(time.events[0].after.pax,165);
  const alloc = list => change(a,{counters:[]},{counters:counters(...list)});
  await edit(alloc(['11','12']));
  const second = await edit(alloc(['21','22']));
  assert.deepEqual(second.events[0].after.counters,counters('21','22'));
  assert.equal(second.events[0].after.scheduled_time,'11:00:00');
  const delta = list => ({...change(a,{counters:counters('21','22')},{counters:counters(...list)}),counterIntent:'delta'});
  await edit(delta(['21','22','23']));
  const remove = await edit(delta(['22']));
  assert.deepEqual(remove.events[0].after.counters.map(x=>x.counter_value),['22','23']);
  const slot = (key, end) => ({counter_key:`N:${key}`,window_start:`${day}T08:00`,window_end:`${day}T${end}`});
  const slots = list => ({...change(a,{checkin_windows:[]},{checkin_windows:list}),counterIntent:'delta'});
  await edit(slots([slot('22','09:40')]));
  const combined = await edit(slots([slot('23','09:50')]));
  assert.deepEqual(combined.events[0].after.checkin_windows,[slot('22','09:40'),slot('23','09:50')]);
  const simultaneous = await edit(delta(['21','22','24']));
  assert.deepEqual(simultaneous.events[0].after.counters.map(x=>x.counter_value),['22','23','24']);
  const cleared = await edit(alloc(['25']));
  assert.deepEqual(cleared.events[0].after.checkin_windows,[]);
  await asAdmin();
  await db.exec(`insert into public.operational_gate_resources(id,label) values('locked-gate','09');
    insert into public.operational_gate_locks(id,name,start_time,end_time) values('g','Maintenance','2030-03-31T10:20','2030-03-31T10:40');
    insert into public.operational_gate_lock_members(lock_id,gate_id) values('g','locked-gate');
    insert into public.operational_checkin_counters(id,label) values('locked-counter','26');
    insert into public.operational_checkin_counter_locks(id,name,start_time,end_time) values('c','Maintenance','2030-03-31T08:20','2030-03-31T09:00');
    insert into public.operational_checkin_counter_lock_members(lock_id,counter_id) values('c','locked-counter');`);
  await asWriter();
  await conflict(()=>edit(gate(a,9)));
  await conflict(()=>edit(alloc(['26'])));
  assert.equal((await read()).legCounters.find(row=>row.leg_id===a).counter_value,'25');
  const moved = await edit(change(a,{scheduled_date:day},{scheduled_date:next}),{schedule:true});
  assert.equal(moved.events[0].after.operational_date,next);
  const event = await one('select before_state,after_state from public.operational_change_events where request_id=$1',[moved.requestId]);
  assert.deepEqual([event.before_state.operational_date,event.after_state.operational_date],[day,next]);
  const writers = await Promise.all(Array.from({length:8},(_,i)=>edit(gate(a,i+1))));
  const last = writers.sort((x,y)=>Number(y.revision)-Number(x.revision))[0].events[0].after;
  const visible = (await read()).legs.find(l=>l.leg_id===a);
  assert.equal(visible.gate,last.gate);
  assert.equal(visible.pax,165);
  assert.equal(visible.scheduled_time,'11:00:00');
  console.log('PASS: counter replacement, concurrent add/remove, schedule merge, overnight invalidation and eight queued edits');

  const deletion = change(b,{status:'active',deletion_reason:null},{status:'deleted',deletion_reason:'removed'});
  await conflict(()=>edit(deletion,{schedule:true}));
  await edit(deletion,{schedule:true,rev:(await read()).snapshot.revision});
  await assert.rejects(()=>apply([gate(c,3),gate(b,2)]),e=>['P0002','PT409'].includes(e.code));
  assert.equal((await read()).legs.find(l=>l.leg_id===c).gate,7,'failed batch must not partially apply');
  console.log('PASS: stale destructive edit, deletion, atomic rollback');
  const legacyId = randomUUID();
  const rev = (await read()).snapshot.revision;
  const old = change(c,{gate:7},{gate:6});
  const legacy = await one('select public.apply_operational_resource_changes_v1($1,$2,$3) r',[legacyId,rev,JSON.stringify([old])]);
  assert.deepEqual(await edit(old,{id:legacyId,rev,retry:true}),legacy.r);
  await asAdmin();
  const migration = new URL('../migrations/20261225120000_operational_ordered_edits_v1.sql',import.meta.url);
  await db.exec(await readFile(new URL(migration.href.replace(/\.sql$/,'.rollback.sql')),'utf8'));
  await db.exec(await readFile(migration,'utf8'));
  await asWriter();
  assert.deepEqual(await edit(gate(a,5),{id:first.requestId,retry:true}),first);
  console.log('PASS: resource locks, individual windows, pre-upgrade receipt and rollback/reapply');
} finally {
  await db.close();
}
