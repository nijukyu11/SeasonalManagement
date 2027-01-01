import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openDetailedRowScope, readDetailedRowScope } from './detailedRowScope.ts';
import { buildOvernightCompanionMap, filterDetailedLegs } from './detailedScheduleState.ts';
import type { FlightLeg } from './types';

function makeLeg(overrides: Partial<FlightLeg>): FlightLeg {
  return {
    id: 'leg-1',
    linkId: 'link-1',
    type: 'A',
    airline: 'LJ',
    flightNumber: 'LJ761',
    rawFlightNumber: '761',
    requestStatusCode: null,
    route: 'PUS',
    schedule: '23:55',
    aircraft: '738',
    category: 'C',
    flightType: 'PAX',
    codeShares: null,
    intDomInd: null,
    pax: null,
    gate: null,
    stand: null,
    counter: null,
    carousel: null,
    mct: null,
    fb: null,
    lb: null,
    bhs: null,
    ghs: null,
    date: '2027-01-06',
    dayOfWeek: 3,
    action: null,
    sourceRowIndex: 0,
    ...overrides,
  };
}

test('openDetailedRowScope keeps partner ids for pair actions without stretching date bounds', () => {
  const arrDay1 = makeLeg({
    id: 'arr-6',
    linkId: 'pair-6',
    type: 'A',
    flightNumber: 'LJ761',
    schedule: '23:55',
    date: '2027-01-06',
    linkType: 'overnight',
    pairAnchorDate: '2027-01-06',
    linkedRecordId: 'dep-7',
  });
  const depDay2 = makeLeg({
    id: 'dep-7',
    linkId: 'pair-6',
    type: 'D',
    flightNumber: 'LJ762',
    rawFlightNumber: '762',
    schedule: '00:55',
    date: '2027-01-07',
    linkType: 'overnight',
    pairAnchorDate: '2027-01-06',
    linkedRecordId: 'arr-6',
  });
  const arrDay2 = makeLeg({
    id: 'arr-7',
    linkId: 'pair-7',
    type: 'A',
    flightNumber: 'LJ761',
    schedule: '23:55',
    date: '2027-01-07',
    linkType: 'overnight',
    pairAnchorDate: '2027-01-07',
    linkedRecordId: 'dep-8',
  });
  const depDay3 = makeLeg({
    id: 'dep-8',
    linkId: 'pair-7',
    type: 'D',
    flightNumber: 'LJ762',
    rawFlightNumber: '762',
    schedule: '00:55',
    date: '2027-01-08',
    linkType: 'overnight',
    pairAnchorDate: '2027-01-07',
    linkedRecordId: 'arr-7',
  });

  const allLegs = [arrDay1, depDay2, arrDay2, depDay3];
  const opened = openDetailedRowScope('season-1', new Set(['arr-6', 'arr-7']), allLegs);
  assert.ok(opened);
  assert.equal(opened.dateFrom, '2027-01-06');
  assert.equal(opened.dateTo, '2027-01-07');

  const scope = readDetailedRowScope(opened.token);
  assert.ok(scope);
  assert.deepEqual(new Set(scope.recordIds), new Set(['arr-6', 'dep-7', 'arr-7', 'dep-8']));
});

test('filtering single flight direction yields one interactive leg per day with overnight companion', () => {
  const arr5 = makeLeg({
    id: 'arr-5',
    linkId: 'pair-5',
    type: 'A',
    flightNumber: 'LJ761',
    schedule: '23:55',
    date: '2027-01-05',
    linkType: 'overnight',
    pairAnchorDate: '2027-01-05',
    linkedRecordId: 'dep-6',
  });
  const dep6 = makeLeg({
    id: 'dep-6',
    linkId: 'pair-5',
    type: 'D',
    flightNumber: 'LJ762',
    rawFlightNumber: '762',
    schedule: '00:55',
    date: '2027-01-06',
    linkType: 'overnight',
    pairAnchorDate: '2027-01-05',
    linkedRecordId: 'arr-5',
  });
  const arr6 = makeLeg({
    id: 'arr-6',
    linkId: 'pair-6',
    type: 'A',
    flightNumber: 'LJ761',
    schedule: '23:55',
    date: '2027-01-06',
    linkType: 'overnight',
    pairAnchorDate: '2027-01-06',
    linkedRecordId: 'dep-7',
  });
  const dep7 = makeLeg({
    id: 'dep-7',
    linkId: 'pair-6',
    type: 'D',
    flightNumber: 'LJ762',
    rawFlightNumber: '762',
    schedule: '00:55',
    date: '2027-01-07',
    linkType: 'overnight',
    pairAnchorDate: '2027-01-06',
    linkedRecordId: 'arr-6',
  });

  const allLegs = [arr5, dep6, arr6, dep7];

  const onlyArr = filterDetailedLegs(allLegs, 'LJ761', null);
  assert.deepEqual(onlyArr.map((l) => l.id), ['arr-5', 'arr-6']);
  const arrCompanions = buildOvernightCompanionMap(onlyArr, allLegs);
  assert.equal(arrCompanions.get('2027-01-06_arr-6')?.flightNumber, 'LJ762');
  assert.equal(arrCompanions.get('2027-01-06_arr-6')?.schedule, '00:55+1');

  const onlyDep = filterDetailedLegs(allLegs, null, 'LJ762');
  assert.deepEqual(onlyDep.map((l) => l.id), ['dep-6', 'dep-7']);
  const depCompanions = buildOvernightCompanionMap(onlyDep, allLegs);
  assert.equal(depCompanions.get('2027-01-06_dep-6')?.flightNumber, 'LJ761');
  assert.equal(depCompanions.get('2027-01-06_dep-6')?.schedule, '23:55-1');
});

test('detailed page filters visible legs, omits redundant companion date, and supports counterpart switch', () => {
  const source = readFileSync(
    path.resolve(process.cwd(), 'src/app/(desktop)/detailed/page.tsx'),
    'utf8',
  );
  assert.match(source, /filterDetailedLegs\(finalAllLegs,\s*targetArrFlight,\s*targetDepFlight\)/);
  assert.doesNotMatch(source, /Ngoài phạm vi hiển thị/);
  assert.match(source, /handleSwitchToLinkedFlight/);
  assert.match(source, /Mở chi tiết \{linkedLeg\.flightNumber\}/);
});
