import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeScheduleChanges, type ScheduleGroup } from './seasonalScheduleAnalysis.ts';
import { shiftIsoDate } from './seasonalPairing.ts';

const filters = { search: '', field: 'all', changeType: 'all', dateFrom: '', dateTo: '' };
const days = Array.from({ length: 28 }, (_,i) => shiftIsoDate('2026-12-07',i));
const state = { airline:'VN', flightNumber:'150', type:'A', route:'HAN', schedule:'23:30', aircraft:'321' };
function group(kind: ScheduleGroup['kind'], dates: string[]): ScheduleGroup {
  return { kind, dates, legs: [{ before: kind === 'added' ? null : state, after: kind === 'removed' ? null : state,
    offset:0, shift:null, opsShift:null, linkChanged:false }] };
}

test('weekly increase, decrease, swaps and exceptions require complete calendars', () => {
  const old = days.filter((_,i) => [0,2,4].includes(i%7));
  const sundays = days.filter((_,i) => i%7 === 6);
  const stable = group('unchanged',old);
  assert.match(analyzeScheduleChanges([stable,group('added',sundays)],filters)[0].pattern,/Tăng tần suất 3 → 4/);
  assert.match(analyzeScheduleChanges([stable,group('removed',sundays)],filters)[0].pattern,/Giảm tần suất 4 → 3/);
  const swap = analyzeScheduleChanges([group('removed',old),group('added',old.map(d => shiftIsoDate(d,1)))],filters);
  assert.equal(swap.length,1);
  assert.match(swap[0].pattern,/Đổi thứ khai thác/);
  assert.equal(swap[0].count,24);
  assert.equal(analyzeScheduleChanges([stable,group('added',sundays.slice(1))],filters)[0].pattern,'');
  const skipped = days.filter((_,i) => i !== 12);
  assert.match(analyzeScheduleChanges([group('added',skipped)],filters)[0].lines[0].periods[0],/Trừ 19\/12\/2026/);
});

test('extensions, shortening and filter dates preserve counts', () => {
  const stable = group('unchanged',days.slice(0,14));
  const extension = analyzeScheduleChanges([stable,group('added',days.slice(14))],{...filters,dateFrom:days[18]})[0];
  assert.match(extension.pattern,/Kéo dài/);
  assert.deepEqual(extension.lines[0].dates,days.slice(18));
  assert.match(analyzeScheduleChanges([stable,group('removed',days.slice(14))],filters)[0].pattern,/Rút ngắn/);
});

test('overnight, single and time variants remain distinct; never count the other side twice', () => {
  const pair = group('removed',days.slice(0,10));
  pair.legs.push({...pair.legs[0],offset:1,before:{...state,type:'D',flightNumber:'151',schedule:'01:00'}});
  const single = group('removed',[days[10]]);
  const other = group('removed',[days[11]]);
  other.legs[0].before = {...state,schedule:'14:00'};
  const cards = analyzeScheduleChanges([single,pair,other],filters);
  assert.deepEqual(cards.map(c => c.impact),[20,1,1]);
  assert.match(cards[0].description[1],/\+1 ngày/);
  assert.equal(analyzeScheduleChanges([single,pair,other],{...filters,search:'151'})[0].count,10);
});

test('combined changes repeated across midnight preserve the signed delta and operational shift', () => {
  const change = group('modified',days);
  Object.assign(change.legs[0],{after:{...state,schedule:'00:15',aircraft:'320'},shift:1,opsShift:0});
  const [card] = analyzeScheduleChanges([change],{...filters,field:'aircraft'});
  assert.equal(card.impact,28);
  assert.match(card.description[0],/\+45 phút.*321 → 320.*Ngày bay \+1/);
  Object.assign(change.legs[0],{before:{...state,schedule:'04:45'},after:{...state,schedule:'05:15'},shift:0,opsShift:1});
  assert.match(analyzeScheduleChanges([change],filters)[0].description[0],/\+30 phút.*Ngày khai thác \+1/);
});
