import type { CheckInCounter, CheckInWindow } from './checkinAllocation';
import type {
  CheckInCounterLayout,
  CheckInCounterLock,
  CheckInCounterResource,
  CheckInCounterType,
  CheckInLayoutGroup,
  CheckInLayoutMember,
  OperationalSettings,
} from './types';

/** Labels and colours for non-traditional counters, shared by Settings and the Check-in grid. */
export const CHECKIN_COUNTER_TYPE_STYLES: Record<Exclude<CheckInCounterType, 'traditional'>, {
  label: string;
  shortLabel: string;
  title: string;
  legend: string;
  badgeClass: string;
  rowClass: string;
  labelCellClass: string;
}> = {
  sbd: {
    label: 'SBD',
    shortLabel: 'SBD',
    title: 'Quầy SBD',
    legend: 'Quầy SBD',
    badgeClass: 'border border-yellow-300 bg-yellow-100 text-yellow-900',
    rowClass: 'bg-yellow-50 dark:bg-yellow-950/30',
    labelCellClass: 'bg-yellow-100 dark:bg-yellow-950/60',
  },
  no_belt: {
    label: 'Không băng chuyền',
    shortLabel: 'KBC',
    title: 'Quầy không băng chuyền',
    legend: 'KBC = Quầy không băng chuyền',
    badgeClass: 'border border-violet-300 bg-violet-100 text-violet-900',
    rowClass: 'bg-violet-50 dark:bg-violet-950/30',
    labelCellClass: 'bg-violet-100 dark:bg-violet-950/60',
  },
};

export interface ParsedCheckInCounterInput {
  label: string;
}

export interface ActiveCheckInCounterLock {
  lock: CheckInCounterLock;
}

export interface CheckInCounterResourceRow {
  counter: CheckInCounter;
  counterId: string | null;
  label: string;
  enabled: boolean;
  sortOrder: number;
  groupId: string | null;
  groupName: string | null;
  groupSortOrder: number | null;
  bhs: string | null;
  clusterId: string;
  clusterName: string;
  clusterBhs: string | null;
  isLegacy: boolean;
  /** Type and segment from the layout the row is displayed with; time-specific values come from the helpers below. */
  counterType: CheckInCounterType;
  segment: string | null;
  activeLocks: ActiveCheckInCounterLock[];
  /** Parts of the visible window when the counter belongs to no layout (shaded, not allocatable). */
  unavailableSpans: CheckInUnavailableSpan[];
}

export interface CheckInUnavailableSpan extends CheckInWindow {
  leftPercent: number;
  widthPercent: number;
}

export interface CheckInCounterTypeWarning {
  counter: CheckInCounter;
  counterType: Exclude<CheckInCounterType, 'traditional'>;
  layoutName: string;
}

export interface CheckInCounterResourceSection {
  id: string;
  name: string;
  bhs: string | null;
  startIndex: number;
  endIndex: number;
}

export interface BuildCheckInCounterResourcesInput {
  settings: OperationalSettings;
  assignedCounters: CheckInCounter[];
  groupByCounterGroup: boolean;
  visibleWindow?: CheckInWindow | null;
}

export interface CheckInLockConflict {
  counter: CheckInCounter;
  resource: CheckInCounterResourceRow;
  lock: CheckInCounterLock;
}

const LEGACY_CLUSTER_ID = 'legacy';
const LEGACY_CLUSTER_NAME = 'Legacy / Unmapped';
const UNGROUPED_CLUSTER_ID = 'ungrouped';
const UNGROUPED_CLUSTER_NAME = 'Ungrouped';
const LOCAL_DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const conflictLocksByResource = new WeakMap<CheckInCounterResourceRow, ActiveCheckInCounterLock[]>();
const bhsValuesByResource = new WeakMap<CheckInCounterResourceRow, string[]>();
const layoutSpansByResource = new WeakMap<CheckInCounterResourceRow, LayoutSpan[]>();
// Open-ended layout periods expressed as lock windows; both parse as valid local datetimes.
const OPEN_START = '1900-01-01T00:00';
const OPEN_END = '9999-12-31T23:59';

interface LayoutPeriod {
  layout: CheckInCounterLayout;
  start: number;
  end: number;
  startText: string;
  endText: string;
  groups: Map<string, CheckInLayoutGroup>;
  members: Map<string, CheckInLayoutMember>;
}

interface LayoutSpan {
  period: LayoutPeriod;
  member: CheckInLayoutMember;
  group: CheckInLayoutGroup | null;
}

