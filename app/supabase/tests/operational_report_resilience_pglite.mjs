import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSeasonalOperationalSeparationDb } from './seasonal_operational_separation_test_support.mjs';

const { db } = await createSeasonalOperationalSeparationDb();
const rows = async sql => (await db.query(sql)).rows;
const refresh = full => rows(`select reporting.refresh_operational_canonical_legs_v1(${full})`);
const snapshot = () => rows('select * from reporting.canonical_flight_legs order by business_leg_key');
const report = async () => (await rows("select public.get_public_traffic_report_v2('2027-03-27','2027-03-28') as r"))[0].r;
const migration = '../migrations/20261215090000_operational_report_resilience';
try {
  const summaryMigration = '../migrations/20261215100000_traffic_report_summary_v2';
  await db.exec(await readFile(new URL(`${summaryMigration}.rollback.sql`, import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL(`${migration}.rollback.sql`, import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL(`${migration}.sql`, import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL(`${summaryMigration}.sql`, import.meta.url), 'utf8'));
  await db.exec(`insert into public.operational_flight_legs
    (leg_key, operational_date, scheduled_date, scheduled_time, side, airline, flight_number, status, source_type, pax)
    select concat_ws(chr(31),'A',day,'TW',f), day::date,d::date,t::time,'ARR','TW',f,'active','operational_manual',120
    from (values ('TW025','2027-03-27','2027-03-28','00:10'), ('TW025','2027-03-28','2027-03-28','23:50'),
      ('TW030','2027-03-27','2027-03-28','04:50'), ('TW031','2027-03-27','2027-03-27','23:55')) v(f,day,d,t)`);
  await refresh(true);
  await rows("select reporting.cutover_operational_readers_v1('fixture')");
  const initial = await report();
  assert.equal(initial.current.flights, 4);
  assert.equal(initial.source_mode, 'live');
  const summary = (await rows("select public.get_public_traffic_report_v2('2027-03-28','2027-03-28',p_payload_scope=>'summary') as r"))[0].r;
  assert.equal(summary.current.flights, 1);
  assert.equal(summary.comparison_dimensions.airline[0].flights, 3);
  assert.equal(summary.dimensions_truncated, false);
  const version = async () => (await rows("select public.get_public_traffic_report_v2(p_payload_scope=>'version') as r"))[0].r;
  assert.equal((await version()).source_watermark, initial.source_watermark);
  const original = await snapshot();
  assert.equal(original.filter(x => x.flight_number === 'TW025').length, 2);
  for (const change of [
    "scheduled_time='05:10',operational_date='2027-03-28',leg_key=concat_ws(chr(31),'A','2027-03-28','TW','TW030') where flight_number='TW030'",
    "scheduled_time='00:05',scheduled_date='2027-03-28' where flight_number='TW031'",
    "status='cancelled',deletion_reason='fixture cancellation' where flight_number='TW031'",
    "status='active',deletion_reason=null where flight_number='TW031'",
  ]) {
    const before = await report();
    await db.exec(`update public.operational_flight_legs set ${change}; update public.operational_workspace_revision set revision=revision+1 where singleton`);
    const stale = await report();
    assert.equal(stale.source_mode,'snapshot-fallback');
    assert.equal((await version()).source_mode, 'snapshot-fallback');
    assert.equal(stale.source_watermark,before.source_watermark);
    assert.equal(stale.projection_refreshed_at,before.projection_refreshed_at);
    assert.deepEqual(stale.current,before.current);
    await refresh(false);
    const incremental = await snapshot();
    assert.equal(incremental.length,change.includes('cancelled') ? 3 : 4);
    await refresh(true);
    assert.deepEqual(await snapshot(),incremental);
    assert.equal((await report()).source_mode,'live');
  }
  assert.deepEqual((await snapshot()).map(x=>x.business_leg_key),original.map(x=>x.business_leg_key));
  console.log('Report identity, cutover, stale reads and incremental/full parity passed');
} finally { await db.close(); }
