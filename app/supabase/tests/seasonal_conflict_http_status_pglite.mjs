import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { buildM0Fixture, M0_FIXTURE } from './seasonal_operational_separation_fixture.mjs';

const sql = (suffix) => readFile(new URL('../migrations/20261220110000_seasonal_conflict_http_status' + suffix, import.meta.url), 'utf8');
const { db, asWriter, asAdmin } = await buildM0Fixture();
const season = M0_FIXTURE.seasonW26;
const call = async (query, params) => (await db.query('select public.' + query + ' as result', params)).rows[0].result;
const window = () => call('get_seasonal_draft_window_v1($1)', [season]);
const apply = (revision, change, request = randomUUID()) =>
  call('apply_seasonal_draft_changes_v1($1,$2,$3,$4)', [season, request, revision, JSON.stringify([change])]);
const conflict = (promise, message) => assert.rejects(promise, { code: 'PT409', message });
try {
  const forward = await sql('.sql');
  const rollback = await sql('.rollback.sql');
  const definitions = async () => (await db.query(
    `select oid::regprocedure::text as signature, pg_get_functiondef(oid) as def
       from pg_proc where pronamespace='public'::regnamespace and prokind='f'
        and has_function_privilege('authenticated',oid,'execute') and prosrc ~ '40001|PT409'
       order by 1`)).rows;
  const patched = await definitions();
  await db.exec(rollback);
  const original = await definitions();
  assert.equal(original.filter(row => row.def.includes("'40001'")).length, 13);
  assert.deepEqual(patched, original.map(row => ({ ...row, def: row.def.replaceAll("'40001'", "'PT409'") })));
  await db.exec(rollback);
  assert.deepEqual(await definitions(), original);
  await db.exec(forward);
  await db.exec(forward);
  assert.deepEqual(await definitions(), patched);

  const other = randomUUID();
  await db.query("insert into auth.users(id,email) values ($1,'other@example.test')", [other]);
  await db.query("insert into public.app_operators(user_id,email,username,display_name) values ($1,'other@example.test','other','Other')", [other]);
  await db.query("insert into public.app_operator_permission_overrides(user_id,permission_key,effect) values ($1,'seasonal.read','allow'),($1,'seasonal.write','allow')", [other]);
  await asWriter();
  const initial = await window();
  const request = randomUUID();
  const change = { draftId: 'NX977-SUN', expected: null, patch: {
    type: 'D', airline: 'NX', flight_number: 'NX977', route: 'SGN', date: '2026-12-20',
    schedule: '20:45', aircraft: '789', counters: [], checkin_windows: [],
  } };
  const receipt = await apply(initial.revision, change, request);
  const saved = await window();
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  const edit = { draftId: change.draftId, expected: { schedule: '19:30' }, patch: { schedule: '22:00' } };
  await conflict(apply(initial.revision, edit), /Draft revision changed/);
  await conflict(apply(saved.revision, edit), /Draft field preimage changed/);
  await conflict(apply(saved.revision, { ...edit, draftId: 'missing' }), /requires null preimage/);
  await conflict(call('get_seasonal_draft_export_snapshot_v1($1,$2,$3)', [season, initial.epoch, initial.revision]), /Draft snapshot changed/);
  for (const planning of [true, false]) {
    await conflict(call('get_detailed_scoped_records_v1($1,$2,$3,$4)', [season, [change.draftId], planning, 'old']), /DETAILED_SCOPE_REVISION_CHANGED/);
  }
  await asWriter();
  assert.deepEqual(await apply(initial.revision, change, request), receipt, 'lost response must replay the original receipt');
  assert.deepEqual(await window(), saved, 'no partial updates, duplicate write or revision bump');
  await conflict(call('preview_daily_authority_reset_v1($1,$2,$3)', [season, [M0_FIXTURE.dailyDate], -1]), /Stale Daily/);
  await conflict(call('reset_daily_authority_v1($1,$2,$3,$4,$5,$6)', [randomUUID(), season, [M0_FIXTURE.dailyDate], -1, '', 'outdated preview']), /Stale Daily/);
  await asAdmin();
  assert.equal((await db.query('select count(*)::int as n from public.seasonal_draft_mutation_receipts where request_id=$1', [request])).rows[0].n, 1);
  console.log('PASS: reversible conflicts, two writers, lost receipt, stale export, detailed reads and Daily reset');
} finally {
  await db.close();
}
