import { describeDates, distance, intervalDays, minuteShift, monthDays, range, regularWeek, showDate, signed, total, weeklyPhases, weekText, type WeeklyPhase } from './seasonalCalendar.ts';

export type Leg = {
  current_plan: boolean; id: string; mate: string | null; k: string; day: string;
  airline: string; number: string; side: 'A' | 'D'; route: string | null;
  schedule: string | null; aircraft: string | null; category: string | null; operationalDate: string | null;
};
export type Change = {
  kind: 'added' | 'removed' | 'modified'; beforeId: string | null; afterId: string | null;
  attributes: Record<string, [unknown, unknown]> | null;
};
export type Comparison = {
  calendar: Leg[]; changes: Change[];
  months: { month: string; before: number | null; after: number }[];
};
export type ScheduleItem = {
  title: string; pair: boolean; delta: number; monthly: Map<string, number>;
  phases: WeeklyPhase[]; lines: string[]; changes: Change[];
  events: Transition[]; categories: Set<string>; exceptions: string[];
};

type Transition = { old?: Leg; next?: Leg; change: Change };
type Group = { before: Leg[][]; after: Leg[][]; events: Transition[]; relink: boolean };
const number = (l: Leg) => l.airline + l.k.split(':')[1];
const direction = (l: Leg) => l.side === 'A' ? 'đến' : 'đi';
const clock = (l: Leg) => l.schedule?.replace(/^(\d\d:\d\d):00$/, '$1') ?? 'chưa có giờ';
const deltaText = (n: number) => n ? `${signed(n)} lượt` : 'Sản lượng không đổi';
const bySide = (a: Leg, b: Leg) => a.side.localeCompare(b.side) || a.k.localeCompare(b.k);
const offset = (l: Leg, anchor: string) => distance(anchor, l.day);
const time = (l: Leg, anchor: string) => clock(l) + (offset(l, anchor) === 1 ? ' (+1 ngày)' : '');
const fields: Record<string, string> = {
  bhs: 'BHS', checkInAllocationMode: 'Phân bổ quầy', checkInStart: 'Mở quầy', checkInEnd: 'Đóng quầy', counters: 'Quầy',
  checkinWindows: 'Khung giờ quầy', gate: 'Cửa', stand: 'Bãi đỗ', carousel: 'Băng chuyền', pax: 'Khách',
  codeShares: 'Liên danh', ghs: 'Phục vụ mặt đất', requestStatusCode: 'Trạng thái', intDomInd: 'Quốc nội/quốc tế',
  mct: 'Nối chuyến tối thiểu', fb: 'Hành lý đầu', lb: 'Hành lý cuối',
};
function value(v: unknown): string {
  if (v == null || v === '') return 'chưa phân bổ';
  if (Array.isArray(v)) return v.map(value).join(', ') || 'chưa phân bổ';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('counter_value' in o) return value(o.counter_value);
    if ('start' in o || 'window_start' in o) return [o.key ?? o.counter_key, o.start ?? o.window_start, o.end ?? o.window_end].filter(Boolean).join(' – ');
    return Object.entries(o).map(([k, x]) => `${k}: ${value(x)}`).join(', ') || 'chưa phân bổ';
  }
  if (v === 'grouped') return 'theo nhóm';
  return String(v).replace(/^(\d{4})-(\d\d)-(\d\d)T/, '$3/$2/$1 ');
}

function title(legs: Leg[]) {
  const [a, d] = legs;
  if (legs.length === 2 && a.side === 'A' && d.side === 'D') {
    const second = a.airline === d.airline ? d.k.split(':')[1] : number(d);
    return `${number(a)}/${second} · ${a.route ?? '?'}–DAD–${d.route ?? '?'}`;
  }
  return legs.map(l => `${number(l)} · ${l.side === 'A' ? `${l.route ?? '?'}–DAD (Đến)` : `DAD–${l.route ?? '?'} (Đi)`}`).join(' / ');
}

