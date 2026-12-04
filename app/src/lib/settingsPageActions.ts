import { parseCheckInCounterInventoryInput } from './checkInCounterSettings.ts';
import type {
  CheckInCounterLayout,
  CheckInCounterResource,
  CheckInCounterType,
  CheckInLayoutMember,
  OperationalSettings,
} from './types';

function toggleId(values: string[], id: string): string[] {
  return values.includes(id) ? values.filter((value) => value !== id) : [...values, id];
}

export function resolveSettingsAfterSave(
  current: OperationalSettings,
  savingSnapshotString: string,
  normalized: OperationalSettings
): OperationalSettings {
  return JSON.stringify(current) === savingSnapshotString ? normalized : current;
}

export function deleteCheckInCounterFromSettings(
  current: OperationalSettings,
  counterId: string,
  now: number
): OperationalSettings {
  return {
    ...current,
    checkInCounters: current.checkInCounters.filter((item) => item.id !== counterId),
    checkInCounterLayouts: current.checkInCounterLayouts.map((layout) => (
      layout.members.some((member) => member.counterId === counterId)
        ? { ...layout, members: layout.members.filter((member) => member.counterId !== counterId), updatedAt: now }
        : layout
    )),
    checkInCounterLocks: current.checkInCounterLocks.map((lock) => ({
      ...lock,
      counterIds: lock.counterIds.filter((id) => id !== counterId),
      updatedAt: now,
    })),
    updatedAt: now,
  };
}

export function toggleCheckInCounterLockMembership(
  current: OperationalSettings,
  lockId: string,
  counterId: string,
  now: number
): OperationalSettings {
  return {
    ...current,
    checkInCounterLocks: current.checkInCounterLocks.map((lock) => (
      lock.id === lockId
        ? { ...lock, counterIds: toggleId(lock.counterIds, counterId), updatedAt: now }
        : lock
    )),
    updatedAt: now,
  };
}

export function deleteGateFromSettings(
  current: OperationalSettings,
  gateId: string,
  now: number
): OperationalSettings {
  return {
    ...current,
    gateResources: current.gateResources.filter((item) => item.id !== gateId),
    gateGroups: current.gateGroups.map((group) => ({
      ...group,
      gateIds: group.gateIds.filter((id) => id !== gateId),
      updatedAt: now,
    })),
    gateLocks: current.gateLocks.map((lock) => ({
      ...lock,
      gateIds: lock.gateIds.filter((id) => id !== gateId),
      updatedAt: now,
    })),
    updatedAt: now,
  };
}

export function toggleGateGroupMembership(
  current: OperationalSettings,
  groupId: string,
  gateId: string,
  now: number
): OperationalSettings {
  return {
    ...current,
    gateGroups: current.gateGroups.map((group) => {
      if (group.id === groupId) {
        return { ...group, gateIds: toggleId(group.gateIds, gateId), updatedAt: now };
      }
      if (group.gateIds.includes(gateId)) {
        return { ...group, gateIds: group.gateIds.filter((id) => id !== gateId), updatedAt: now };
      }
      return group;
    }),
    updatedAt: now,
  };
}

export function toggleGateLockMembership(
  current: OperationalSettings,
  lockId: string,
  gateId: string,
  now: number
): OperationalSettings {
  return {
    ...current,
    gateLocks: current.gateLocks.map((lock) => (
      lock.id === lockId
        ? { ...lock, gateIds: toggleId(lock.gateIds, gateId), updatedAt: now }
        : lock
    )),
    updatedAt: now,
  };
}

export function renameCheckInCounterLabelInSettings(
  current: OperationalSettings,
  counterId: string,
  nextLabel: string,
  now: number
): OperationalSettings {
  return {
    ...current,
    checkInCounters: current.checkInCounters.map((counter) => (
      counter.id === counterId
        ? { ...counter, label: nextLabel.trim(), updatedAt: now }
        : counter
    )),
    updatedAt: now,
  };
}

function nextOrder(items: Array<{ sortOrder: number }>): number {
  return items.reduce((max, item) => Math.max(max, Number(item.sortOrder) || 0), 0) + 1;
}

