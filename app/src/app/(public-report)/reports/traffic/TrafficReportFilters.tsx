'use client';

import { useRef, useState, type FormEvent } from 'react';
import { cn } from '@/lib/cn';
import {
  getTrafficReportPresetRange,
  type NormalizedTrafficReportFilter,
  type TrafficComparison,
  type TrafficDatePreset,
  type TrafficReportFilter,
} from '@/lib/trafficReportContract';
import { TrafficReportMultiSelect } from './TrafficReportMultiSelect';

const dateFormat = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
const numberFormat = new Intl.NumberFormat('vi-VN');

function formatDate(value: string | null): string {
  if (!value) return '—';
  return dateFormat.format(new Date(`${value}T12:00:00+07:00`));
}

function FilterIcon() {
  return (
    <svg aria-hidden="true" className="size-4" viewBox="0 0 24 24" fill="none">
      <path d="M4 6h16M7 12h10M10 18h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg aria-hidden="true" className="size-5" viewBox="0 0 24 24" fill="none">
      <path d="m6 6 12 12M18 6 6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

const comparisonLabels: Record<TrafficComparison, string> = {
  previous: 'Kỳ trước liền kề',
  year_ago: 'Cùng kỳ năm trước',
  none: 'Không so sánh',
};

export function TrafficReportFilters({
  filter,
  minOpsDate,
  maxOpsDate,
  latestCompletedOpsDate,
  filterOptions,
  activePreset,
  loading,
  dayCount,
  onApply,
  onPreset,
  exportSlot,
}: {
  filter: TrafficReportFilter;
  minOpsDate: string | null;
  maxOpsDate: string | null;
  latestCompletedOpsDate: string | null;
  filterOptions: { airline: string[]; route: string[]; country: string[] };
  activePreset: TrafficDatePreset | null;
  loading: boolean;
  dayCount: number | null;
  onApply: (filter: NormalizedTrafficReportFilter) => Promise<boolean>;
  onPreset: (preset: TrafficDatePreset) => void;
  exportSlot?: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<TrafficReportFilter>(filter);
  const [submitting, setSubmitting] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);

  const activeChips: Array<{ id: string; label: string; onRemove: () => void }> = [];
  const applyPatch = (patch: Partial<NormalizedTrafficReportFilter>) => {
    if (!filter.from || !filter.to) return;
    void onApply({
      from: filter.from,
      to: filter.to,
      type: 'all',
      airline: filter.airline,
      route: filter.route,
      country: filter.country,
      comp: filter.comp,
      tz: filter.tz,
      ...patch,
    });
  };

  for (const airline of filter.airline) {
    activeChips.push({
      id: `airline:${airline}`,
      label: `Hãng: ${airline}`,
      onRemove: () => applyPatch({ airline: filter.airline.filter((item) => item !== airline) }),
    });
  }
  for (const route of filter.route) {
    activeChips.push({
      id: `route:${route}`,
      label: `Chặng: ${route}`,
      onRemove: () => applyPatch({ route: filter.route.filter((item) => item !== route) }),
    });
  }
  for (const country of filter.country) {
    activeChips.push({
      id: `country:${country}`,
      label: `Quốc gia: ${country}`,
      onRemove: () => applyPatch({ country: filter.country.filter((item) => item !== country) }),
    });
  }
  if (filter.tz !== 'local') {
    activeChips.push({
      id: 'tz:utc',
      label: 'Múi giờ: UTC',
      onRemove: () => applyPatch({ tz: 'local' }),
    });
  }
  if (filter.comp !== 'previous') {
    activeChips.push({
      id: `comp:${filter.comp}`,
      label: `So sánh: ${comparisonLabels[filter.comp]}`,
      onRemove: () => applyPatch({ comp: 'previous' }),
    });
  }

  const activeDimensionCount = filter.airline.length + filter.route.length + filter.country.length + (filter.tz !== 'local' ? 1 : 0);

  const open = () => {
    setDraft({ ...filter, airline: [...filter.airline], route: [...filter.route], country: [...filter.country] });
    setFieldError(null);
    dialogRef.current?.showModal();
  };

  const close = () => {
    setDraft({ ...filter, airline: [...filter.airline], route: [...filter.route], country: [...filter.country] });
    setFieldError(null);
    dialogRef.current?.close();
  };

  const resetDraft = () => {
    const range = minOpsDate && latestCompletedOpsDate
      ? getTrafficReportPresetRange('ytd', minOpsDate, latestCompletedOpsDate)
      : { from: filter.from, to: filter.to };
    setDraft({ ...filter, ...range, type: 'all', airline: [], route: [], country: [], comp: 'previous', tz: 'local' });
    setFieldError(null);
  };

  const clearAllFilters = () => {
    if (!filter.from || !filter.to) return;
    void onApply({
      from: filter.from,
      to: filter.to,
      type: 'all',
      airline: [],
      route: [],
      country: [],
      comp: 'previous',
      tz: 'local',
    });
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.from || !draft.to || draft.from > draft.to) {
      setFieldError('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.');
      return;
    }
    if (minOpsDate && maxOpsDate && (draft.from < minOpsDate || draft.to > maxOpsDate)) {
      setFieldError(`Chọn ngày trong phạm vi ${formatDate(minOpsDate)}–${formatDate(maxOpsDate)}.`);
      return;
    }
    if (draft.airline.length > 24 || draft.route.length > 24 || draft.country.length > 24) {
      setFieldError('Mỗi bộ lọc danh sách tối đa 24 giá trị.');
      return;
    }
    setSubmitting(true);
    setFieldError(null);
    const applied = await onApply({
      from: draft.from,
      to: draft.to,
      type: 'all',
      airline: draft.airline,
      route: draft.route,
      country: draft.country,
      comp: draft.comp,
      tz: draft.tz,
    });
    setSubmitting(false);
    if (applied) dialogRef.current?.close();
  };

  return (
    <div className="sticky top-0 z-30 border-b border-[#d7e0e8] bg-white/95 backdrop-blur-sm" data-report-sticky-bar>
      <div className="mx-auto max-w-[1440px] px-4 py-2 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-bold text-[#1a1c1f] tabular-nums">
              {filter.from && filter.to ? `${formatDate(filter.from)} – ${formatDate(filter.to)}` : 'Đang xác định kỳ báo cáo…'}
            </span>
            {dayCount != null ? (
              <span className="shrink-0 rounded-full bg-[#eeedf2] px-2 py-0.5 text-xs font-semibold text-[#43474f] tabular-nums">
                {numberFormat.format(dayCount)} ngày
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {minOpsDate && latestCompletedOpsDate ? (
              <fieldset className="hidden items-center rounded-lg border border-[#d7e0e8] bg-[#f4f3f8] p-0.5 lg:flex">
                <legend className="sr-only">Khoảng ngày nhanh</legend>
                {([['7d', '7 ngày'], ['30d', '30 ngày'], ['ytd', 'YTD']] as const).map(([preset, label]) => (
                  <button
                    key={preset}
                    className={cn(
                      'report-focus min-h-8 rounded-md px-3 text-xs font-bold transition',
                      activePreset === preset
                        ? 'bg-[#0e3b69] text-white shadow-xs'
                        : 'text-[#43474f] hover:bg-white hover:text-[#0e3b69]',
                    )}
                    type="button"
                    aria-pressed={activePreset === preset}
                    disabled={loading}
                    onClick={() => onPreset(preset)}
                  >
                    {label}
                  </button>
                ))}
              </fieldset>
            ) : null}

            <label className="hidden items-center gap-1.5 text-xs font-semibold text-[#43474f] xl:flex">
              <span className="sr-only">Kỳ so sánh</span>
              <select
                aria-label="Kỳ so sánh"
                className="report-focus min-h-9 rounded-lg border border-[#d7e0e8] bg-white px-2.5 text-xs font-semibold text-[#1a1c1f]"
                value={filter.comp}
                disabled={loading || !filter.from || !filter.to}
                onChange={(event) => applyPatch({ comp: event.target.value as TrafficComparison })}
              >
                <option value="previous">So với kỳ trước</option>
                <option value="year_ago">So với cùng kỳ năm trước</option>
                <option value="none">Không so sánh</option>
              </select>
            </label>

            <button
              className="report-focus inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#0e3b69] bg-white px-3 text-xs font-bold text-[#0e3b69] transition hover:bg-[#d4e3ff]/40 sm:text-sm"
              type="button"
              onClick={open}
            >
              <FilterIcon />
              <span>Bộ lọc</span>
              {activeDimensionCount > 0 ? (
                <span
                  className="inline-flex size-5 items-center justify-center rounded-full bg-[#0e3b69] text-[11px] font-bold text-white"
                  aria-label={`${activeDimensionCount} lựa chọn đang áp dụng`}
                >
                  {activeDimensionCount}
                </span>
              ) : null}
            </button>

            {exportSlot ? <div className="hidden sm:block">{exportSlot}</div> : null}
          </div>
        </div>

        {activeChips.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#eeedf2] pt-2" aria-label="Điều kiện lọc đang áp dụng">
            {activeChips.map((chip) => (
              <span
                key={chip.id}
                className="inline-flex items-center gap-1 rounded-full border border-[#d4e3ff] bg-[#f4f3f8] py-0.5 pl-2.5 pr-1 text-xs font-semibold text-[#0e3b69]"
              >
                <span>{chip.label}</span>
                <button
                  type="button"
                  disabled={loading}
                  aria-label={`Bỏ điều kiện ${chip.label}`}
                  onClick={chip.onRemove}
                  className="report-focus inline-flex size-5 items-center justify-center rounded-full text-[#43474f] hover:bg-[#d4e3ff] hover:text-[#0e3b69]"
                >
                  ×
                </button>
              </span>
            ))}
            <button
              type="button"
              disabled={loading}
              onClick={clearAllFilters}
              className="report-focus ml-1 rounded px-2 py-0.5 text-xs font-semibold text-[#526274] underline-offset-2 hover:text-[#0e3b69] hover:underline"
            >
              Đặt lại
            </button>
          </div>
        ) : null}
      </div>

      <dialog
        ref={dialogRef}
        className="report-filter-dialog m-0 max-h-[85dvh] w-full max-w-none overflow-hidden rounded-t-2xl bg-white p-0 text-[#1a1c1f] shadow-xl md:m-auto md:max-h-[86dvh] md:max-w-3xl md:rounded-2xl"
        aria-labelledby="traffic-filter-title"
        onCancel={(event) => { event.preventDefault(); close(); }}
      >
        <form className="flex max-h-[85dvh] flex-col md:max-h-[86dvh]" onSubmit={submit}>
          <header className="flex min-h-14 items-center justify-between border-b border-[#d7e0e8] px-4 sm:px-6">
            <div>
              <h2 id="traffic-filter-title" className="text-balance text-base font-bold text-[#1a1c1f]">Bộ lọc báo cáo</h2>
              <p className="text-xs text-[#526274]">Chọn phạm vi thời gian, hãng, chặng, quốc gia rồi nhấn Áp dụng.</p>
            </div>
            <button className="report-focus flex size-10 items-center justify-center rounded-lg text-[#526274] hover:bg-[#f4f3f8]" type="button" aria-label="Đóng bộ lọc" onClick={close}>
              <CloseIcon />
            </button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
            {minOpsDate && latestCompletedOpsDate ? (
              <fieldset>
                <legend className="text-xs font-bold uppercase tracking-wider text-[#526274]">Khoảng ngày nhanh</legend>
                <div className="mt-2 flex flex-wrap gap-2">
                  {([['7d', '7 ngày'], ['30d', '30 ngày'], ['ytd', 'Đầu năm đến nay']] as const).map(([preset, label]) => (
                    <button
                      key={preset}
                      className="report-focus min-h-10 rounded-lg border border-[#d7e0e8] bg-white px-3 text-sm font-semibold text-[#0e3b69] hover:border-[#0e3b69] hover:bg-[#f4f3f8]"
                      type="button"
                      onClick={() => {
                        const range = getTrafficReportPresetRange(preset, minOpsDate, latestCompletedOpsDate);
                        setDraft((current) => ({ ...current, ...range }));
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </fieldset>
            ) : null}

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-semibold text-[#43474f]">
                Từ ngày
                <input
                  className="report-focus mt-1.5 min-h-11 w-full rounded-lg border border-[#c3c6d0] px-3 text-base text-[#1a1c1f]"
                  type="date"
                  value={draft.from ?? ''}
                  min={minOpsDate ?? undefined}
                  max={maxOpsDate ?? undefined}
                  onChange={(event) => setDraft((current) => ({ ...current, from: event.target.value }))}
                  required
                />
              </label>
              <label className="text-sm font-semibold text-[#43474f]">
                Đến ngày
                <input
                  className="report-focus mt-1.5 min-h-11 w-full rounded-lg border border-[#c3c6d0] px-3 text-base text-[#1a1c1f]"
                  type="date"
                  value={draft.to ?? ''}
                  min={minOpsDate ?? undefined}
                  max={maxOpsDate ?? undefined}
                  onChange={(event) => setDraft((current) => ({ ...current, to: event.target.value }))}
                  required
                />
              </label>
            </div>
            {fieldError ? <p className="mt-2 text-sm font-semibold text-rose-800" role="alert">{fieldError}</p> : null}
            {minOpsDate && maxOpsDate ? (
              <p className="mt-1.5 text-xs text-[#526274]">Dữ liệu có thể chọn: {formatDate(minOpsDate)} – {formatDate(maxOpsDate)}.</p>
            ) : null}

            <div className="mt-5 grid gap-4 md:grid-cols-2">
              <TrafficReportMultiSelect name="airline" label="Hãng hàng không" options={filterOptions.airline} values={draft.airline} placeholder="Tất cả hãng" onChange={(airline) => setDraft((current) => ({ ...current, airline }))} />
              <TrafficReportMultiSelect name="route" label="Chặng bay" options={filterOptions.route} values={draft.route} placeholder="Tất cả chặng bay" onChange={(route) => setDraft((current) => ({ ...current, route }))} />
              <TrafficReportMultiSelect name="country" label="Quốc gia" options={filterOptions.country} values={draft.country} placeholder="Tất cả quốc gia" onChange={(country) => setDraft((current) => ({ ...current, country }))} />
              <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-1">
                <label className="text-sm font-semibold text-[#43474f]">
                  So sánh
                  <select
                    className="report-focus mt-1.5 min-h-11 w-full rounded-lg border border-[#c3c6d0] bg-white px-3 text-base text-[#1a1c1f]"
                    value={draft.comp}
                    onChange={(event) => setDraft((current) => ({ ...current, comp: event.target.value as TrafficComparison }))}
                  >
                    <option value="previous">Kỳ trước liền kề</option>
                    <option value="year_ago">Cùng kỳ năm trước</option>
                    <option value="none">Không so sánh</option>
                  </select>
                </label>
                <label className="text-sm font-semibold text-[#43474f]">
                  Múi giờ giờ cao điểm
                  <select
                    className="report-focus mt-1.5 min-h-11 w-full rounded-lg border border-[#c3c6d0] bg-white px-3 text-base text-[#1a1c1f]"
                    value={draft.tz}
                    onChange={(event) => setDraft((current) => ({ ...current, tz: event.target.value as 'local' | 'utc' }))}
                  >
                    <option value="local">Giờ Việt Nam (05:00–04:59)</option>
                    <option value="utc">UTC (00:00–23:59)</option>
                  </select>
                </label>
              </div>
            </div>
          </div>

          <footer className="flex items-center justify-between gap-3 border-t border-[#d7e0e8] bg-white px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
            <button className="report-focus min-h-10 rounded-lg px-3 text-sm font-semibold text-[#43474f] hover:bg-[#f4f3f8]" type="button" onClick={resetDraft}>Đặt lại</button>
            <button className="report-focus min-h-10 rounded-lg bg-[#0e3b69] px-5 text-sm font-bold text-white hover:bg-[#081322] disabled:cursor-not-allowed disabled:opacity-50" type="submit" disabled={submitting}>
              {submitting ? 'Đang áp dụng…' : 'Áp dụng'}
            </button>
          </footer>
        </form>
      </dialog>
    </div>
  );
}
