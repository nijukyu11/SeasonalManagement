import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { buildM0Fixture, M0_FIXTURE, seasonalRow } from './seasonal_operational_separation_fixture.mjs';
import { analyzeScheduleChanges } from '../../src/lib/seasonalScheduleAnalysis.ts';

const { db, asAdmin, asWriter } = await buildM0Fixture();
const filters = { search: '', field: 'all', changeType: 'all', dateFrom: '', dateTo: '' };
try {
  await asAdmin();
  await db.query("select public.run_seasonal_operational_backfill_v1('2026-10-01',$1::uuid)", [M0_FIXTURE.writerId]);
  await asWriter();
  const call = async (sql, args) => (await db.query(`select public.${sql} r`, args)).rows[0].r;
  const id = randomUUID();
  const dates = (await db.query(`select (current_date+8)::text effective,(current_date+17)::text discontinue`)).rows[0];
  const stage = await call('stage_seasonal_draft_import_v1($1::jsonb)', [JSON.stringify({
    requestId: id, checksum: id, seasonCode: 'W99', expectedRevision: '0', fileName: 'changes.xlsx',
    sourceRows: [seasonalRow({ ...dates, rowIndex: 1, arrFlight: '701', arrRoute: 'HAN', sta: '08:00',
      depFlight: '702', depRoute: 'SGN', std: '09:30', depFlightType: 'PAX', depFlightCategory: 'J', depIntDomInd: 'I' })],
  })]);
  assert.equal(stage.status, 'validated', JSON.stringify(stage));
  const { seasonId } = await call('commit_seasonal_draft_import_v1($1::uuid,$2)', [stage.batchId, stage.previewHash]);
  const schedule = 'get_seasonal_schedule_changes_v1($1,$2,$3,null,$4)';
  const draft = await call(schedule, [null, seasonId, null, null]);
  const [card] = analyzeScheduleChanges(draft.schedule, { ...filters, search: 'JX702' });
  assert.equal(card.pair, true, JSON.stringify(draft.schedule).slice(0,1200));
  assert.equal(card.count, 10);
  assert.equal(card.impact, 20);
  assert.equal(card.lines[0].periods.length, 1);
  await assert.rejects(call(schedule, [null, seasonId, null, -1]), { code: 'PT409' });
  const publish = async () => {
    const p = await call('preview_seasonal_publish_v1($1,$2::uuid)', [seasonId,randomUUID()]);
    assert.equal(p.status,'ready',JSON.stringify(p));
    return (await call('commit_seasonal_publish_v1($1,$2::uuid,$3,$4,true)', [seasonId,p.previewId,p.previewHash,'PA3'])).versionId;
  };
  const v1 = await publish();
  assert.deepEqual((await call(schedule,[null,seasonId,null,null])).schedule, []);
  await assert.rejects(call(schedule,[null,seasonId,v1,-1]),{code:'PT409'});
  const initial = await call(schedule, [v1,null,null,null]);
  assert.deepEqual(initial.schedule,draft.schedule);
  const win = await call('get_seasonal_draft_window_v1($1)',[seasonId]);
  const leg = win.drafts.find(d => d.type === 'A');
  await call('apply_seasonal_draft_changes_v1($1,$2::uuid,$3::bigint,$4::jsonb)',[seasonId,randomUUID(),win.revision,
    JSON.stringify([{ draftId: leg.draft_id, expected:{schedule:leg.schedule}, patch:{schedule:'08:30'} }])]);
  const changed = await call(schedule,[null,seasonId,null,null]);
  assert.equal(changed.baseVersion.versionId,v1);
  const context = changed.schedule.filter(g => g.kind === 'unchanged');
  assert.equal(context.flatMap(g => g.dates).length, 9);
  assert.ok(context.every(g => g.legs.length === 2));
  const cards = analyzeScheduleChanges(changed.schedule,filters);
  assert.equal(cards.length,1);
  assert.equal(cards[0].pair,false);
  assert.match(cards[0].description[0],/\+30 phút/);
  const v2 = await publish();
  const latest = await call(schedule,[null,seasonId,v2,null]);
  assert.deepEqual(latest.schedule,[]);
  assert.equal(latest.baseVersion.versionId,v2);
  const older = await call(schedule,[null,seasonId,v1,null]);
  assert.deepEqual(analyzeScheduleChanges(older.schedule,filters),cards);
  const compared = await call(schedule,[v2,null,null,null]);
  assert.deepEqual(analyzeScheduleChanges(compared.schedule,filters),cards);
  const reverse = await call(schedule,[v1,null,v2,null]);
  assert.match(analyzeScheduleChanges(reverse.schedule,filters)[0].description[0],/-30 phút/);
  await db.exec('begin');
  const current = await call('get_seasonal_draft_window_v1($1)',[seasonId]);
  const pair = current.drafts.filter(d => d.date === current.drafts[0].date);
  await call('apply_seasonal_draft_changes_v1($1,$2::uuid,$3::bigint,$4::jsonb)',[seasonId,randomUUID(),current.revision,
    JSON.stringify(pair.map(d => ({ draftId:d.draft_id, expected:{status:d.status,deletion_reason:d.deletion_reason ?? null},
      patch:{status:'deleted',deletion_reason:'planning_removed'} })))]);
  const removed = await call(schedule,[null,seasonId,v2,null]);
  assert.equal(analyzeScheduleChanges(removed.schedule,filters)[0].impact,2);
  assert.equal(removed.schedule.find(g => g.kind === 'removed').legs.length,2);
  await db.exec('rollback');
  await asAdmin();
  await db.exec('set role anon');
  await assert.rejects(call(schedule,[v1,null,null,null]),{code:'42501'});
  await db.exec('reset role');
  const payload = '../migrations/20261213100000_seasonal_schedule_changes_payload_v2';
  const digest = async () => (await db.query(`select md5(pg_get_functiondef(
    'public.get_seasonal_schedule_changes_v1(uuid,text,uuid,text,bigint)'::regprocedure)) as hash`)).rows[0].hash;
  const active = '../migrations/20261213140000_seasonal_schedule_changed_draft';
  await db.exec(await readFile(new URL('../migrations/20261220110000_seasonal_conflict_http_status.rollback.sql',import.meta.url),'utf8'));
  const activeHash = await digest();
  await db.exec(await readFile(new URL(`${active}.rollback.sql`,import.meta.url),'utf8'));
  assert.equal(await digest(),'293e8cb0905c856fbc43520a11fb2e48');
  await asWriter();
  assert.deepEqual(await call(schedule,[null,seasonId,v1,null]),older);
  await asAdmin();
  const fast = '../migrations/20261213120000_seasonal_schedule_draft_fast_path';
  const fastHash = await digest();
  await db.exec(await readFile(new URL(`${fast}.rollback.sql`,import.meta.url),'utf8'));
  assert.equal(await digest(),'7eb841dcd018ad3ab0ff94463e8ce0a3');
  await asWriter();
  assert.deepEqual(await call(schedule,[null,seasonId,v2,null]),latest);
  await asAdmin();
  const optimized = await digest();
  await db.exec(await readFile(new URL(`${payload}.rollback.sql`,import.meta.url),'utf8'));
  assert.equal(await digest(),'5dd466ff8b402abd9d59d50e11f53503');
  await asWriter();
  assert.deepEqual(analyzeScheduleChanges((await call(schedule,[v2,null,null,null])).schedule,filters),cards);
  await asAdmin();
  await db.exec(await readFile(new URL(`${payload}.sql`,import.meta.url),'utf8'));
  assert.equal(await digest(),optimized);
  console.log('Optimized RPC digest:',optimized);
  await db.exec(await readFile(new URL(`${fast}.sql`,import.meta.url),'utf8'));
  assert.equal(await digest(),fastHash);
  console.log('Fast draft RPC digest:',fastHash);
  await db.exec(await readFile(new URL(`${active}.sql`,import.meta.url),'utf8'));
  assert.equal(await digest(),activeHash);
  console.log('Changed draft RPC digest:',activeHash);
  await db.exec(await readFile(new URL('../migrations/20261212173000_seasonal_schedule_changes.rollback.sql',import.meta.url),'utf8'));
  await assert.rejects(call(schedule,[v1,null,null,null]),{code:'42883'});
  console.log('PASS: draft, 10 pairs, published snapshots, one-sided edit, reverse base, revision, permissions, rollback');
} finally {
  await db.close();
}