function mapLayout(
  current: OperationalSettings,
  layoutId: string,
  now: number,
  update: (layout: CheckInCounterLayout) => CheckInCounterLayout
): OperationalSettings {
  if (!current.checkInCounterLayouts.some((layout) => layout.id === layoutId)) throw new Error(`Counter layout ${layoutId} does not exist.`);
  return {
    ...current,
    checkInCounterLayouts: current.checkInCounterLayouts.map((layout) => (
      layout.id === layoutId ? { ...update(layout), updatedAt: now } : layout
    )),
    updatedAt: now,
  };
}

/** Base layout for a catalog that has never had layouts: every counter, ungrouped, traditional. */
export function createBaseCheckInLayout(current: OperationalSettings, layoutId: string, now: number): OperationalSettings {
  if (current.checkInCounterLayouts.length > 0) throw new Error('A base counter layout already exists.');
  return {
    ...current,
    checkInCounterLayouts: [{
      id: layoutId,
      name: 'Hiện tại',
      effectiveFrom: null,
      note: null,
      groups: [],
      members: current.checkInCounters.map((counter) => ({
        counterId: counter.id,
        groupId: null,
        counterType: 'traditional',
        segment: null,
        sortOrder: counter.sortOrder,
      })),
      createdAt: now,
      updatedAt: now,
    }],
    updatedAt: now,
  };
}

export function cloneCheckInLayout(
  current: OperationalSettings,
  sourceLayoutId: string,
  next: { id: string; name: string; effectiveFrom: string },
  now: number
): OperationalSettings {
  const source = current.checkInCounterLayouts.find((layout) => layout.id === sourceLayoutId);
  if (!source) throw new Error(`Counter layout ${sourceLayoutId} does not exist.`);
  return {
    ...current,
    checkInCounterLayouts: [...current.checkInCounterLayouts, {
      id: next.id,
      name: next.name.trim(),
      effectiveFrom: next.effectiveFrom.trim(),
      note: null,
      groups: source.groups.map((group) => ({ ...group })),
      members: source.members.map((member) => ({ ...member })),
      createdAt: now,
      updatedAt: now,
    }],
    updatedAt: now,
  };
}

export function updateCheckInLayout(
  current: OperationalSettings,
  layoutId: string,
  patch: Partial<Pick<CheckInCounterLayout, 'name' | 'effectiveFrom' | 'note'>>,
  now: number
): OperationalSettings {
  return mapLayout(current, layoutId, now, (layout) => ({ ...layout, ...patch }));
}

export function deleteCheckInLayout(current: OperationalSettings, layoutId: string, now: number): OperationalSettings {
  const layout = current.checkInCounterLayouts.find((item) => item.id === layoutId);
  if (!layout) throw new Error(`Counter layout ${layoutId} does not exist.`);
  if (layout.effectiveFrom == null) throw new Error('The base counter layout cannot be deleted.');
  return {
    ...current,
    checkInCounterLayouts: current.checkInCounterLayouts.filter((item) => item.id !== layoutId),
    updatedAt: now,
  };
}

export function updateCheckInLayoutGroup(
  current: OperationalSettings,
  layoutId: string,
  groupId: string,
  patch: Partial<{ name: string; bhs: string; sortOrder: number }>,
  now: number
): OperationalSettings {
  return mapLayout(current, layoutId, now, (layout) => ({
    ...layout,
    groups: layout.groups.map((group) => (group.id === groupId ? { ...group, ...patch } : group)),
  }));
}

/** Members of a deleted cluster stay in the layout without a cluster. */
export function deleteCheckInLayoutGroup(current: OperationalSettings, layoutId: string, groupId: string, now: number): OperationalSettings {
  return mapLayout(current, layoutId, now, (layout) => ({
    ...layout,
    groups: layout.groups.filter((group) => group.id !== groupId),
    members: layout.members.map((member) => (member.groupId === groupId ? { ...member, groupId: null } : member)),
  }));
}

export function removeCountersFromCheckInLayout(
  current: OperationalSettings,
  layoutId: string,
  counterIds: string[],
  now: number
): OperationalSettings {
  const removed = new Set(counterIds);
  return mapLayout(current, layoutId, now, (layout) => ({
    ...layout,
    members: layout.members.filter((member) => !removed.has(member.counterId)),
  }));
}

export interface CheckInLayoutPlacement {
  /** Counter labels in inventory syntax, e.g. `55-58` or `M1-M7`. */
  counters: string;
  /** Cluster name; empty places the counters outside any cluster. */
  groupName: string;
  bhs: string;
  segment: string;
  counterType: CheckInCounterType;
}