function parseLocalDateTime(value: string): number {
  const match = LOCAL_DATETIME_PATTERN.exec(value);
  if (!match) throw new Error(`Invalid local datetime ${value}`);
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const date = new Date(year, month - 1, day, hour, minute);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    throw new Error(`Invalid local datetime ${value}`);
  }
  return date.getTime();
}

function windowsOverlap(left: CheckInWindow, right: CheckInWindow): boolean {
  return parseLocalDateTime(left.start) < parseLocalDateTime(right.end) &&
    parseLocalDateTime(right.start) < parseLocalDateTime(left.end);
}

function normalizeLabel(value: unknown): string {
  return String(value ?? '').trim();
}

function counterFromLabel(label: string): CheckInCounter {
  const normalized = normalizeLabel(label);
  if (/^\d+$/.test(normalized)) return Number(normalized);
  return normalized.toUpperCase();
}

function normalizeAssignedCounter(counter: CheckInCounter): CheckInCounter {
  return typeof counter === 'number' ? counter : counterFromLabel(counter);
}

function counterKey(counter: CheckInCounter): string {
  return typeof counter === 'number' ? `N:${counter}` : `S:${counter.toUpperCase()}`;
}

function naturalCompare(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });
}

function compareResourcesByCounter(left: CheckInCounterResourceRow, right: CheckInCounterResourceRow): number {
  return left.sortOrder - right.sortOrder || naturalCompare(left.label, right.label);
}

function compareResourcesByGroup(left: CheckInCounterResourceRow, right: CheckInCounterResourceRow): number {
  const leftRank = left.isLegacy ? 2 : left.groupId == null ? 1 : 0;
  const rightRank = right.isLegacy ? 2 : right.groupId == null ? 1 : 0;
  return leftRank - rightRank ||
    (left.groupSortOrder ?? Number.MAX_SAFE_INTEGER) - (right.groupSortOrder ?? Number.MAX_SAFE_INTEGER) ||
    naturalCompare(left.groupName ?? '', right.groupName ?? '') ||
    compareResourcesByCounter(left, right);
}

function addParsedLabel(labels: ParsedCheckInCounterInput[], seen: Set<string>, label: string): void {
  const normalized = normalizeLabel(label);
  if (!normalized) return;
  const key = normalized.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  labels.push({ label: normalized });
}

function expandToken(token: string): string[] {
  const numericRange = /^(\d+)-(\d+)$/.exec(token);
  if (numericRange) {
    const start = Number(numericRange[1]);
    const end = Number(numericRange[2]);
    const step = start <= end ? 1 : -1;
    const labels: string[] = [];
    for (let current = start; current !== end + step; current += step) {
      labels.push(String(current));
    }
    return labels;
  }

  const prefixedRange = /^([A-Za-z]+)(\d+)-(?:(\1)?)(\d+)$/i.exec(token);
  if (prefixedRange) {
    const prefix = prefixedRange[1].toUpperCase();
    const start = Number(prefixedRange[2]);
    const end = Number(prefixedRange[4]);
    const width = Math.max(prefixedRange[2].length, prefixedRange[4].length);
    const step = start <= end ? 1 : -1;
    const labels: string[] = [];
    for (let current = start; current !== end + step; current += step) {
      labels.push(`${prefix}${String(current).padStart(width, '0')}`);
    }
    return labels;
  }

  return [token];
}

function buildLayoutPeriods(layouts: CheckInCounterLayout[]): LayoutPeriod[] {
  const ordered = [...layouts].sort((left, right) => (left.effectiveFrom ?? '').localeCompare(right.effectiveFrom ?? ''));
  return ordered.map((layout, index) => {
    const next = ordered[index + 1]?.effectiveFrom ?? null;
    return {
      layout,
      start: layout.effectiveFrom == null ? -Infinity : parseLocalDateTime(layout.effectiveFrom),
      end: next == null ? Infinity : parseLocalDateTime(next),
      startText: layout.effectiveFrom ?? OPEN_START,
      endText: next ?? OPEN_END,
      groups: new Map(layout.groups.map((group) => [group.id, group])),
      members: new Map(layout.members.map((member) => [member.counterId, member])),
    };
  });
}