// Connect occurrences, never flight numbers: reciprocal edges within one version,
// explicit modified rows across versions. A changed partner produces one component.
function groupCalendars(input: Comparison) {
  const old = new Map<string, Leg>(), next = new Map<string, Leg>();
  const adjacent = new Map<Leg, Leg[]>();
  const event = new Map<Leg, Transition>();
  for (const l of input.calendar) {
    const index = l.current_plan ? next : old;
    if (index.has(l.id)) throw new Error('Duplicate calendar occurrence');
    index.set(l.id, l);
    adjacent.set(l, []);
  }
  const mate = new Map<Leg, Leg>();
  for (const l of input.calendar) {
    const m = l.mate && (l.current_plan ? next : old).get(l.mate);
    if (!m || m.mate !== l.id || m.side === l.side) continue;
    const gap = l.side === 'A' ? distance(l.day, m.day) : distance(m.day, l.day);
    if (gap !== 0 && gap !== 1) continue;
    adjacent.get(l)!.push(m);
    mate.set(l, m);
  }
  const affected = new Set<string>();
  for (const change of input.changes) {
    const a = change.beforeId == null ? undefined : old.get(change.beforeId);
    const b = change.afterId == null ? undefined : next.get(change.afterId);
    if (!!a !== (change.kind !== 'added') || !!b !== (change.kind !== 'removed')) throw new Error('Incomplete calendar change');
    const transition = { old: a, next: b, change };
    for (const l of [a, b]) if (l) {
      if (event.has(l)) throw new Error('Duplicate calendar change');
      affected.add(l.k);
      event.set(l, transition);
    }
    if (a && b) {
      adjacent.get(a)!.push(b);
      adjacent.get(b)!.push(a);
    }
  }
  // Simultaneous routes are separate services, not extra weekly frequencies.
  const routes = new Map<string, Set<string | null>>();
  for (const l of input.calendar) {
    if (!routes.has(l.k)) routes.set(l.k, new Set());
    routes.get(l.k)!.add(l.route);
  }
  const signature = (legs: Leg[]) => legs.sort(bySide).map(l =>
    routes.get(l.k)!.size > 1 ? `${l.k}:${l.route}` : l.k).join('/');
  const groups = new Map<string, Group>();
  const visited = new Set<Leg>();
  for (const root of input.calendar) {
    if (visited.has(root)) continue;
    const stack = [root], before: Leg[] = [], after: Leg[] = [], events = new Set<Transition>();
    while (stack.length) {
      const l = stack.pop()!;
      if (visited.has(l)) continue;
      visited.add(l);
      (l.current_plan ? after : before).push(l);
      if (event.has(l)) events.add(event.get(l)!);
      stack.push(...adjacent.get(l)!);
    }
    const a = signature(before), b = signature(after);
    const relink = !!a && !!b && (before.length !== after.length || before.some((l,i) => l.k !== after[i].k) || before.some(l => {
      const other = event.get(l)?.next;
      return other && mate.get(other)?.k !== mate.get(l)?.k;
    }));
    const key = a && b && (a !== b || relink) ? `${a}→${b}` : a || b;
    let g = groups.get(key);
    if (!g) {
      g = { before: [], after: [], events: [], relink };
      groups.set(key, g);
    }
    if (a) g.before.push(before);
    if (b) g.after.push(after);
    g.events.push(...events);
  }
  const existing = new Set([...old.values()].map(l => l.k));
  const remaining = new Set([...next.values()].map(l => l.k));
  return { groups, mate, affected, existing, remaining };
}

function movement(l: Leg, anchor: string) {
  return `${number(l)} ${direction(l)} ${time(l, anchor)}${l.aircraft ? ` · Tàu ${l.aircraft}` : ''}`;
}

