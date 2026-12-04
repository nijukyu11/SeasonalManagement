import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openM0FixtureDb, seedM0OperatorsAndSeasons } from './seasonal_operational_separation_fixture.mjs';
import { stripPsqlMetaCommands } from './seasonal_operational_separation_test_support.mjs';

const MIGRATION = '20261205090000_checkin_counter_layouts_v1';
const sql = async (suffix) => stripPsqlMetaCommands(await readFile(new URL(`../migrations/${MIGRATION}${suffix}`, import.meta.url), 'utf8'));
const ctx = await openM0FixtureDb();
const { db, asWriter, asAdmin } = ctx;
const rows = async (text, params) => (await db.query(text, params)).rows;
const rejected = async (text, code) => {
  await assert.rejects(db.exec(text), (error) => error.code === code, `${text} must fail with ${code}`);
};
const revision = async () => Number((await rows('select revision from public.operational_workspace_revision'))[0].revision);

try {
  await seedM0OperatorsAndSeasons(ctx);
  assert.equal((await rows('select * from public.operational_checkin_layouts')).length, 0, 'empty catalog seeds no base layout');

  // Re-apply over a populated catalog: the base layout mirrors CT01/CT02 exactly.
  await db.exec(await sql('.rollback.sql'));
  await db.exec(`
    insert into public.operational_checkin_counters(id,label,sort_order) values
      ('c1','1',1),('c2','2',2),('c3','3',3),('c4','4',4),('m1','M1',5);
    insert into public.operational_checkin_counter_groups(id,name,bhs,sort_order) values ('ct01','CT01','CT01',1),('ct02','CT02','CT02',2);
    insert into public.operational_checkin_counter_group_members(group_id,counter_id,sort_order) values
      ('ct01','c1',0),('ct01','c2',1),('ct02','c3',0),('ct02','c4',1);`);
  await db.exec(await sql('.sql'));
  assert.deepEqual(await rows('select id,name,effective_from from public.operational_checkin_layouts'), [{ id: 'layout-base', name: 'Hiện tại', effective_from: null }]);
  assert.deepEqual(await rows('select id,name,bhs,sort_order from public.operational_checkin_layout_groups order by sort_order'), [
    { id: 'ct01', name: 'CT01', bhs: 'CT01', sort_order: 1 },
    { id: 'ct02', name: 'CT02', bhs: 'CT02', sort_order: 2 },
  ]);
  assert.deepEqual(await rows('select counter_id,group_id,counter_type,segment,sort_order from public.operational_checkin_layout_members order by sort_order'), [
    { counter_id: 'c1', group_id: 'ct01', counter_type: 'traditional', segment: 'CT01', sort_order: 1 },
    { counter_id: 'c2', group_id: 'ct01', counter_type: 'traditional', segment: 'CT01', sort_order: 2 },
    { counter_id: 'c3', group_id: 'ct02', counter_type: 'traditional', segment: 'CT02', sort_order: 3 },
    { counter_id: 'c4', group_id: 'ct02', counter_type: 'traditional', segment: 'CT02', sort_order: 4 },
    { counter_id: 'm1', group_id: null, counter_type: 'traditional', segment: null, sort_order: 5 },
  ]);

  // Operators write dated layouts; each write invalidates window snapshots.
  const revisionBefore = await revision();
  await asWriter();
  await db.exec(`
    insert into public.operational_checkin_layouts(id,name,effective_from) values ('layout-2027','Sau mở rộng','2027-05-01T00:00');
    insert into public.operational_checkin_layout_groups(layout_id,id,name,bhs,sort_order) values ('layout-2027','ct03','CT03','CT03',3);
    insert into public.operational_checkin_layout_members(layout_id,counter_id,group_id,counter_type,segment) values ('layout-2027','c3','ct03','sbd','C-2');`);
  await asAdmin();
  assert.ok(await revision() > revisionBefore, 'layout edits bump the workspace revision');

  await rejected(`insert into public.operational_checkin_layouts(id,name,effective_from) values ('second-base','Base 2',null)`, '23505');
  await rejected(`insert into public.operational_checkin_layouts(id,name,effective_from) values ('same-start','Dup','2027-05-01T00:00')`, '23505');
  await rejected(`insert into public.operational_checkin_layouts(id,name,effective_from) values ('bad-start','Bad','2027-05-01 00:00')`, '23514');
  await rejected(`insert into public.operational_checkin_layout_members(layout_id,counter_id,counter_type) values ('layout-2027','c4','kiosk')`, '23514');
  await rejected(`insert into public.operational_checkin_layout_members(layout_id,counter_id,group_id) values ('layout-2027','c4','ct01')`, '23503');
  await rejected(`delete from public.operational_checkin_layout_groups where layout_id='layout-2027' and id='ct03'`, '23503');

  // Non-operators and anon see nothing and cannot write.
  await db.exec('set role authenticated');
  await db.query(`select pg_catalog.set_config('request.jwt.claim.sub', $1, false)`, ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']);
  assert.equal((await rows('select * from public.operational_checkin_layout_members')).length, 0);
  await rejected(`insert into public.operational_checkin_layouts(id,name) values ('x','X')`, '42501');
  await db.exec('set role anon');
  await rejected('select * from public.operational_checkin_layouts', '42501');
  await asAdmin();

  // Deleting a layout removes its clusters and members in one statement.
  await db.exec(`delete from public.operational_checkin_layouts where id='layout-2027'`);
  assert.equal(Number((await rows(`select count(*) as n from public.operational_checkin_layout_members where layout_id='layout-2027'`))[0].n), 0);

  // Rollback writes base-layout clusters back to the legacy tables.
  await db.exec(`update public.operational_checkin_layout_members set group_id='ct02', segment='CT02' where counter_id='c2'`);
  await db.exec(await sql('.rollback.sql'));
  assert.deepEqual(await rows('select group_id,counter_id from public.operational_checkin_counter_group_members order by counter_id'), [
    { group_id: 'ct01', counter_id: 'c1' },
    { group_id: 'ct02', counter_id: 'c2' },
    { group_id: 'ct02', counter_id: 'c3' },
    { group_id: 'ct02', counter_id: 'c4' },
  ]);
  assert.equal((await rows(`select to_regclass('public.operational_checkin_layouts') as t`))[0].t, null);
  await db.exec(await sql('.sql'));
  assert.equal(Number((await rows('select count(*) as n from public.operational_checkin_layout_members'))[0].n), 5, 're-apply after rollback reseeds the base layout');
  console.log('Check-in layouts: base seed, dated layout writes, constraints, revision bump, RLS, cascade and rollback passed.');
} finally {
  await db.close();
}