/** Gaps in the counter's layout coverage, as virtual locks so allocation rejects them like a lock. */
function layoutGapLocks(counter: CheckInCounterResource, spans: LayoutSpan[], periods: LayoutPeriod[]): CheckInCounterLock[] {
  const covered = new Set(spans.map((span) => span.period));
  const gaps: CheckInCounterLock[] = [];
  for (const period of periods) {
    if (covered.has(period)) continue;
    const previous = gaps[gaps.length - 1];
    if (previous && previous.end === period.startText) {
      previous.end = period.endText;
      continue;
    }
    gaps.push({
      id: `layout-gap:${counter.id}:${period.layout.id}`,
      name: 'Ngoài bố trí quầy',
      counterIds: [counter.id],
      start: period.startText,
      end: period.endText,
      reason: `quầy ${counter.label} không thuộc bố trí "${period.layout.name}"`,
      enabled: true,
      createdAt: 0,
      updatedAt: 0,
    });
  }
  return gaps;
}

function unavailableSpan(lock: CheckInCounterLock, window: CheckInWindow): CheckInUnavailableSpan {
  const start = lock.start > window.start ? lock.start : window.start;
  const end = lock.end < window.end ? lock.end : window.end;
  const windowStart = parseLocalDateTime(window.start);
  const total = parseLocalDateTime(window.end) - windowStart;
  return {
    start,
    end,
    leftPercent: ((parseLocalDateTime(start) - windowStart) / total) * 100,
    widthPercent: ((parseLocalDateTime(end) - parseLocalDateTime(start)) / total) * 100,
  };
}

function spanAt(spans: LayoutSpan[], at: number): LayoutSpan | null {
  return spans.find((span) => span.period.start <= at && at < span.period.end) ?? null;
}

function activeLocksForCounter(
  counterId: string,
  settings: OperationalSettings,
  visibleWindow: CheckInWindow | null | undefined
): ActiveCheckInCounterLock[] {
  return settings.checkInCounterLocks
    .filter((lock) => lock.enabled && lock.counterIds.includes(counterId))
    .filter((lock) => visibleWindow == null || windowsOverlap({ start: lock.start, end: lock.end }, visibleWindow))
    .map((lock) => ({ lock }));
}

function conflictLocksForCounter(counterId: string, settings: OperationalSettings): ActiveCheckInCounterLock[] {
  return settings.checkInCounterLocks
    .filter((lock) => lock.enabled && lock.counterIds.includes(counterId))
    .map((lock) => ({ lock }));
}

function mergeLocks(
  targetLocks: ActiveCheckInCounterLock[],
  sourceLocks: ActiveCheckInCounterLock[]
): ActiveCheckInCounterLock[] {
  const seenLockIds = new Set(targetLocks.map((entry) => entry.lock.id));
  const merged = [...targetLocks];
  for (const sourceLock of sourceLocks) {
    if (seenLockIds.has(sourceLock.lock.id)) continue;
    seenLockIds.add(sourceLock.lock.id);
    merged.push(sourceLock);
  }
  return merged;
}

function mergeBhsValues(targetValues: string[], sourceValues: string[]): string[] {
  const seenBhs = new Set(targetValues);
  const merged = [...targetValues];
  for (const sourceValue of sourceValues) {
    if (seenBhs.has(sourceValue)) continue;
    seenBhs.add(sourceValue);
    merged.push(sourceValue);
  }
  return merged;
}

function mergeCanonicalResourceMetadata(
  target: CheckInCounterResourceRow,
  duplicate: CheckInCounterResourceRow
): void {
  target.activeLocks = mergeLocks(target.activeLocks, duplicate.activeLocks);
  conflictLocksByResource.set(
    target,
    mergeLocks(conflictLocksByResource.get(target) ?? target.activeLocks, conflictLocksByResource.get(duplicate) ?? duplicate.activeLocks)
  );
  bhsValuesByResource.set(
    target,
    mergeBhsValues(
      bhsValuesByResource.get(target) ?? (target.bhs ? [target.bhs] : []),
      bhsValuesByResource.get(duplicate) ?? (duplicate.bhs ? [duplicate.bhs] : [])
    )
  );
}