function differences(a: Leg, b: Leg, oldAnchor: string, newAnchor: string, attributes: Change['attributes']) {
  const details: string[] = [];
  const shift = offset(b, newAnchor) - offset(a, oldAnchor);
  if (clock(a) !== clock(b) || shift) {
    const minutes = minuteShift(clock(a), clock(b), shift);
    details.push(`Giờ ${direction(b)} ${time(a, oldAnchor)} → ${time(b, newAnchor)}${Number.isFinite(minutes) && minutes ? ` (${signed(minutes)} phút)` : ''}`);
  }
  for (const [key, label] of [['route','Chặng'],['aircraft','Tàu bay'],['category','Nhóm']] as const) {
    if (a[key] !== b[key]) details.push(`${label} ${a[key] ?? '—'} → ${b[key] ?? '—'}`);
  }
  for (const [key, [from, to]] of Object.entries(attributes ?? {})) {
    details.push(`${fields[key] ?? key}: ${value(from)} → ${value(to)}`);
  }
  return details;
}

// The same bounded window can be removed, restored, or filled with a new pattern.
function serviceWindow(full: string[], sparse: string[], days: string[], adding: boolean) {
  const mask = regularWeek(days);
  if (!mask || mask.some(n => n > 1)) return null;
  const start = days[0], end = days[days.length - 1];
  const next = sparse.find(day => day > end);
  if (!next || sparse[0] >= start || sparse.some(day => day >= start && day <= end)) return null;
  const surrounding = full.filter(day => distance(day,start) <= 7 && distance(end,day) <= 7);
  const base = regularWeek(surrounding);
  const matches = distance(surrounding[0],start) === 7 && distance(end,surrounding[surrounding.length - 1]) === 7 &&
    base && base.every((n,i) => n === mask[i]);
  if (!matches && !adding) return null;
  const action = !adding ? 'Tạm ngừng khai thác' : matches ? 'Khôi phục khai thác' : 'Bổ sung khai thác theo giai đoạn';
  return { mask, next, action, adding };
}

