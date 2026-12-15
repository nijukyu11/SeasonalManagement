import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeTrafficV2ApiEnvelope,
  isTrafficDimensionShareResponse,
  isTrafficV2ApiEnvelope,
  isTrafficV2ApiMonthlyTimelinePoint,
  type TrafficV2ApiEnvelope,
  type TrafficV2ApiMetricSet,
} from './trafficReportV2Contract.ts';

function metric(overrides: Partial<TrafficV2ApiMetricSet> = {}): TrafficV2ApiMetricSet {
  return {
    flights: 0,
    arrivals: 0,
    departures: 0,
    reported_pax: null,
    reported_legs: 0,
    due_legs: 0,
    missing_due_legs: 0,
    true_zero_reported_legs: 0,
    status: 'zero',
    ...overrides,
  };
}

function report(): TrafficV2ApiEnvelope['report'] {
  return {
    min_ops_date: '2025-10-25',
    max_ops_date: '2027-03-28',
    latest_completed_ops_date: '2026-08-30',
    day_count: 3,
    filter_options: { airline: ['VN'], route: ['HAN'], country: ['Vietnam'] },
    coverage: { selected_day_count: 3, covered_day_count: 1, partial_day_count: 1, missing_day_count: 1 },
    coverage_counts: { routes: 2, airlines: 1, countries: 1 },
    peak_day: { ops_date: '2026-08-30', flights: 1, status: 'available' },
    pax_coverage: { reported_legs: 2, due_legs: 3, percent: 66.7, status: 'available' },
    quality: { unknown_country_legs: 0, pax_due_missing_legs: 1, quarantined_duplicate_candidates: 0 },
    breakdowns: {
      aircraft_group: [],
      aircraft_type: [],
      peak_hour: Array.from({ length: 24 }, (_, hour) => ({
        hour_bucket: `${String(hour).padStart(2, '0')}:00`,
        bucket_minutes: 60 as const,
        time_basis: 'local' as const,
        arrivals: 0,
        departures: 0,
        regular_flights: { arrivals: [], departures: [] },
        suppressed: false,
      })),
      peak_hour_monthly: [],
      day_of_week: Array.from({ length: 7 }, (_, index) => ({
        day_index: (index + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7,
        calendar_days: 0,
        complete_day_count: 0,
        total_flights: null,
        average_flights: null,
        min_flights: null,
        max_flights: null,
        arrivals: null,
        average_arrivals: null,
        min_arrivals: null,
        max_arrivals: null,
        departures: null,
        average_departures: null,
        min_departures: null,
        max_departures: null,
        status: 'missing' as const,
        suppressed: false,
      })),
      day_of_week_monthly: [],
    },
  };
}

function payload(): TrafficV2ApiEnvelope {
  return {
    contract_version: 'traffic-report-v2',
    read_version_token: 'rv1.dGVzdA.c2ln',
    data_as_of: '2026-08-31T04:00:00.000Z',
    source_watermark: 50_000,
    data_version: 42,
    filter_hash: 'a'.repeat(64),
    source_mode: 'live',
    normalized_filter: {
      from: '2026-08-29',
      to: '2026-08-31',
      type: 'all',
      airline: [],
      route: [],
      country: [],
      comp: 'previous',
      tz: 'local',
    },
    current: metric({
      flights: 3,
      arrivals: 2,
      departures: 1,
      reported_pax: 120,
      reported_legs: 2,
      due_legs: 3,
      missing_due_legs: 1,
      true_zero_reported_legs: 1,
      status: 'partial',
    }),
    comparison: { ...metric(), from: '2026-08-26', to: '2026-08-28' },
    timeline: [
      {
        ops_date: '2026-08-29', flights: null, arrivals: null, departures: null,
        reported_pax: null, reported_legs: null, due_legs: null,
        missing_due_legs: null, true_zero_reported_legs: null, status: 'missing',
      },
      { ...metric({ flights: 1, arrivals: 1, reported_pax: 0, reported_legs: 1, due_legs: 1, true_zero_reported_legs: 1, status: 'complete' }), ops_date: '2026-08-30' },
      { ...metric({ status: 'future' }), ops_date: '2026-08-31' },
    ],
    dimensions: {},
    report: report(),
  };
}

test('traffic-report-v2 preserves NULL, true zero, and future as different states', () => {
  const input = payload();
  assert.equal(isTrafficV2ApiEnvelope(input), true);
  const decoded = decodeTrafficV2ApiEnvelope(input);
  assert.equal(decoded.timeline[0].reportedPax, null);
  assert.equal(decoded.timeline[0].reportedLegs, null);
  assert.equal(decoded.timeline[0].flights, null);
  assert.equal(decoded.timeline[1].reportedPax, 0);
  assert.equal(decoded.timeline[1].reportedLegs, 1);
  assert.equal(decoded.timeline[1].trueZeroReportedLegs, 1);
  assert.equal(decoded.timeline[2].status, 'future');
});
test('traffic-report-v2 accepts future timeline points with null flights for unscheduled dates', () => {
  const input = payload();
  input.normalized_filter.to = '2026-09-01';
  input.timeline.push({
    ops_date: '2026-09-01', flights: null, arrivals: null, departures: null,
    reported_pax: null, reported_legs: null, due_legs: null,
    missing_due_legs: null, true_zero_reported_legs: null, status: 'future',
  });
  assert.equal(isTrafficV2ApiEnvelope(input), true);
  const decoded = decodeTrafficV2ApiEnvelope(input);
  assert.equal(decoded.timeline[3].flights, null);
  assert.equal(decoded.timeline[3].status, 'future');
});

test('traffic-report-v2 rejects a fake zero when no Pax leg was reported', () => {
  const input = payload();
  input.timeline[1].reported_pax = 0;
  input.timeline[1].reported_legs = 0;
  assert.equal(isTrafficV2ApiEnvelope(input), false);
});

test('traffic-report-v2 rejects NULL when at least one Pax leg was reported', () => {
  const input = payload();
  input.timeline[1].reported_pax = null;
  assert.equal(isTrafficV2ApiEnvelope(input), false);
});

test('traffic-report-v2 requires a continuous date spine and A + D = all flights', () => {
  const missingDay = payload();
  missingDay.timeline.splice(1, 1);
  assert.equal(isTrafficV2ApiEnvelope(missingDay), false);

  const inconsistentDirection = payload();
  inconsistentDirection.current.departures = 2;
  assert.equal(isTrafficV2ApiEnvelope(inconsistentDirection), false);
});

test('traffic-report-v2 rejects a fake zero-flight value for an uncovered missing day', () => {
  const input = payload();
  input.timeline[0].flights = 0;
  input.timeline[0].arrivals = 0;
  input.timeline[0].departures = 0;
  assert.equal(isTrafficV2ApiEnvelope(input), false);
});

test('traffic-report-v2 rejects malformed network scope counts', () => {
  const negative = payload();
  negative.report.coverage_counts = { routes: -1, airlines: 1, countries: 1 };
  assert.equal(isTrafficV2ApiEnvelope(negative), false);

  const fractional = payload();
  fractional.report.coverage_counts = { routes: 1.5, airlines: 1, countries: 1 };
  assert.equal(isTrafficV2ApiEnvelope(fractional), false);
});

test('traffic-report-v2 exposes one immutable version envelope to every consumer', () => {
  const decoded = decodeTrafficV2ApiEnvelope(payload());
  assert.deepEqual(decoded.report.coverageCounts, { routes: 2, airlines: 1, countries: 1 });
  assert.deepEqual(decoded.version, {
    contractVersion: 'traffic-report-v2',
    readVersionToken: 'rv1.dGVzdA.c2ln',
    dataAsOf: '2026-08-31T04:00:00.000Z',
    sourceWatermark: 50_000,
    dataVersion: 42,
    filterHash: 'a'.repeat(64),
    sourceMode: 'live',
  });
});

test('traffic-report-v2 accepts an aggregate airline share response', () => {
  assert.equal(isTrafficDimensionShareResponse({
    contract_version: 'traffic-report-v2',
    dimension: 'airline',
    metric: 'flights',
    type: 'all',
    limit: 10,
    total_value: 100,
    top_rows: [{ key: 'VN', label: 'VN', value: 80, share: 0.8 }],
    other: { label: 'Khác', value: 20, share: 0.2 },
    source_watermark: 50_000,
    read_version_token: 'rv1.dGVzdA.c2ln',
  }), true);
});

test('traffic-report-v2 monthly point keeps period coverage separate from data status', () => {
  const point = {
    month: '2026-01', from: '2026-01-01', to: '2026-01-31', selected_day_count: 31,
    complete_day_count: 30, partial_day_count: 1, missing_day_count: 0,
    flights: 100, arrivals: 50, departures: 50, reported_pax: 10_000,
    reported_legs: 99, due_legs: 100, missing_due_legs: 1, true_zero_reported_legs: 0,
    period_status: 'complete', status: 'partial',
  };

  assert.equal(isTrafficV2ApiMonthlyTimelinePoint(point), true);
  assert.equal(isTrafficV2ApiMonthlyTimelinePoint({ ...point, period_status: 'future' }), false);
});
test('traffic-report-v2 validates flight_category breakdown when present and allows omission', () => {
  const withoutCategory = payload();
  delete withoutCategory.report.breakdowns.flight_category;
  assert.equal(isTrafficV2ApiEnvelope(withoutCategory), true);

  const withCategory = payload();
  withCategory.report.breakdowns.flight_category = [
    { key: 'scheduled', code: 'J', label: 'Thường lệ', flights: 7, arrivals: 4, departures: 3, reported_pax: 100, share: 1, suppressed: false },
  ];
  assert.equal(isTrafficV2ApiEnvelope(withCategory), true);

  const withNullableCategory = payload();
  withNullableCategory.report.breakdowns.flight_category = [
    { key: 'scheduled', code: 'J', label: 'Thường lệ', flights: null, arrivals: null, departures: null, reported_pax: null, share: null, suppressed: false },
  ];
  assert.equal(isTrafficV2ApiEnvelope(withNullableCategory), true);

  const invalidCategory = payload();
  invalidCategory.report.breakdowns.flight_category = [{}] as unknown as typeof withCategory.report.breakdowns.flight_category;
  assert.equal(isTrafficV2ApiEnvelope(invalidCategory), false);
});

test('traffic-report-v2 decodes summary comparison_dimensions and dimensions_truncated while staying backwards compatible', () => {
  const withoutSummaryFields = decodeTrafficV2ApiEnvelope(payload());
  assert.deepEqual(withoutSummaryFields.comparisonDimensions, {});
  assert.equal(withoutSummaryFields.dimensionsTruncated, false);

  const summaryPayload = {
    ...payload(),
    comparison_dimensions: {
      airline: [{
        dimension: 'airline' as const,
        key: 'vn',
        label: 'VN',
        flights: 5,
        arrivals: 3,
        departures: 2,
        reported_pax: 500,
        reported_legs: 5,
        due_legs: 5,
        missing_due_legs: 0,
        true_zero_reported_legs: 0,
        flight_share: 1,
        pax_share: 1,
        status: 'complete' as const,
      }],
    },
    dimensions_truncated: true,
  };
  const decoded = decodeTrafficV2ApiEnvelope(summaryPayload);
  assert.equal(decoded.dimensionsTruncated, true);
  assert.equal(decoded.comparisonDimensions.airline?.[0]?.key, 'vn');
  assert.equal(decoded.comparisonDimensions.route, undefined);
});