function resourceFromConfiguredCounter(
  counter: CheckInCounterResource,
  settings: OperationalSettings,
  display: LayoutSpan | null,
  spans: LayoutSpan[],
  gapLocks: CheckInCounterLock[],
  visibleWindow: CheckInWindow | null | undefined
): CheckInCounterResourceRow {
  const group = display?.group ?? null;
  const resource: CheckInCounterResourceRow = {
    counter: counterFromLabel(counter.label),
    counterId: counter.id,
    label: normalizeLabel(counter.label),
    enabled: counter.enabled,
    sortOrder: display?.member.sortOrder ?? counter.sortOrder,
    groupId: group?.id ?? null,
    groupName: group?.name ?? null,
    groupSortOrder: group?.sortOrder ?? null,
    bhs: group?.bhs || null,
    clusterId: group?.id ?? UNGROUPED_CLUSTER_ID,
    clusterName: group?.name ?? UNGROUPED_CLUSTER_NAME,
    clusterBhs: group?.bhs || null,
    isLegacy: false,
    counterType: display?.member.counterType ?? 'traditional',
    segment: display?.member.segment ?? null,
    activeLocks: activeLocksForCounter(counter.id, settings, visibleWindow),
    unavailableSpans: visibleWindow
      ? gapLocks.filter((lock) => windowsOverlap(lock, visibleWindow)).map((lock) => unavailableSpan(lock, visibleWindow))
      : [],
  };
  conflictLocksByResource.set(resource, [
    ...conflictLocksForCounter(counter.id, settings),
    ...gapLocks.map((lock) => ({ lock })),
  ]);
  bhsValuesByResource.set(resource, resource.bhs ? [resource.bhs] : []);
  if (spans.length > 0) layoutSpansByResource.set(resource, spans);
  return resource;
}

function resourceFromLegacyCounter(counter: CheckInCounter, sortOrder: number): CheckInCounterResourceRow {
  const normalizedCounter = typeof counter === 'number' ? counter : counter.toUpperCase();
  return {
    counter: normalizedCounter,
    counterId: null,
    label: String(normalizedCounter),
    enabled: true,
    sortOrder,
    groupId: null,
    groupName: null,
    groupSortOrder: null,
    bhs: null,
    clusterId: LEGACY_CLUSTER_ID,
    clusterName: LEGACY_CLUSTER_NAME,
    clusterBhs: null,
    isLegacy: true,
    counterType: 'traditional',
    segment: null,
    activeLocks: [],
    unavailableSpans: [],
  };
}

export function parseCheckInCounterInventoryInput(input: string): ParsedCheckInCounterInput[] {
  const labels: ParsedCheckInCounterInput[] = [];
  const seen = new Set<string>();
  for (const token of input.split(/[,\s;]+/)) {
    for (const label of expandToken(token.trim())) {
      addParsedLabel(labels, seen, label);
    }
  }
  return labels;
}

export function buildCheckInCounterResources({
  settings,
  assignedCounters,
  groupByCounterGroup,
  visibleWindow = null,
}: BuildCheckInCounterResourcesInput): CheckInCounterResourceRow[] {
  const periods = buildLayoutPeriods(settings.checkInCounterLayouts);
  const visibleStart = visibleWindow ? parseLocalDateTime(visibleWindow.start) : -Infinity;
  const visibleEnd = visibleWindow ? parseLocalDateTime(visibleWindow.end) : Infinity;
  const overlapping = periods
    .filter((period) => period.start < visibleEnd && visibleStart < period.end)
    .map((period) => ({ period, overlap: Math.min(period.end, visibleEnd) - Math.max(period.start, visibleStart) }));
  // Rows follow the layout covering most of the visible window; counters only present in
  // another overlapping layout keep that layout's cluster.
  const displayOrder = [...overlapping].sort((left, right) => right.overlap - left.overlap).map((entry) => entry.period);
  const assignedKeys = new Set(assignedCounters.map((counter) => counterKey(normalizeAssignedCounter(counter))));

  const resources: CheckInCounterResourceRow[] = [];
  const seenKeys = new Set<string>();
  const resourcesByKey = new Map<string, CheckInCounterResourceRow>();
  for (const counter of settings.checkInCounters) {
    let display: LayoutSpan | null = null;
    const spans: LayoutSpan[] = [];
    let gapLocks: CheckInCounterLock[] = [];
    if (periods.length > 0) {
      for (const period of periods) {
        const member = period.members.get(counter.id);
        if (member) spans.push({ period, member, group: member.groupId ? period.groups.get(member.groupId) ?? null : null });
      }
      for (const period of displayOrder) {
        display = spans.find((span) => span.period === period) ?? null;
        if (display) break;
      }
      if (!display && !assignedKeys.has(counterKey(counterFromLabel(counter.label)))) continue;
      gapLocks = layoutGapLocks(counter, spans, periods);
    }
    const resource = resourceFromConfiguredCounter(counter, settings, display, spans, gapLocks, visibleWindow);
    const key = counterKey(resource.counter);
    const existingResource = resourcesByKey.get(key);
    if (existingResource) {
      mergeCanonicalResourceMetadata(existingResource, resource);
      continue;
    }
    seenKeys.add(key);
    resourcesByKey.set(key, resource);
    resources.push(resource);
  }
  assignedCounters.forEach((assignedCounter, index) => {
    const normalizedCounter = normalizeAssignedCounter(assignedCounter);
    const key = counterKey(normalizedCounter);
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    resources.push(resourceFromLegacyCounter(normalizedCounter, Number.MAX_SAFE_INTEGER - assignedCounters.length + index));
  });

  return resources.sort(groupByCounterGroup ? compareResourcesByGroup : compareResourcesByCounter);
}