function analyzeGroup(g: Group, mate: Map<Leg, Leg>, existing: Set<string>, remaining: Set<string>): ScheduleItem {
  const dates = (sets: Leg[][]) => sets.map(s => s[0].day).sort();
  const before = dates(g.before), after = dates(g.after);
  const first = g.after[0] ?? g.before[0];
  const pair = !g.relink && first.length === 2;
  const anchor = (l: Leg) => (l.side === 'D' ? mate.get(l)?.day : null) ?? l.day;
  const monthly = new Map<string, number>();
  let delta = 0;
  for (const e of g.events) for (const l of [e.old,e.next]) if (l) {
    const month = l.day.slice(0, 7), n = l.current_plan ? 1 : -1;
    monthly.set(month, (monthly.get(month) ?? 0) + n);
    delta += n;
  }
  const lines: string[] = [];
  const details = new Map<string, string[]>();
  function add(day: string, text: string) {
    if (!details.has(text)) details.set(text, []);
    details.get(text)!.push(day);
  }
  const unit = pair ? 'cặp' : 'chuyến';
  const edits = g.events.filter(e => !e.old || !e.next).map(e => anchor((e.old ?? e.next)!));
  const exceptions = [...new Set(edits)];
  const from = regularWeek(before), to = regularWeek(after);
  const same = from && to && from.every((n,i) => n === to[i]);
  const last = (days: string[]) => days[days.length - 1];
  const only = !before.length || !after.length;
  const service = before.length ? before : after;
  const interval = only && !(from || to) ? intervalDays(service) : null;
  const adding = delta > 0;
  const uniform = g.events.every(e => e.change.kind === (adding ? 'added' : 'removed'));
  const gap = !only && !g.relink && uniform && exceptions.length >= 3 && edits.length === exceptions.length * first.length
    ? serviceWindow(adding ? after : before, adding ? before : after, exceptions.sort(), adding) : null;
  const impact = pair && delta && delta % 2 === 0 ? `${signed(delta/2)} cặp (${deltaText(delta)})` : deltaText(delta);
  const baseline = from ? before : after;
  const isolated = !only && (from || to) && exceptions.length > 0 && exceptions.length <= 2 &&
    new Set(exceptions.map(d => new Date(d).getUTCDay())).size === exceptions.length &&
    distance(baseline[0], last(baseline)) >= 21 && exceptions.every(d =>
      distance(baseline[0],d) >= 7 && distance(d,last(baseline)) >= 7);
  const phases = g.relink || isolated || gap ? [] : weeklyPhases(before, after);
  const categories = new Set<string>();
  let sharedDates = '';
  if (g.relink) categories.add('đổi liên kết hoặc số hiệu');
  if (isolated) {
    const action = !adding && uniform ? 'Không khai thác các ngày cụ thể' : 'Ngoại lệ theo ngày';
    categories.add(action.toLowerCase());
    lines.push(`${action} · Lịch tuần giữ nguyên`);
  }
  if (g.relink) {
    const edges = (legs: Leg[]) => legs.filter(l => l.side === 'A' && mate.has(l)).map(l => title([l,mate.get(l)!])).join(', ');
    for (let i=0; i<g.before.length; i++) {
      const a = edges(g.before[i]), b = edges(g.after[i]);
      add(g.after[i][0].day, `${a || b ? 'Đổi liên kết cặp' : 'Đổi số hiệu'}: ${a || title(g.before[i])} → ${b || title(g.after[i])}`);
    }
  } else if (gap) {
    categories.add(gap.action.toLowerCase());
    sharedDates = describeDates(exceptions,pair);
    lines.push(gap.action, sharedDates);
    if (gap.adding) lines.push(`${total(gap.mask)} ${unit}/tuần`);
    lines.push(...monthDays(exceptions));
  } else if (only) {
    const mask = from ?? to;
    const certain = first.every(l => !(before.length ? remaining : existing).has(l.k) && (!l.mate || mate.has(l)));
    const action = certain ? (before.length ? 'Ngừng khai thác' : 'Bổ sung khai thác') : (before.length ? 'Bỏ lượt' : 'Bổ sung lượt');
    categories.add(action.toLowerCase());
    lines.push(action);
    if (interval) {
      sharedDates = describeDates(service,pair);
      lines.push(`${range(service[0], last(service))} · ${interval} ngày/${unit}`);
    } else if (mask) {
      sharedDates = `${range(service[0], last(service))} · ${weekText(mask,pair)}`;
      lines.push(`${sharedDates} · ${total(mask)} ${unit}/tuần`);
    }
  } else if (same && before[0] <= last(after) && after[0] <= last(before)) {
    if (before[0] !== after[0]) {
      const action = before[0] > after[0] ? 'Khai thác sớm hơn' : 'Lùi ngày bắt đầu khai thác';
      categories.add(action.toLowerCase());
      lines.push(`${action}: ${showDate(before[0])} → ${showDate(after[0])}`);
    }
    if (last(before) !== last(after)) {
      const action = last(before) < last(after) ? 'Kéo dài thời gian khai thác' : 'Kết thúc khai thác sớm';
      categories.add(action.toLowerCase());
      lines.push(`${action}: ${showDate(last(before))} → ${showDate(last(after))}`);
    }
  }
  for (const p of phases) {
    const x = total(p.before), y = total(p.after);
    categories.add(x === y ? 'đổi ngày khai thác' : x < y ? 'tăng tần suất' : 'giảm tần suất');
    const action = x === y ? `Đổi ngày khai thác · Giữ ${x} ${unit}/tuần` : `${x < y ? 'Tăng' : 'Giảm'} tần suất ${x} → ${y} ${unit}/tuần`;
    const localDelta = phases.length > 1 || p.delta * first.length !== delta ? ` · ${deltaText(p.delta * first.length)}` : '';
    lines.push(`${range(p.start,p.end)} · ${action} · ${weekText(p.before,pair)} → ${weekText(p.after,pair)}${localDelta}`);
  }
  // Compare common attributes of displaced calendars only when each side is unambiguous.
  const combined = new Set<Leg>();
  for (const p of phases) {
    const within = (sets: Leg[][]) => sets.filter(s => s[0].day >= p.start && s[0].day <= p.end);
    const left = within(g.before), right = within(g.after);
    for (let i=0;i<first.length;i++) {
      const homogeneous = (sets: Leg[][]) => sets.every(s => {
        const l = s[i], other = sets[0][i];
        return l.route === other.route && l.aircraft === other.aircraft && l.schedule === other.schedule && l.category === other.category && offset(l,s[0].day) === offset(other,sets[0][0].day);
      });
      if (!homogeneous(left) || !homogeneous(right)) continue;
      const a = left[0][i], b = right[0][i];
      const changes = differences(a,b,anchor(a),anchor(b),null);
      if (changes.length) lines.push(`${range(p.start,p.end)} · ${number(b)} · ${changes.join(' · ')}`);
      for (const set of [...left,...right]) combined.add(set[i]);
    }
  }
  const sharedAircraft = new Set<Leg>();
  if (pair) for (const {old:a,next:b} of g.events) {
    if (!a || !b || a.side !== 'A' || a.aircraft === b.aircraft) continue;
    const dep = mate.get(a)!, nextDep = mate.get(b)!;
    if (dep.aircraft === a.aircraft && nextDep.aircraft === b.aircraft && !combined.has(a) && !combined.has(dep)) {
      add(b.day, `Cả cặp · Tàu bay ${a.aircraft ?? '—'} → ${b.aircraft ?? '—'}`);
      sharedAircraft.add(a);
      sharedAircraft.add(dep);
    }
  }
  const standalone = new Set<Leg>();
  if (pair) for (const {old:a,next:b} of g.events) {
    if (!a || !b) standalone.add((a ?? b)!);
  }
  for (const {old:a,next:b,change} of g.events) {
    if (a && b) {
      const x = anchor(a), y = anchor(b);
      const overnight = !pair && !!a.operationalDate && a.operationalDate === b.operationalDate && distance(a.day,b.day) === 1;
      if (a.schedule !== b.schedule || offset(a,x) !== offset(b,y)) categories.add('đổi giờ');
      if (a.aircraft !== b.aircraft) categories.add('đổi tàu bay');
      if (a.route !== b.route) categories.add('đổi chặng');
      if (x !== y && !combined.has(a) && !g.relink) categories.add('chuyển ngày bay');
      const previous = sharedAircraft.has(a) ? { ...a, aircraft:b.aircraft } : a;
      const attrs = combined.has(a) && combined.has(b) ? differences(b,b,y,y,change.attributes) : differences(previous,b,x,overnight ? x : y,change.attributes);
      if (x !== y && !combined.has(a) && !g.relink) attrs.unshift(`Chuyển ngày bay ${showDate(x)} → ${showDate(y)}`);
      if (a.operationalDate && b.operationalDate && a.operationalDate !== b.operationalDate && x === y) attrs.push(`Ngày vận hành ${showDate(a.operationalDate)} → ${showDate(b.operationalDate)}`);
      if (attrs.length) add(y,`${number(b)} · ${attrs.join(' · ')}`);
      else if (!g.relink && !combined.has(a) && !sharedAircraft.has(a)) add(y,`${number(b)} · Điều chỉnh thông tin lịch`);
    } else {
      const l = (a ?? b)!, d = anchor(l);
      if (combined.has(l)) continue;
      const inPhase = phases.some(p => p.start <= d && p.end >= d);
      const label = only || gap ? '' : inPhase ? (a ? 'Lịch cũ: ' : 'Lịch mới: ') : (a ? 'Không khai thác: ' : 'Bổ sung lượt: ');
      const other = mate.get(l);
      if (other && standalone.has(other) && !combined.has(other) && l.aircraft && l.aircraft === other.aircraft) {
        if (l.side === 'A') add(d,`${label}${number(l)} đến ${time(l,d)} · ${number(other)} đi ${time(other,d)} · Tàu bay: ${l.aircraft}`);
        continue;
      }
      const detail = interval && !pair ? `Giờ ${direction(l)} ${clock(l)}${l.aircraft ? ` · Tàu ${l.aircraft}` : ''}` : movement(l,d);
      add(d,label + detail);
    }
  }
  if (only || gap) {
    const byDates = new Map<string, string[]>();
    for (const [text, days] of details) {
      const dates = describeDates(days,pair);
      if (!byDates.has(dates)) byDates.set(dates, []);
      byDates.get(dates)!.push(text);
    }
    for (const [dates, movements] of byDates) {
      if (dates !== sharedDates) lines.push(dates);
      lines.push(...movements);
    }
    if (interval && byDates.size === 1 && byDates.has(sharedDates)) lines.push(...monthDays(service));
    if (gap && !gap.adding) lines.push(`Khai thác trở lại từ ${showDate(gap.next)} · ${weekText(gap.mask)} · ${total(gap.mask)} ${unit}/tuần`);
  } else {
    for (const [text, days] of details) lines.push(`${describeDates(days,pair)} · ${text}`);
  }
  if (pair && [...g.before,...g.after].some(s => s[1].day !== s[0].day)) {
    lines.splice(1, 0, [...g.before,...g.after].every(s => s[1].day !== s[0].day)
      ? 'Theo ngày đến tại DAD; chiều đi +1 ngày.' : 'Theo ngày đến tại DAD; giờ đi hôm sau ghi (+1 ngày).');
  }
  if (only || gap || isolated) lines[0] += ` · ${impact}`;
  else lines.unshift(impact);
  if (!categories.size) categories.add(edits.length ? 'điều chỉnh lượt' : 'điều chỉnh thông tin');
  return { title: g.relink ? 'Điều chỉnh liên kết / số hiệu' : title(first), pair, delta, monthly, phases, lines,
    events:g.events, categories, exceptions:isolated ? exceptions : [], changes:g.events.map(e=>e.change) };
}

