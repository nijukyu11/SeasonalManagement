import assert from 'node:assert/strict';
import { buildM0Fixture, M0_FIXTURE } from './seasonal_operational_separation_fixture.mjs';

const { db, asWriter, asAdmin } = await buildM0Fixture();
const row = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const window = async () => (
  await row('select public.get_seasonal_draft_window_v1($1,$2) r', [M0_FIXTURE.seasonW26, 500])
).r;

try {
  await asWriter();
  const initial = await window();
  const sundayDate = '2026-12-20';
  assert.equal(new Date(`${sundayDate}T00:00:00Z`).getUTCDay(), 0);
  const sundayDraftId = 'DOW-SUNDAY';
  const receipt = await row(
    'select public.apply_seasonal_draft_changes_v1($1,$2::uuid,$3::bigint,$4::jsonb) r',
    [
      M0_FIXTURE.seasonW26,
      '70000000-0000-4000-8000-000000000001',
      initial.revision,
      JSON.stringify([{
        draftId: sundayDraftId,
        expected: null,
        patch: {
          type: 'D', airline: 'NX', flight_number: 'NX977', route: 'SGN', date: sundayDate,
          schedule: '20:45', aircraft: '789', pax: 0, counters: [], checkin_windows: [],
        },
      }]),
    ],
  );
  const event = receipt.r.events.find((entry) => entry.draftId === sundayDraftId);
  assert.equal(event.after.day_of_week, 0, 'Sunday draft must persist day_of_week=0 (JS getUTCDay contract)');

  const updatedWindow = await window();
  const updated = updatedWindow.drafts.find((draft) => draft.draft_id === sundayDraftId);
  assert.equal(updated.day_of_week, 0);
  const exported = await row(
    'select public.get_seasonal_draft_export_snapshot_v1($1,$2::uuid,$3::bigint) r',
    [M0_FIXTURE.seasonW26, updatedWindow.epoch, updatedWindow.revision],
  );
  assert.equal(exported.r.flightRecords.find((record) => record.record_id === sundayDraftId).day_of_week, 0);

  const edited = await row(
    'select public.apply_seasonal_draft_changes_v1($1,$2::uuid,$3::bigint,$4::jsonb) r',
    [
      M0_FIXTURE.seasonW26,
      '70000000-0000-4000-8000-000000000002',
      updatedWindow.revision,
      JSON.stringify([{ draftId: sundayDraftId, expected: { schedule: '20:45' }, patch: { schedule: '21:15' } }]),
    ],
  );
  assert.equal(edited.r.events.find((entry) => entry.draftId === sundayDraftId).after.day_of_week, 0,
    'Sunday schedule edit must keep day_of_week=0');

  await asAdmin();
  const mapped = await row(
    "select public.seasonal_published_flight_to_draft_json_v1($1::jsonb,'season-test') r",
    [JSON.stringify({ draftId: 'P1', type: 'D', airline: 'NX', flightNumber: 'NX977', date: '2026-12-20', schedule: '20:45', dayOfWeek: 7, status: 'active' })],
  );
  assert.equal(mapped.r.day_of_week, 0, 'published snapshot read normalizes legacy Sunday dayOfWeek=7');

  const base = {
    draftId: 'F1', type: 'D', airline: 'NX', flightNumber: 'NX977', route: 'SGN', schedule: '20:45',
    date: '2026-12-20', scheduledDate: '2026-12-20', operationalDate: '2026-12-20', dayOfWeek: 0, status: 'active', action: 'modified',
  };
  const drift = await db.query(
    'select change_type, changed_fields from public.seasonal_planning_diff_v1($1::jsonb,$2::jsonb)',
    [
      JSON.stringify({ flights: [{ ...base, dayOfWeek: 7 }] }),
      JSON.stringify({ flights: [base] }),
    ],
  );
  assert.deepEqual(drift.rows, [{ change_type: 'unchanged', changed_fields: [] }]);
  const real = await db.query(
    'select change_type, changed_fields from public.seasonal_planning_diff_v1($1::jsonb,$2::jsonb)',
    [
      JSON.stringify({ flights: [{ ...base, schedule: '21:00', dayOfWeek: 7 }] }),
      JSON.stringify({ flights: [{ ...base, schedule: '22:00', dayOfWeek: 0 }] }),
    ],
  );
  assert.equal(real.rows[0].change_type, 'modified');
  assert.equal(real.rows[0].changed_fields.includes('schedule'), true);
  assert.equal(real.rows[0].changed_fields.includes('dayOfWeek'), false);

  console.log('seasonal_draft_day_of_week_pglite: ok');
} finally {
  await db.close();
}
