'use client';

import { useMemo, useState } from 'react';
import {
  cloneCheckInLayout,
  compareCheckInLayouts,
  createBaseCheckInLayout,
  deleteCheckInLayout,
  deleteCheckInLayoutGroup,
  placeCountersInCheckInLayout,
  removeCountersFromCheckInLayout,
  updateCheckInLayout,
  updateCheckInLayoutGroup,
} from '@/lib/settingsPageActions';
import { CHECKIN_COUNTER_TYPE_STYLES } from '@/lib/checkInCounterSettings';
import type { CheckInCounterLayout, CheckInCounterType, OperationalSettings } from '@/lib/types';
import { DeleteIconButton } from './SettingsTabControls';

export type CheckInLayoutUpdate = (
  current: OperationalSettings,
  now: number,
  makeId: (prefix: string) => string
) => OperationalSettings;

type CheckInLayoutsPanelProps = {
  settings: OperationalSettings;
  applyLayoutChange: (update: CheckInLayoutUpdate, status: string) => void;
  confirmLayoutChange: (title: string, message: string) => Promise<boolean>;
};

const TYPE_LABELS: Record<CheckInCounterType, string> = {
  traditional: 'Truyền thống',
  sbd: CHECKIN_COUNTER_TYPE_STYLES.sbd.label,
  no_belt: CHECKIN_COUNTER_TYPE_STYLES.no_belt.label,
};

const INPUT_CLASS = 'rounded-lg border border-outline-variant bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none';
const BUTTON_CLASS = 'inline-flex w-fit items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-container hover:text-on-primary-container';

function formatEffectiveFrom(layout: CheckInCounterLayout): string {
  if (layout.effectiveFrom == null) return 'Gốc';
  const [date, time] = layout.effectiveFrom.split('T');
  const [year, month, day] = date.split('-');
  return `Từ ${day}/${month}/${year} ${time}`;
}

