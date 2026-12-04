'use client';

import type { Dispatch, SetStateAction } from 'react';
import type { CheckInCounterResource, OperationalSettings } from '@/lib/types';
import CheckInLayoutsPanel, { type CheckInLayoutUpdate } from './CheckInLayoutsPanel';
import { DeleteIconButton } from './SettingsTabControls';

type CheckInCountersTabProps = {
  settings: OperationalSettings;
  checkInCounters: CheckInCounterResource[];
  counterInventoryInput: string;
  setCounterInventoryInput: Dispatch<SetStateAction<string>>;
  counterLabelDrafts: Record<string, string>;
  setCounterLabelDrafts: Dispatch<SetStateAction<Record<string, string>>>;
  addCheckInCounters: () => void;
  updateCheckInCounter: (id: string, patch: Partial<CheckInCounterResource>) => void;
  confirmCheckInCounterLabelChange: (counter: CheckInCounterResource, nextLabel: string) => Promise<void>;
  deleteCheckInCounter: (id: string) => Promise<void>;
  applyLayoutChange: (update: CheckInLayoutUpdate, status: string) => void;
  confirmLayoutChange: (title: string, message: string) => Promise<boolean>;
};

export default function CheckInCountersTab({
  settings,
  checkInCounters,
  counterInventoryInput,
  setCounterInventoryInput,
  counterLabelDrafts,
  setCounterLabelDrafts,
  addCheckInCounters,
  updateCheckInCounter,
  confirmCheckInCounterLabelChange,
  deleteCheckInCounter,
  applyLayoutChange,
  confirmLayoutChange,
}: CheckInCountersTabProps) {
  return (
    <section className="space-y-5">
      <div className="grid gap-5 xl:grid-cols-[360px_1fr]">
        <div className="rounded-lg border border-surface-variant bg-surface-container-lowest p-4 shadow-sm">
          <h2 className="font-title-md text-title-md text-on-surface">Danh sách quầy</h2>
          <div className="mt-4 space-y-3">
            <label className="block text-sm font-semibold text-on-surface">
              Thêm quầy
              <input
                value={counterInventoryInput}
                onChange={(event) => setCounterInventoryInput(event.target.value)}
                placeholder="1-54, M1-M7, Transit"
                className="mt-1 w-full rounded-lg border border-outline-variant bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none"
              />
            </label>
            <button
              type="button"
              onClick={addCheckInCounters}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-container hover:text-on-primary-container"
            >
              <span className="material-symbols-outlined text-[18px]">add</span>
              Thêm quầy
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-surface-variant bg-surface-container-lowest shadow-sm">
          <div className="border-b border-surface-variant px-4 py-3">
            <h2 className="font-title-md text-title-md text-on-surface">Quầy làm thủ tục</h2>
          </div>
          <div className="hidden grid-cols-[1fr_110px_120px_56px] gap-3 border-b border-surface-variant bg-surface-container px-4 py-2 text-xs font-semibold uppercase tracking-[0.08em] text-on-surface-variant lg:grid">
            <span>Quầy</span>
            <span>Thứ tự</span>
            <span>Trạng thái</span>
            <span>Thao tác</span>
          </div>
          {checkInCounters.length === 0 ? (
            <div className="px-4 py-10 text-center text-sm text-on-surface-variant">Chưa có quầy làm thủ tục</div>
          ) : (
            <div className="divide-y divide-surface-variant">
              {checkInCounters.map((counter) => (
                <div key={counter.id} className="grid gap-3 p-4 lg:grid-cols-[1fr_110px_120px_56px]">
                  <input
                    value={counterLabelDrafts[counter.id] ?? counter.label}
                    onChange={(event) => setCounterLabelDrafts((current) => ({ ...current, [counter.id]: event.target.value }))}
                    onBlur={(event) => void confirmCheckInCounterLabelChange(counter, event.target.value)}
                    aria-label={`Tên quầy ${counter.label}`}
                    className="rounded-lg border border-outline-variant bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none"
                  />
                  <input
                    value={String(counter.sortOrder)}
                    onChange={(event) => updateCheckInCounter(counter.id, { sortOrder: Number(event.target.value) })}
                    inputMode="numeric"
                    aria-label={`Thứ tự quầy ${counter.label}`}
                    className="rounded-lg border border-outline-variant bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none"
                  />
                  <label className="inline-flex items-center gap-2 rounded-lg border border-outline-variant px-3 py-2 text-sm">
                    <input
                      type="checkbox"
                      checked={counter.enabled}
                      onChange={(event) => updateCheckInCounter(counter.id, { enabled: event.target.checked })}
                    />
                    Đang bật
                  </label>
                  <DeleteIconButton label={`Xóa quầy ${counter.label}`} onClick={() => void deleteCheckInCounter(counter.id)} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <CheckInLayoutsPanel settings={settings} applyLayoutChange={applyLayoutChange} confirmLayoutChange={confirmLayoutChange} />
    </section>
  );
}
