import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { buildM0Fixture, M0_FIXTURE, seasonalRow } from './seasonal_operational_separation_fixture.mjs';

const migration = new URL('../migrations/20261220100000_seasonal_indexed_sunday.sql', import.meta.url);
const rollback = new URL('../migrations/20261220100000_seasonal_indexed_sunday.rollback.sql', import.meta.url);
const ctx = await buildM0Fixture();
const { db, asWriter, asAdmin } = ctx;
const row = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const rpc = async (name, params, args) => (await row(`select public.${name}(${params}) as result`, args)).result;

try {
  // Rebuild the publish chain so this suite exercises a real immutable version.
  for (const name of ['20261212160000_seasonal_publish_retirement', '20261212100000_seasonal_publish_adoption_plan', '20261212090000_seasonal_publish_adoption', '20261009110000_schedule_preview_lifecycle_v1', '20261009100000_operational_incremental_projection_v1', '20261009090000_seasonal_snapshot_integrity_indexed_v1', '20261008100000_seasonal_version_management_v1']) {
    await db.exec(await readFile(new URL(`../migrations/${name}.rollback.sql`, import.meta.url), 'utf8'));
  }
  await db.exec(await readFile(new URL('../migrations/20261008090000_seasonal_publish_safety_v1.rollback.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../migrations/20260928210000_seasonal_publish_v1.rollback.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../migrations/20260928210000_seasonal_publish_v1.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../migrations/20261008090000_seasonal_publish_safety_v1.sql', import.meta.url), 'utf8'));

  await asWriter();
  await db.query("select public.run_seasonal_operational_backfill_v1('2026-10-01',$1::uuid)", [M0_FIXTURE.writerId]);
  const dates = await row("select ((now() at time zone 'Asia/Ho_Chi_Minh')::date + ((7-extract(dow from now() at time zone 'Asia/Ho_Chi_Minh')::integer)%7) + 7)::text sunday, ((now() at time zone 'Asia/Ho_Chi_Minh')::date + ((7-extract(dow from now() at time zone 'Asia/Ho_Chi_Minh')::integer)%7) + 8)::text other");
  await asAdmin();
  await db.exec(await readFile(new URL('../migrations/20261008100000_seasonal_version_management_v1.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../migrations/20261009090000_seasonal_snapshot_integrity_indexed_v1.sql', import.meta.url), 'utf8'));
  await asWriter();
  const req = randomUUID();
  const staged = await rpc('stage_seasonal_draft_import_v1', '$1::jsonb', [JSON.stringify({
    requestId: req, checksum: req, seasonCode: 'W99', expectedRevision: '0', fileName: 'indexed-sunday.xlsx', sourceRows: [
      seasonalRow({ rowIndex: 1, effective: dates.sunday, discontinue: dates.other, arrFlight: '701', arrRoute: 'TPE', sta: '10:00' }),
    ],
  })]);
  assert.equal(staged.status, 'validated', JSON.stringify(staged));
  const imported = await rpc('commit_seasonal_draft_import_v1', '$1::uuid,$2', [staged.batchId, staged.previewHash]);
  const season = imported.seasonId;
  const preview = await rpc('preview_seasonal_publish_v1', '$1,$2::uuid', [season, randomUUID()]);
  const published = await rpc('commit_seasonal_publish_v1', '$1,$2::uuid,$3', [season, preview.previewId, preview.previewHash]);
  assert.equal(published.status, 'committed');

  await asAdmin();
  const original = await row('select snapshot_payload, checksum from public.seasonal_publish_snapshots where version_id=$1', [published.versionId]);
  const payloadBefore = JSON.stringify(original.snapshot_payload);
  await db.exec('set session_replication_role = replica');
  await db.query(`update public.seasonal_published_snapshot_flights
    set draft_payload=jsonb_set(draft_payload,'{day_of_week}','7'::jsonb)
    where version_id=$1 and draft_payload->>'date'=$2`, [published.versionId, dates.sunday]);
  await db.exec('set session_replication_role = origin');
  await db.exec(await readFile(migration, 'utf8'));
  const patchedDefs = await row(`select
    pg_get_functiondef('public.get_seasonal_published_export_snapshot_v1(uuid)'::regprocedure) export_def,
    pg_get_functiondef('public.restore_seasonal_published_draft_v1(text, uuid, uuid, bigint, uuid)'::regprocedure) restore_def`);
  await db.exec(await readFile(migration, 'utf8'));
  assert.deepEqual(await row(`select
    pg_get_functiondef('public.get_seasonal_published_export_snapshot_v1(uuid)'::regprocedure) export_def,
    pg_get_functiondef('public.restore_seasonal_published_draft_v1(text, uuid, uuid, bigint, uuid)'::regprocedure) restore_def`), patchedDefs, 'migration reapply is stable');

  await asWriter();
  const exported = await rpc('get_seasonal_published_export_snapshot_v1', '$1::uuid', [published.versionId]);
  const sundayFlight = exported.flightRecords.find(f => f.date === dates.sunday);
  const otherFlight = exported.flightRecords.find(f => f.date === dates.other);
  assert.equal(sundayFlight.day_of_week, 0, 'indexed Sunday 7 is normalized in export');
  assert.equal(otherFlight.day_of_week, 1, 'non-Sunday is preserved');
  const window = await rpc('get_seasonal_draft_window_v1', '$1', [season]);
  const restored = await rpc('restore_seasonal_published_draft_v1', '$1,$2::uuid,$3::uuid,$4::bigint,$5::uuid', [season, published.versionId, randomUUID(), window.revision, window.epoch]);
  assert.equal(restored.status, 'committed');
  const drafts = await db.query('select date, day_of_week from public.seasonal_flight_drafts where season_id=$1 order by date', [season]);
  assert.deepEqual(drafts.rows.map(x => [x.date, x.day_of_week]), [[dates.sunday, 0], [dates.other, 1]]);

  await asAdmin();
  const stored = await row('select snapshot_payload, checksum from public.seasonal_publish_snapshots where version_id=$1', [published.versionId]);
  assert.equal(JSON.stringify(stored.snapshot_payload), payloadBefore, 'immutable source snapshot is unchanged');
  assert.equal(stored.checksum, original.checksum, 'snapshot checksum is unchanged');
  await db.exec(await readFile(rollback, 'utf8'));
  await db.exec(await readFile(migration, 'utf8'));
  console.log('PASS: indexed snapshot Sunday export/restore normalization, non-Sunday preservation, checksum immutability and migration reapply/rollback');
} finally {
  await ctx.close();
}