/**
 * Places counters into one layout, creating missing catalog counters and the named cluster.
 * Counters already in the layout move to the new cluster/segment/type and keep their order.
 */
export function placeCountersInCheckInLayout(
  current: OperationalSettings,
  layoutId: string,
  placement: CheckInLayoutPlacement,
  now: number,
  makeId: (prefix: string) => string
): OperationalSettings {
  const labels = parseCheckInCounterInventoryInput(placement.counters).map((item) => item.label);
  if (labels.length === 0) throw new Error('Nhập ít nhất một quầy.');
  const counters: CheckInCounterResource[] = [...current.checkInCounters];
  const counterIdByLabel = new Map(counters.map((counter) => [counter.label.toLowerCase(), counter.id]));
  const dated = current.checkInCounterLayouts.find((layout) => layout.id === layoutId)?.effectiveFrom != null;
  const placedIds = labels.map((label) => {
    const existing = counterIdByLabel.get(label.toLowerCase());
    if (existing) return existing;
    const created = { id: makeId(dated ? 'dated-counter' : 'counter'), label, enabled: true, sortOrder: nextOrder(counters), createdAt: now, updatedAt: now };
    counters.push(created);
    counterIdByLabel.set(label.toLowerCase(), created.id);
    return created.id;
  });
  const groupName = placement.groupName.trim();
  const bhs = placement.bhs.trim();
  const segment = placement.segment.trim() || null;
  const next = mapLayout({ ...current, checkInCounters: counters }, layoutId, now, (layout) => {
    let groups = layout.groups;
    let groupId: string | null = null;
    if (groupName) {
      const group = groups.find((item) => item.name.toLowerCase() === groupName.toLowerCase());
      if (group) {
        groupId = group.id;
        if (bhs && bhs !== group.bhs) groups = groups.map((item) => (item.id === group.id ? { ...item, bhs } : item));
      } else {
        groupId = makeId('group');
        groups = [...groups, { id: groupId, name: groupName, bhs, sortOrder: nextOrder(groups) }];
      }
    }
    const placed = new Set(placedIds);
    const kept = new Map(layout.members.filter((member) => placed.has(member.counterId)).map((member) => [member.counterId, member]));
    let sortOrder = nextOrder(layout.members);
    const members: CheckInLayoutMember[] = layout.members.filter((member) => !placed.has(member.counterId));
    for (const counterId of placedIds) {
      members.push({
        counterId,
        groupId,
        counterType: placement.counterType,
        segment,
        sortOrder: kept.get(counterId)?.sortOrder ?? sortOrder++,
      });
    }
    members.sort((left, right) => left.sortOrder - right.sortOrder);
    return { ...layout, groups, members };
  });
  return next;
}

export interface CheckInLayoutDifference {
  counterId: string;
  label: string;
  left: string | null;
  right: string | null;
}

function describeLayoutMember(layout: CheckInCounterLayout, member: CheckInLayoutMember | undefined): string | null {
  if (!member) return null;
  const group = layout.groups.find((item) => item.id === member.groupId);
  const typeLabel = member.counterType === 'sbd' ? 'SBD' : member.counterType === 'no_belt' ? 'Không băng chuyền' : 'Truyền thống';
  return [group ? `${group.name}${group.bhs ? ` (BHS ${group.bhs})` : ''}` : 'Không cụm', member.segment, typeLabel]
    .filter(Boolean)
    .join(' · ');
}

/** Counters whose presence, cluster, BHS, segment or type differs between two layouts. */
export function compareCheckInLayouts(settings: OperationalSettings, leftLayoutId: string, rightLayoutId: string): CheckInLayoutDifference[] {
  const left = settings.checkInCounterLayouts.find((layout) => layout.id === leftLayoutId);
  const right = settings.checkInCounterLayouts.find((layout) => layout.id === rightLayoutId);
  if (!left || !right) return [];
  const leftMembers = new Map(left.members.map((member) => [member.counterId, member]));
  const rightMembers = new Map(right.members.map((member) => [member.counterId, member]));
  const differences: CheckInLayoutDifference[] = [];
  for (const counter of settings.checkInCounters) {
    const leftText = describeLayoutMember(left, leftMembers.get(counter.id));
    const rightText = describeLayoutMember(right, rightMembers.get(counter.id));
    if (leftText === rightText) continue;
    differences.push({ counterId: counter.id, label: counter.label, left: leftText, right: rightText });
  }
  return differences.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}
