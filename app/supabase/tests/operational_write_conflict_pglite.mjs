import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildM0Fixture } from './seasonal_operational_separation_fixture.mjs';

const migration = new URL('../migrations/20261220090000_operational_write_conflict_http_status.sql', import.meta.url);
const forward = await readFile(migration, 'utf8');
const rollback = await readFile(new URL(migration.href.replace(/\.sql$/, '.rollback.sql')), 'utf8');
const ctx = await buildM0Fixture();
const { db } = ctx;
const functions = ['apply_operational_resource_changes_v1', 'apply_operational_flight_schedule_changes_v1', 'create_operational_flight_legs_v1'];
const digests = async () => (await db.query(`
  select proname, md5(pg_get_functiondef(oid)) as digest from pg_proc
  where pronamespace = 'public'::regnamespace and proname = any($1::text[]) order by proname
`, [functions])).rows;

try {
  await ctx.asAdmin();
  const patched = await digests();
  await db.exec(forward);
  assert.deepEqual(await digests(), patched);
  await db.exec(rollback);
  const original = await digests();
  await db.exec(forward);
  assert.deepEqual(await digests(), patched);
  console.log({ original, patched });

  const legId = '20000000-0000-4000-8000-000000000901';
  await db.query(`insert into public.operational_flight_legs
    (leg_id, leg_key, operational_date, scheduled_date, scheduled_time, side, airline, flight_number, source_type)
    values ($1, 'A'||chr(31)||'2030-03-31'||chr(31)||'VN'||chr(31)||'VN900',
      '2030-03-31', '2030-03-31', '06:00', 'ARR', 'VN', 'VN900', 'operational_manual')`, [legId]);
  const state = async () => (await db.query(`select revision, (select count(*) from public.operational_mutation_receipts) receipts,
    (select count(*) from public.operational_change_events) events from public.operational_workspace_revision where singleton`)).rows;
  const before = await state();
  const revision = Number(before[0].revision);
  await ctx.asWriter();
  const changes = [{ legId, expected: { gate: 99 }, patch: { gate: 7 } }];
  for (const fn of functions) {
    const call = (rev) => db.query(`select public.${fn}(gen_random_uuid(), $1::bigint, $2::jsonb)`, [rev, JSON.stringify(changes)]);
    await assert.rejects(call(revision - 1), { code: 'PT409', message: /Lịch vận hành đã thay đổi/ });
    if (fn !== 'create_operational_flight_legs_v1') {
      await assert.rejects(call(revision), { code: 'PT409', message: /Thông tin chuyến bay đã thay đổi/ });
    }
  }
  await ctx.asAdmin();
  assert.deepEqual(await state(), before);
  assert.equal((await db.query('select gate from public.operational_flight_legs where leg_id=$1', [legId])).rows[0].gate, null);
  console.log('PASS: five PT409 conflicts, UI messages, unchanged revision, gate, events and receipts');
} finally {
  await ctx.close();
}
