import { computeDaysOfWeek, dayIndex, splitIntoCompleteRuns } from './seasonalRecurrence.ts';
import { shiftIsoDate } from './seasonalPairing.ts';
import { formatDateDisplay as date, formatFlightNumber, getBusinessChanges } from './seasonalDiffFormatters.ts';

type State = Record<string, unknown>;
type Leg = {
  before: State | null; after: State | null; offset: number;
  shift: number | null; opsShift: number | null; linkChanged: boolean;
};
export type ScheduleGroup = {
  kind: 'added' | 'removed' | 'modified' | 'unchanged';
  legs: Leg[]; dates: string[];
};
type Filters = { changeType: string; field: string; search: string; dateFrom: string; dateTo: string };
const labels = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
function weekdays(days: string[]) {
  const mask = computeDaysOfWeek(days);
  return labels.filter((_, i) => mask[i]);
}
const span = (days: string[]) => `${date(days[0])} – ${date(days[days.length - 1])}`;
const distance = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;
const signed = (n: number) => n > 0 ? `+${n}` : String(n);

function periods(dates: string[]) {
  const days = [...new Set(dates)].sort();
  if (!days.length) return [];
  const format = (run: string[]) => {
    if (run.length === 1) return date(run[0]);
    const pattern = weekdays(run);
    return `${span(run)} · ${pattern.length === 7 || distance(run[0], run[run.length - 1]) === run.length - 1 ? 'Hằng ngày' : pattern.join(', ')}`;
  };
  // Only abbreviate exceptions if expanding the weekday mask recovers exactly the set.
  if (days.length >= 10) {
    const mask = computeDaysOfWeek(days);
    const present = new Set(days);
    const gaps: string[] = [];
    for (let d = days[0]; d < days[days.length - 1] && gaps.length <= 2; d = shiftIsoDate(d, 1)) {
      if (mask[dayIndex(d)] && !present.has(d)) gaps.push(d);
    }
    if (gaps.length <= 2) return [format(days) + (gaps.length ? ` · Trừ ${gaps.map(date).join(', ')}` : '')];
  }
  return splitIntoCompleteRuns(days).map(format);
}

type Calendar = { before: string[]; after: string[]; added: string[]; removed: string[] };
function explain(c: Calendar) {
  const a = c.before.sort(), b = c.after.sort();
  if (!a.length || !b.length) return '';
  const old = new Set(a), next = new Set(b);
  if (old.size !== a.length || next.size !== b.length) return '';
  // Don't label a schedule/time replacement or an incomplete diff as a frequency change.
  if (a.filter(d => !next.has(d)).length !== c.removed.length || b.filter(d => !old.has(d)).length !== c.added.length
    || c.added.some(d => old.has(d)) || c.removed.some(d => next.has(d))) return '';
  const lastA = a[a.length - 1], lastB = b[b.length - 1];
  const from = weekdays(a), to = weekdays(b);
  if (from.join() === to.join()) {
    if (splitIntoCompleteRuns(a).length !== 1 || splitIntoCompleteRuns(b).length !== 1) return '';
    if (a[0] === b[0] && lastA !== lastB) return `${lastA < lastB ? 'Kéo dài' : 'Rút ngắn'} khai thác · Kết thúc ${date(lastA)} → ${date(lastB)}`;
    if (a[0] !== b[0] && lastA === lastB) return `${a[0] > b[0] ? 'Khai thác sớm hơn' : 'Lùi ngày bắt đầu'} · ${date(a[0])} → ${date(b[0])}`;
    return '';
  }
  // A common validity interval must reproduce both calendars, including its edges.
  const start = a[0] < b[0] ? a[0] : b[0], end = lastA > lastB ? lastA : lastB;
  if (distance(start, end) < 13) return '';
  for (let d = start; d <= end; d = shiftIsoDate(d, 1)) {
    const weekday = labels[dayIndex(d)];
    if (from.includes(weekday) !== old.has(d) || to.includes(weekday) !== next.has(d)) return '';
  }
  const action = from.length === to.length ? 'Đổi thứ khai thác' : `${from.length < to.length ? 'Tăng' : 'Giảm'} tần suất ${from.length} → ${to.length} lần/tuần`;
  return `${action} · ${from.join(', ')} → ${to.join(', ')} · ${span([start, end])}`;
}

function identity(legs: Leg[], side: 'before' | 'after') {
  return JSON.stringify(legs.map(l => {
    const s = l[side]!;
    return [s.type, s.airline, s.flightNumber, s.route, s.schedule, s.aircraft, s.category, s.linkType, l.offset];
  }));
}

