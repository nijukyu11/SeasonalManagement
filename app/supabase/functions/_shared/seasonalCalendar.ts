export const labels = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
export const distance = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;
export const signed = (n: number) => n > 0 ? `+${n}` : String(n);

export function minuteShift(before: string, after: string, days: number) {
  const minutes = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
  return minutes(after) - minutes(before) + days * 1440;
}

export const dayNumber = (day: string) => Date.parse(day) / 86400000;
const iso = (n: number) => new Date(n * 86400000).toISOString().slice(0, 10);
const weekday = (n: number) => (n + 3) % 7;
export const total = (mask: number[]) => mask.reduce((sum, n) => sum + n, 0);
export const showDate = (day: string) => day.split('-').reverse().join('/');
export const range = (start: string, end: string) => start === end ? showDate(start) : `${showDate(start)} – ${showDate(end)}`;

export function weekText(mask: number[], pair = false) {
  if (mask.every(n => n === 1)) return 'Hằng ngày';
  const groups = new Map<number, string[]>();
  mask.forEach((n, i) => {
    if (!n) return;
    if (!groups.has(n)) groups.set(n, []);
    groups.get(n)!.push(labels[i]);
  });
  return [...groups].map(([n, days]) => days.join(', ') + (n > 1 || groups.size > 1 ? ` (${n} ${pair ? 'cặp' : 'lượt'}${n > 1 ? '/ngày' : ''})` : '')).join(' · ');
}

function counts(days: number[]) {
  const result = new Map<number, number>();
  for (const d of days) result.set(d, (result.get(d) ?? 0) + 1);
  return result;
}

// A partial first/last week is evidence only for days inside the actual span.
// Every weekday used must repeat with the same multiplicity seven days apart.
function exact(calendar: Map<number, number>, start: number, end: number) {
  const mask = Array<number>(7).fill(0);
  for (let d = start; d <= end; d++) {
    const i = weekday(d), n = calendar.get(d) ?? 0;
    if (d < start + 7) mask[i] = n;
    else if (mask[i] !== n) return null;
    if (n && d < start + 7 && d + 7 > end) return null;
  }
  return mask;
}

export type WeeklyPhase = { start: string; end: string; before: number[]; after: number[]; delta: number };

export function weeklyPhases(before: string[], after: string[]) {
  const a = counts(before.map(dayNumber)), b = counts(after.map(dayNumber));
  const days = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y);
  const phases: WeeklyPhase[] = [];
  if (!days.length) return phases;
  const first = days[0], last = days[days.length - 1];
  // Only cut at Mondays, not at the four individual flight boundaries.
  for (let monday = first - weekday(first); monday <= last; monday += 7) {
    let start = Math.max(first, monday);
    let end = Math.min(last, monday + 13);
    const from = exact(a, start, end), to = exact(b, start, end);
    if (!from || !to || !total(from) || !total(to) || from.every((n, i) => n === to[i])) continue;
    if (monday - first > 0 && monday - first < 7) {
      let d = first;
      while (d < monday && (a.get(d) ?? 0) === from[weekday(d)] && (b.get(d) ?? 0) === to[weekday(d)]) d++;
      if (d === monday) start = first;
    }
    while (!a.has(start) && !b.has(start)) start++;
    while (end < last) {
      const stop = Math.min(end + 7, last);
      let d = end + 1;
      while (d <= stop && (a.get(d) ?? 0) === from[weekday(d)] && (b.get(d) ?? 0) === to[weekday(d)]) d++;
      if (d <= stop) break;
      end = stop;
    }
    let delta = 0;
    for (let d = start; d <= end; d++) delta += (b.get(d) ?? 0) - (a.get(d) ?? 0);
    while (!a.has(end) && !b.has(end)) end--;
    phases.push({ start: iso(start), end: iso(end), before: from, after: to, delta });
    monday = end - weekday(end);
  }
  return phases;
}

export function regularWeek(days: string[]) {
  if (!days.length) return null;
  const values = days.map(dayNumber);
  return exact(counts(values), Math.min(...values), Math.max(...values));
}

// Require two equal intervals, then verify every occurrence, including month boundaries.
export function intervalDays(days: string[]) {
  if (days.length < 3) return null;
  const step = distance(days[0], days[1]);
  if (step < 3 || step > 5) return null;
  for (let i = 2; i < days.length; i++) {
    if (distance(days[i - 1], days[i]) !== step) return null;
  }
  return step;
}

export function monthDays(days: string[]) {
  const months = new Map<string, string[]>();
  for (const day of days) {
    const month = day.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month)!.push(day.slice(8));
  }
  return [...months].map(([month, dates]) => `Tháng ${month.slice(5)}/${month.slice(0,4)}: ${dates.join(', ')}`);
}

// Do not infer a recurrence from scattered exceptions. Lists retain duplicates.
export function describeDates(dates: string[], pair = false) {
  const sorted = [...dates].sort();
  const mask = regularWeek(sorted);
  if (mask) return `${range(sorted[0], sorted[sorted.length - 1])} · ${weekText(mask, pair)}`;
  const spans: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (i + 1 < sorted.length && distance(sorted[i], sorted[i + 1]) === 1) i++;
    spans.push(range(start, sorted[i]));
  }
  return spans.join(', ');
}