export default function CheckInLayoutsPanel({ settings, applyLayoutChange, confirmLayoutChange }: CheckInLayoutsPanelProps) {
  const layouts = useMemo(
    () => [...settings.checkInCounterLayouts].sort((left, right) => (left.effectiveFrom ?? '').localeCompare(right.effectiveFrom ?? '')),
    [settings.checkInCounterLayouts]
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = layouts.find((layout) => layout.id === selectedId) ?? layouts[0] ?? null;
  const [cloneName, setCloneName] = useState('');
  const [cloneFrom, setCloneFrom] = useState('');
  const [placeCounters, setPlaceCounters] = useState('');
  const [placeGroup, setPlaceGroup] = useState('');
  const [placeBhs, setPlaceBhs] = useState('');
  const [placeSegment, setPlaceSegment] = useState('');
  const [placeType, setPlaceType] = useState<CheckInCounterType>('traditional');
  const [compareId, setCompareId] = useState('');

  const counterLabels = useMemo(
    () => new Map(settings.checkInCounters.map((counter) => [counter.id, counter.label])),
    [settings.checkInCounters]
  );
  const differences = useMemo(
    () => (selected && compareId ? compareCheckInLayouts(settings, compareId, selected.id) : []),
    [compareId, selected, settings]
  );

  if (!selected) {
    return (
      <div className="rounded-lg border border-surface-variant bg-surface-container-lowest p-4 shadow-sm">
        <h2 className="font-title-md text-title-md text-on-surface">Bố trí quầy theo giai đoạn</h2>
        <p className="mt-2 text-sm text-on-surface-variant">Chưa có bố trí. Bố trí gốc gồm toàn bộ quầy hiện có, chưa chia cụm.</p>
        <button
          type="button"
          className={`${BUTTON_CLASS} mt-4`}
          onClick={() => applyLayoutChange((current, now, makeId) => createBaseCheckInLayout(current, makeId('CLY'), now), 'Đã tạo bố trí gốc (chưa lưu)')}
        >
          <span className="material-symbols-outlined text-[18px]">add</span>
          Tạo bố trí gốc
        </button>
      </div>
    );
  }

  const membersByGroup = new Map<string | null, CheckInCounterLayout['members']>();
  for (const member of selected.members) {
    const list = membersByGroup.get(member.groupId) ?? [];
    list.push(member);
    membersByGroup.set(member.groupId, list);
  }
  const groupSections = [
    ...[...selected.groups].sort((left, right) => left.sortOrder - right.sortOrder).map((group) => ({ group, members: membersByGroup.get(group.id) ?? [] })),
    { group: null, members: membersByGroup.get(null) ?? [] },
  ];

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-surface-variant bg-surface-container-lowest p-4 shadow-sm">
        <h2 className="font-title-md text-title-md text-on-surface">Bố trí quầy theo giai đoạn</h2>
        <p className="mt-1 text-sm text-on-surface-variant">
          Mỗi bố trí có hiệu lực từ thời điểm bắt đầu đến khi bố trí sau bắt đầu. Check-in hiển thị bố trí theo khung giờ đang xem.
        </p>
        <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Bố trí quầy">
          {layouts.map((layout) => (
            <button
              key={layout.id}
              type="button"
              role="tab"
              aria-selected={layout.id === selected.id}
              onClick={() => setSelectedId(layout.id)}
              className={`rounded-lg border px-3 py-2 text-left text-sm ${layout.id === selected.id ? 'border-primary bg-primary-container text-on-primary-container' : 'border-outline-variant'}`}
            >
              <div className="font-semibold">{layout.name || '(chưa đặt tên)'}</div>
              <div className="text-xs opacity-80">{formatEffectiveFrom(layout)} · {layout.members.length} quầy</div>
            </button>
          ))}
        </div>

        <div className="mt-4 grid gap-3 lg:grid-cols-[1fr_220px_1fr_56px]">
          <input
            value={selected.name}
            aria-label="Tên bố trí"
            onChange={(event) => applyLayoutChange((current, now) => updateCheckInLayout(current, selected.id, { name: event.target.value }, now), 'Đã đổi bố trí quầy (chưa lưu)')}
            className={INPUT_CLASS}
          />
          <input
            type="datetime-local"
            value={selected.effectiveFrom ?? ''}
            disabled={selected.effectiveFrom == null}
            aria-label="Hiệu lực từ"
            title={selected.effectiveFrom == null ? 'Bố trí gốc không có thời điểm bắt đầu' : undefined}
            onChange={(event) => {
              if (!event.target.value) return;
              applyLayoutChange((current, now) => updateCheckInLayout(current, selected.id, { effectiveFrom: event.target.value }, now), 'Đã đổi ngày hiệu lực (chưa lưu)');
            }}
            className={INPUT_CLASS}
          />
          <input
            value={selected.note ?? ''}
            placeholder="Ghi chú"
            aria-label="Ghi chú bố trí"
            onChange={(event) => applyLayoutChange((current, now) => updateCheckInLayout(current, selected.id, { note: event.target.value || null }, now), 'Đã đổi bố trí quầy (chưa lưu)')}
            className={INPUT_CLASS}
          />
          {selected.effectiveFrom != null ? (
            <DeleteIconButton
              label={`Xóa bố trí ${selected.name}`}
              onClick={() => void (async () => {
                if (!(await confirmLayoutChange('Xóa bố trí', `Xóa bố trí ${selected.name}? Thời gian của bố trí này sẽ dùng bố trí liền trước.`))) return;
                applyLayoutChange((current, now) => deleteCheckInLayout(current, selected.id, now), 'Đã xóa bố trí quầy (chưa lưu)');
                setSelectedId(null);
              })()}
            />
          ) : <span />}
        </div>

        <div className="mt-4 grid gap-3 border-t border-surface-variant pt-4 lg:grid-cols-[1fr_220px_auto]">
          <input value={cloneName} onChange={(event) => setCloneName(event.target.value)} placeholder="Tên bố trí mới, vd: Sau mở rộng" aria-label="Tên bố trí mới" className={INPUT_CLASS} />
          <input type="datetime-local" value={cloneFrom} onChange={(event) => setCloneFrom(event.target.value)} aria-label="Bố trí mới hiệu lực từ" className={INPUT_CLASS} />
          <button
            type="button"
            className={BUTTON_CLASS}
            disabled={!cloneName.trim() || !cloneFrom}
            onClick={() => {
              const id = `CLY_${Date.now()}`;
              applyLayoutChange((current, now) => cloneCheckInLayout(current, selected.id, { id, name: cloneName, effectiveFrom: cloneFrom }, now), `Đã nhân bản ${selected.name} (chưa lưu)`);
              setSelectedId(id);
              setCloneName('');
              setCloneFrom('');
            }}
          >
            <span className="material-symbols-outlined text-[18px]">content_copy</span>
            Nhân bản bố trí này
          </button>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[420px_1fr]">
        <div className="rounded-lg border border-surface-variant bg-surface-container-lowest p-4 shadow-sm">
          <h2 className="font-title-md text-title-md text-on-surface">Xếp quầy vào {selected.name}</h2>
          <div className="mt-4 grid gap-3">
            <label className="block text-sm font-semibold text-on-surface">
              Quầy
              <input value={placeCounters} onChange={(event) => setPlaceCounters(event.target.value)} placeholder="55-58, 59-86" className={`mt-1 w-full ${INPUT_CLASS}`} />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm font-semibold text-on-surface">
                Cụm
                <input value={placeGroup} onChange={(event) => setPlaceGroup(event.target.value)} placeholder="CT03" className={`mt-1 w-full ${INPUT_CLASS}`} />
              </label>
              <label className="block text-sm font-semibold text-on-surface">
                BHS
                <input value={placeBhs} onChange={(event) => setPlaceBhs(event.target.value)} placeholder="CT03" className={`mt-1 w-full ${INPUT_CLASS}`} />
              </label>
              <label className="block text-sm font-semibold text-on-surface">
                Dãy
                <input value={placeSegment} onChange={(event) => setPlaceSegment(event.target.value)} placeholder="C-1" className={`mt-1 w-full ${INPUT_CLASS}`} />
              </label>
              <label className="block text-sm font-semibold text-on-surface">
                Loại quầy
                <select value={placeType} onChange={(event) => setPlaceType(event.target.value as CheckInCounterType)} className={`mt-1 w-full ${INPUT_CLASS}`}>
                  {Object.entries(TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            </div>
            <p className="text-xs text-on-surface-variant">Quầy chưa có trong danh sách sẽ được tạo. Quầy đã có trong bố trí sẽ chuyển sang cụm, dãy, loại mới.</p>
            <button
              type="button"
              className={BUTTON_CLASS}
              disabled={!placeCounters.trim()}
              onClick={() => {
                applyLayoutChange(
                  (current, now, makeId) => placeCountersInCheckInLayout(current, selected.id, {
                    counters: placeCounters,
                    groupName: placeGroup,
                    bhs: placeBhs,
                    segment: placeSegment,
                    counterType: placeType,
                  }, now, makeId),
                  `Đã xếp quầy ${placeCounters} vào ${selected.name} (chưa lưu)`
                );
                setPlaceCounters('');
              }}
            >
              <span className="material-symbols-outlined text-[18px]">playlist_add</span>
              Xếp quầy
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-surface-variant bg-surface-container-lowest shadow-sm">
          <div className="border-b border-surface-variant px-4 py-3">
            <h2 className="font-title-md text-title-md text-on-surface">Cụm quầy / BHS</h2>
          </div>
          <div className="divide-y divide-surface-variant">
            {groupSections.map(({ group, members }) => (group || members.length > 0) && (
              <div key={group?.id ?? 'ungrouped'} className="space-y-3 p-4">
                {group ? (
                  <div className="grid gap-3 lg:grid-cols-[1fr_160px_110px_56px]">
                    <input
                      value={group.name}
                      aria-label={`Tên cụm ${group.name}`}
                      onChange={(event) => applyLayoutChange((current, now) => updateCheckInLayoutGroup(current, selected.id, group.id, { name: event.target.value }, now), 'Đã đổi cụm quầy (chưa lưu)')}
                      className={INPUT_CLASS}
                    />
                    <input
                      value={group.bhs}
                      aria-label={`BHS của ${group.name}`}
                      onChange={(event) => applyLayoutChange((current, now) => updateCheckInLayoutGroup(current, selected.id, group.id, { bhs: event.target.value }, now), 'Đã đổi BHS (chưa lưu)')}
                      className={INPUT_CLASS}
                    />
                    <input
                      value={String(group.sortOrder)}
                      inputMode="numeric"
                      aria-label={`Thứ tự ${group.name}`}
                      onChange={(event) => applyLayoutChange((current, now) => updateCheckInLayoutGroup(current, selected.id, group.id, { sortOrder: Number(event.target.value) }, now), 'Đã đổi cụm quầy (chưa lưu)')}
                      className={INPUT_CLASS}
                    />
                    <DeleteIconButton
                      label={`Xóa cụm ${group.name}`}
                      onClick={() => applyLayoutChange((current, now) => deleteCheckInLayoutGroup(current, selected.id, group.id, now), 'Đã xóa cụm quầy (chưa lưu)')}
                    />
                  </div>
                ) : (
                  <div className="text-sm font-semibold text-on-surface-variant">Không thuộc cụm</div>
                )}
                <div className="flex flex-wrap gap-2">
                  {members.map((member) => (
                    <span key={member.counterId} className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-sm ${member.counterType === 'traditional' ? 'border border-outline-variant' : CHECKIN_COUNTER_TYPE_STYLES[member.counterType].badgeClass}`}>
                      <span className="font-semibold">{counterLabels.get(member.counterId) ?? member.counterId}</span>
                      {member.segment && <span className="text-xs text-on-surface-variant">{member.segment}</span>}
                      {member.counterType !== 'traditional' && <span className="text-[10px] font-bold">{CHECKIN_COUNTER_TYPE_STYLES[member.counterType].shortLabel}</span>}
                      <button
                        type="button"
                        aria-label={`Bỏ quầy ${counterLabels.get(member.counterId) ?? member.counterId} khỏi bố trí`}
                        className="material-symbols-outlined text-[14px] text-on-surface-variant hover:text-error"
                        onClick={() => applyLayoutChange((current, now) => removeCountersFromCheckInLayout(current, selected.id, [member.counterId], now), 'Đã bỏ quầy khỏi bố trí (chưa lưu)')}
                      >
                        close
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {layouts.length > 1 && (
        <div className="rounded-lg border border-surface-variant bg-surface-container-lowest shadow-sm">
          <div className="flex flex-wrap items-center gap-3 border-b border-surface-variant px-4 py-3">
            <h2 className="font-title-md text-title-md text-on-surface">So sánh với</h2>
            <select value={compareId} onChange={(event) => setCompareId(event.target.value)} aria-label="Bố trí so sánh" className={INPUT_CLASS}>
              <option value="">Chọn bố trí</option>
              {layouts.filter((layout) => layout.id !== selected.id).map((layout) => (
                <option key={layout.id} value={layout.id}>{layout.name} ({formatEffectiveFrom(layout)})</option>
              ))}
            </select>
            {compareId && <span className="text-sm text-on-surface-variant">{differences.length} quầy khác nhau</span>}
          </div>
          {compareId && differences.length > 0 && (
            <div className="max-h-96 overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-surface-container text-left text-xs uppercase text-on-surface-variant">
                  <tr><th className="px-4 py-2">Quầy</th><th className="px-4 py-2">Bố trí so sánh</th><th className="px-4 py-2">{selected.name}</th></tr>
                </thead>
                <tbody className="divide-y divide-surface-variant">
                  {differences.map((difference) => (
                    <tr key={difference.counterId}>
                      <td className="px-4 py-2 font-semibold">{difference.label}</td>
                      <td className="px-4 py-2">{difference.left ?? <span className="text-on-surface-variant">Không có</span>}</td>
                      <td className="px-4 py-2">{difference.right ?? <span className="text-on-surface-variant">Không có</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