function describe(l: Leg) {
  const s = (l.after ?? l.before)!;
  const number = formatFlightNumber(s.airline, s.flightNumber);
  const changes = getBusinessChanges(l.before, l.after);
  const fields = changes.map(c => c.key === 'schedule' ? 'time' : ['aircraft', 'route'].includes(c.key) ? c.key : 'other');
  const time = s.type === 'A' ? 'STA' : 'STD';
  const details: string[] = [];
  if (l.before && l.after) {
    for (const c of changes) {
      let delta = '';
      if (c.key === 'schedule') {
        const minutes = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
        const diff = minutes(c.afterFormatted) - minutes(c.beforeFormatted) + (l.shift ?? 0) * 1440;
        if (diff && Number.isFinite(diff)) delta = ` (${signed(diff)} phút)`;
      }
      details.push(`${c.key === 'schedule' ? time : c.label} ${c.beforeFormatted} → ${c.afterFormatted}${delta}`);
    }
    if (l.shift || l.opsShift) {
      fields.push('time');
      if (l.shift) details.push(`Ngày bay ${signed(l.shift)}`);
      if (l.opsShift) details.push(`Ngày khai thác ${signed(l.opsShift)} (mốc 05:00)`);
    }
    if (l.linkChanged) details.push('Đổi liên kết cặp');
    if (l.linkChanged || !details.length) fields.push('other');
    if (!details.length) details.push('Thay đổi thông tin khác · Xem Từng ngày chi tiết');
  } else {
    details.push(`${time} ${s.schedule ?? '—'}`);
    if (s.aircraft) details.push(String(s.aircraft));
  }
  const route = s.route ? ` · ${s.route}` : '';
  return { number, fields, text: `${number}${route} · ${details.join(' · ')}${l.offset ? ' (+1 ngày)' : ''}` };
}

export function analyzeScheduleChanges(groups: ScheduleGroup[], filters: Filters) {
  const calendars = new Map<string, Calendar>();
  const buckets = new Map<string, { legs: Leg[]; calendar?: Calendar; added: string[]; removed: string[]; modified: string[] }>();
  for (const g of groups) {
    let key = '';
    for (const side of ['before', 'after'] as const) {
      if (!g.legs[0][side]) continue;
      key = identity(g.legs, side);
      const c: Calendar = calendars.get(key) ?? { before: [], after: [], added: [], removed: [] };
      calendars.set(key, c);
      for (const d of g.dates) c[side].push(side === 'before' && g.legs[0].shift ? shiftIsoDate(d, -g.legs[0].shift) : d);
      if (g.kind === 'added' || g.kind === 'removed') c[g.kind].push(...g.dates);
    }
    if (g.kind === 'unchanged') continue;
    const calendar = g.kind === 'modified' ? undefined : calendars.get(key);
    if (!calendar) key = JSON.stringify([identity(g.legs, 'before'), identity(g.legs, 'after'), g.legs.map(l => [l.shift, l.opsShift, l.linkChanged,
      getBusinessChanges(l.before, l.after).map(c => [c.key, c.beforeRaw, c.afterRaw])])]);
    const bucket = buckets.get(key) ?? { legs: g.legs, calendar, added: [] as string[], removed: [] as string[], modified: [] as string[] };
    bucket[g.kind].push(...g.dates);
    buckets.set(key, bucket);
  }
  const cards = [];
  const search = filters.search.trim().toUpperCase();
  for (const [id, b] of buckets) {
    const legs = b.legs.map(describe);
    if (filters.field !== 'all' && !legs.some(l => l.fields.includes(filters.field))) continue;
    if (search && !b.legs.some(l => [l.before, l.after].some(s => s && [formatFlightNumber(s.airline, s.flightNumber), s.route, s.airline]
      .some(value => String(value ?? '').toUpperCase().includes(search))))) continue;
    const lines = [];
    let count = 0;
    for (const kind of ['added', 'removed', 'modified'] as const) {
      if (filters.changeType !== 'all' && filters.changeType !== kind) continue;
      const dates = b[kind].filter(d => (!filters.dateFrom || d >= filters.dateFrom) && (!filters.dateTo || d <= filters.dateTo)).sort();
      if (!dates.length) continue;
      count += dates.length;
      lines.push({ kind, dates, periods: periods(dates) });
    }
    if (!count) continue;
    const pair = legs.length === 2;
    cards.push({ id, pair, lines, count, impact: count * legs.length, description: legs.map(l => l.text),
      title: legs.map(l => l.number).join(' / '), pattern: b.calendar ? explain(b.calendar) : '' });
  }
  return cards.sort((a, b) => b.impact - a.impact || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}