export function buildCheckInCounterSections(resources: CheckInCounterResourceRow[]): CheckInCounterResourceSection[] {
  const sections: CheckInCounterResourceSection[] = [];
  resources.forEach((resource, index) => {
    const previous = sections[sections.length - 1];
    if (previous && previous.id === resource.clusterId) {
      previous.endIndex = index;
      return;
    }
    sections.push({
      id: resource.clusterId,
      name: resource.clusterName,
      bhs: resource.clusterBhs,
      startIndex: index,
      endIndex: index,
    });
  });
  return sections;
}

/**
 * BHS of the clusters serving `counters`. With dated layouts, `at` (check-in start) selects the
 * layout in effect; without it the displayed cluster is used.
 */
export function buildCheckInBhsValue(counters: CheckInCounter[], resources: CheckInCounterResourceRow[], at?: string): string | null {
  const requestedKeys = new Set(counters.map((counter) => counterKey(normalizeAssignedCounter(counter))));
  const atTime = at == null ? null : parseLocalDateTime(at);
  const bhsValues: string[] = [];
  const seenBhs = new Set<string>();
  for (const resource of resources) {
    if (!requestedKeys.has(counterKey(resource.counter))) continue;
    const spans = layoutSpansByResource.get(resource);
    const values = spans && atTime != null
      ? [spanAt(spans, atTime)?.group?.bhs].filter((value): value is string => Boolean(value))
      : bhsValuesByResource.get(resource) ?? (resource.bhs ? [resource.bhs] : []);
    for (const bhs of values) {
      if (seenBhs.has(bhs)) continue;
      seenBhs.add(bhs);
      bhsValues.push(bhs);
    }
  }
  return bhsValues.length === 0 ? null : bhsValues.join(',');
}

/**
 * Segment identity of each counter at `at`. Counters on different physical rows (or clusters)
 * are never contiguous even when their grid rows touch.
 */
export function checkInCounterSegmentKeys(
  counters: CheckInCounter[],
  resources: CheckInCounterResourceRow[],
  at: string
): Array<string | null> {
  const atTime = parseLocalDateTime(at);
  const resourcesByKey = new Map(resources.map((resource) => [counterKey(resource.counter), resource]));
  return counters.map((counter) => {
    const resource = resourcesByKey.get(counterKey(normalizeAssignedCounter(counter)));
    const spans = resource ? layoutSpansByResource.get(resource) : undefined;
    const span = spans ? spanAt(spans, atTime) : null;
    return span ? `${span.member.groupId ?? ''}|${span.member.segment ?? ''}` : null;
  });
}

/** SBD / no-belt counters used by `counters` during `window`; allocation proceeds with a warning. */
export function findCheckInCounterTypeWarnings(
  counters: CheckInCounter[],
  window: CheckInWindow,
  resources: CheckInCounterResourceRow[]
): CheckInCounterTypeWarning[] {
  const requestedKeys = new Set(counters.map((counter) => counterKey(normalizeAssignedCounter(counter))));
  const start = parseLocalDateTime(window.start);
  const end = parseLocalDateTime(window.end);
  const warnings: CheckInCounterTypeWarning[] = [];
  for (const resource of resources) {
    if (!requestedKeys.has(counterKey(resource.counter))) continue;
    for (const span of layoutSpansByResource.get(resource) ?? []) {
      if (span.member.counterType === 'traditional' || span.period.end <= start || end <= span.period.start) continue;
      warnings.push({ counter: resource.counter, counterType: span.member.counterType, layoutName: span.period.layout.name });
      break;
    }
  }
  return warnings;
}

export function findCheckInLockConflict(
  counters: CheckInCounter[],
  window: CheckInWindow,
  resources: CheckInCounterResourceRow[]
): CheckInLockConflict | null {
  const requestedKeys = new Set(counters.map((counter) => counterKey(normalizeAssignedCounter(counter))));
  for (const resource of resources) {
    if (!requestedKeys.has(counterKey(resource.counter))) continue;
    for (const activeLock of conflictLocksByResource.get(resource) ?? resource.activeLocks) {
      if (windowsOverlap(window, { start: activeLock.lock.start, end: activeLock.lock.end })) {
        return {
          counter: resource.counter,
          resource,
          lock: activeLock.lock,
        };
      }
    }
  }
  return null;
}