export function analyzePublish(input: Comparison) {
  const { groups, mate, affected, existing, remaining } = groupCalendars(input);
  const items = [...groups.values()].filter(g => g.events.length).map(g => analyzeGroup(g,mate,existing,remaining));
  const balance = new Map(input.months.map(m => [m.month,m.after - (m.before ?? 0)]));
  for (const item of items) for (const [month,delta] of item.monthly) balance.set(month,(balance.get(month) ?? 0)-delta);
  const seen = new Set<Change>();
  const counts = new Map<string, number>();
  const pairs = new Set<string>(), singles = new Set<string>();
  let links = 0;
  for (const item of items) {
    if (item.pair) {
      const leg = (item.events[0].next ?? item.events[0].old)!;
      const other = mate.get(leg)!;
      pairs.add(leg.side === 'A' ? `${leg.k}/${other.k}` : `${other.k}/${leg.k}`);
    } else if (item.events.some(e => e.old && e.next && (e.old.k !== e.next.k || mate.get(e.old)?.k !== mate.get(e.next)?.k))) {
      links++;
    } else {
      for (const e of item.events) singles.add((e.next ?? e.old)!.k);
    }
    for (const change of item.changes) seen.add(change);
    for (const category of item.categories) counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  if ([...balance.values()].some(Boolean) || seen.size !== input.changes.length || items.reduce((n,item)=>n+item.changes.length,0) !== input.changes.length) throw new Error('Teams reconciliation failed');
  items.sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta) || a.title.localeCompare(b.title));
  return { items, affected: affected.size, counts, pairs:pairs.size, singles:singles.size, links };
}
