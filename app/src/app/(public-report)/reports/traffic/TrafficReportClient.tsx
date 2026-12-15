'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useSearchParams } from 'next/navigation';
import { cn } from '@/lib/cn';
import {
  buildOverviewUrl,
  detectTrafficReportDatePreset,
  getLatestCompletedOpsDate,
  getTrafficReportPresetRange,
  isTrafficReportBundle,
  parseTrafficReportPageState,
  toTrafficReportPageSearchParams,
  toTrafficReportSearchParams,
  type NormalizedTrafficReportFilter,
  type TrafficRegularFlight,
  type TrafficDatePreset,
  type TrafficReportBundle,
  type TrafficReportPageState,
  type TrafficReportTab,
} from '@/lib/trafficReportContract';
import { getAverageFlightsPerSelectedDay } from '@/lib/trafficReportOperationalHours';
import {
  fetchTrafficReportV2SummaryBundle,
  fetchTrafficReportV2Version,
  toTrafficReportPresentationBundle,
  TrafficReportRequestError,
  TrafficReportSyncingError,
} from '@/lib/trafficReportDataAdapter';
import type { TrafficV2Bundle } from '@/lib/trafficReportV2Contract';
import { formatUiError } from '@/lib/uiDisplayText';
import { DayOfWeekChart, FleetMixChart, FlightCategoryChart, PeakHourChart } from './TrafficReportAdvancedCharts';
import { TrafficReportDimensionSection } from './TrafficReportDimensionSection';
import { TrafficReportFilters } from './TrafficReportFilters';
import { TrafficReportTrend } from './TrafficReportTrend';
import { TrafficWorkbookExportDialog } from './TrafficWorkbookExportDialog';

const numberFormat = new Intl.NumberFormat('vi-VN');
const percentFormat = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 });
const dateFormat = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
const vnDateTimeFormat = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  hour: '2-digit',
  minute: '2-digit',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const TRAFFIC_REPORT_V2_ENABLED = process.env.NEXT_PUBLIC_TRAFFIC_REPORT_V2_ENABLED === '1';
const workbookExportEnabled = process.env.NEXT_PUBLIC_TRAFFIC_WORKBOOK_EXPORT_ENABLED === 'true';

const REPORT_TABS: ReadonlyArray<{ id: TrafficReportTab; label: string }> = [
  { id: 'overview', label: 'Tổng quan' },
  { id: 'trend', label: 'Xu hướng' },
  { id: 'market', label: 'Thị trường' },
  { id: 'airline', label: 'Hãng bay' },
  { id: 'peak-hour', label: 'Giờ cao điểm' },
  { id: 'fleet', label: 'Tàu bay' },
  { id: 'details', label: 'Chi tiết' },
];

function formatNumber(value: number | null | undefined): string {
  return Number.isFinite(value) ? numberFormat.format(value as number) : '—';
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return dateFormat.format(new Date(`${value}T12:00:00+07:00`));
}

function formatVnDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return '—';
  return vnDateTimeFormat.format(instant);
}

function nextIsoDate(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

type ComparisonDelta = number | 'new' | null;

function comparisonDelta(current: number | null, previous: number | null, available: boolean): ComparisonDelta {
  if (!available || current == null || previous == null) return null;
  if (previous === 0) {
    if (current > 0) return 'new';
    if (current === 0) return 0;
    return null;
  }
  return ((current - previous) / previous) * 100;
}

function DeltaPill({
  value,
  label,
  absDelta,
  isDropped,
}: {
  value: ComparisonDelta;
  label: string;
  absDelta?: number | null;
  isDropped?: boolean;
}) {
  if (value == null) return null;
  if (value === 'new') {
    return (
      <span className="inline-flex min-h-6 max-w-full items-center rounded-full bg-emerald-50 px-2 text-xs font-semibold text-emerald-800">
        {label ? `Mới · ${label}` : 'Mới'}
      </span>
    );
  }
  const isZero = value === 0;
  const colorClass = isZero
    ? 'bg-slate-100 text-slate-700'
    : value > 0
      ? 'bg-emerald-50 text-emerald-800'
      : 'bg-rose-50 text-rose-800';
  const prefix = isZero ? '' : value > 0 ? '+' : '';
  const formattedPct = `${prefix}${percentFormat.format(value)}%`;
  const absPart = absDelta != null && Number.isFinite(absDelta)
    ? `${absDelta > 0 ? '+' : ''}${formatNumber(absDelta)}`
    : null;
  const formatted = absPart
    ? `${absPart} (${formattedPct}${isDropped ? ' · Ngừng' : ''})`
    : formattedPct;
  return (
    <span className={cn('inline-flex min-h-6 max-w-full items-center rounded-full px-2 text-xs font-semibold', colorClass)}>
      {formatted}
    </span>
  );
}

function SingleKpiCard({
  label,
  value,
  unit,
  delta,
  absDelta,
  isDropped,
  comparisonLabel,
  subline,
  accentClass,
}: {
  label: string;
  value: number | null;
  unit?: string;
  delta: ComparisonDelta;
  absDelta?: number | null;
  isDropped?: boolean;
  comparisonLabel: string;
  subline?: React.ReactNode;
  accentClass?: string;
}) {
  return (
    <article
      className={cn(
        'report-card flex min-w-0 flex-col justify-between rounded-xl border border-[#d7e0e8] bg-white p-4 shadow-xs',
        accentClass,
      )}
      aria-label={`${label}: ${formatNumber(value)}`}
    >
      <div>
        <p className="text-xs font-bold uppercase tracking-wider text-[#526274]">{label}</p>
        <div className="mt-1.5 flex items-baseline gap-1.5">
          <p className="text-2xl font-bold tracking-tight text-[#1a1c1f] tabular-nums sm:text-3xl">{formatNumber(value)}</p>
          {unit ? <span className="text-xs font-medium text-[#526274]">{unit}</span> : null}
        </div>
        {delta != null ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <DeltaPill value={delta} label={comparisonLabel} absDelta={absDelta} isDropped={isDropped} />
            <span className="text-[11px] text-[#526274]">so với {comparisonLabel}</span>
          </div>
        ) : null}
      </div>
      {subline ? (
        <div className="mt-3 border-t border-[#eeedf2] pt-2.5 text-xs leading-5 text-[#43474f]">{subline}</div>
      ) : null}
    </article>
  );
}

function buildInsights(bundle: TrafficReportBundle): {
  peakDayNote: string | null;
  arrivalPeakNote: string | null;
  departurePeakNote: string | null;
  topAirlineNote: string | null;
} {
  const topAirline = bundle.breakdowns.airline.find((row) => !row.suppressed && row.label !== 'Khác');
  const arrivalPeak = bundle.breakdowns.peak_hour.reduce<(typeof bundle.breakdowns.peak_hour)[number] | null>((peak, row) => row.arrivals != null && (!peak || row.arrivals > (peak.arrivals ?? -1)) ? row : peak, null);
  const departurePeak = bundle.breakdowns.peak_hour.reduce<(typeof bundle.breakdowns.peak_hour)[number] | null>((peak, row) => row.departures != null && (!peak || row.departures > (peak.departures ?? -1)) ? row : peak, null);
  const averagePeakArrivals = getAverageFlightsPerSelectedDay(arrivalPeak?.arrivals ?? null, bundle.metadata.day_count);
  const averagePeakDepartures = getAverageFlightsPerSelectedDay(departurePeak?.departures ?? null, bundle.metadata.day_count);
  const peakDayNote = bundle.kpis.peak_day.ops_date && bundle.kpis.peak_day.flights != null
    ? `Cao điểm ${formatDate(bundle.kpis.peak_day.ops_date)} (${formatNumber(bundle.kpis.peak_day.flights)} chuyến)`
    : null;
  const arrivalPeakNote = arrivalPeak && averagePeakArrivals != null
    ? `Cao điểm ${arrivalPeak.hour_bucket} · TB ${numberFormat.format(Math.round(averagePeakArrivals))} chuyến/ngày`
    : null;
  const departurePeakNote = departurePeak && averagePeakDepartures != null
    ? `Cao điểm ${departurePeak.hour_bucket} · TB ${numberFormat.format(Math.round(averagePeakDepartures))} chuyến/ngày`
    : null;
  const topAirlineNote = topAirline?.flights != null
    ? `${topAirline.label} dẫn đầu với ${formatNumber(topAirline.flights)} chuyến.`
    : null;
  return { peakDayNote, arrivalPeakNote, departurePeakNote, topAirlineNote };
}

function LoadingSkeleton() {
  return (
    <div className="space-y-6" role="status">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="h-36 animate-pulse rounded-xl bg-slate-200" />
        ))}
      </div>
      <div className="h-11 animate-pulse rounded-xl bg-slate-200" />
      <div className="h-80 animate-pulse rounded-xl bg-slate-200" />
      <span className="sr-only">Đang tải báo cáo</span>
    </div>
  );
}

export default function TrafficReportClient() {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const [v2Bundle, setV2Bundle] = useState<TrafficV2Bundle | null>(null);
  const [bundle, setBundle] = useState<TrafficReportBundle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [retryCountdown, setRetryCountdown] = useState<number | null>(null);
  const [regularCache, setRegularCache] = useState<Record<string, { arrivals: TrafficRegularFlight[]; departures: TrafficRegularFlight[] }>>({});
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [newDataAvailable, setNewDataAvailable] = useState(false);
  const [headerSlotEl, setHeaderSlotEl] = useState<HTMLElement | null>(null);

  const controllerRef = useRef<AbortController | null>(null);
  const lastSuccessfulQueryRef = useRef<string | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const countdownIntervalRef = useRef<number | null>(null);
  const busyRetryCountRef = useRef(0);
  const syncRetryCountRef = useRef(0);
  const lastVersionCheckRef = useRef(0);
  const reloadInFlightRef = useRef(false);
  const tabButtonRefs = useRef<Record<TrafficReportTab, HTMLButtonElement | null>>({
    overview: null,
    trend: null,
    market: null,
    airline: null,
    'peak-hour': null,
    fleet: null,
    details: null,
  });

  useEffect(() => {
    setHeaderSlotEl(document.getElementById('report-header-meta-slot'));
  }, []);

  const parsed = useMemo(() => {
    try {
      return { state: parseTrafficReportPageState(new URLSearchParams(searchParams.toString())), error: null };
    } catch (reason) {
      return { state: null, error: formatUiError(reason, 'Bộ lọc chưa hợp lệ.') };
    }
  }, [searchParams]);

  const globalQuery = parsed.state ? toTrafficReportSearchParams(parsed.state.filter).toString() : null;
  const activeTab: TrafficReportTab = parsed.state?.tab ?? 'overview';

  const clearScheduledRetries = useCallback(() => {
    if (retryTimerRef.current) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (countdownIntervalRef.current) {
      window.clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    setRetryCountdown(null);
  }, []);

  const requestBundle = useCallback(async function requestReport(
    filter: TrafficReportPageState['filter'],
    retryKind: 'none' | 'sync' | 'busy' = 'none',
  ): Promise<TrafficReportBundle | null> {
    controllerRef.current?.abort();
    clearScheduledRetries();
    if (retryKind === 'none') {
      syncRetryCountRef.current = 0;
      busyRetryCountRef.current = 0;
      setSyncing(false);
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError(null);
    setErrorCode(null);
    try {
      let nextV2: TrafficV2Bundle | null = null;
      let payload: TrafficReportBundle;
      if (TRAFFIC_REPORT_V2_ENABLED) {
        nextV2 = await fetchTrafficReportV2SummaryBundle(filter, { signal: controller.signal });
        payload = toTrafficReportPresentationBundle(nextV2);
      } else {
        const response = await fetch(buildOverviewUrl(filter), {
          method: 'GET',
          credentials: 'omit',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        const result: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const message = result && typeof result === 'object' && 'error' in result
            ? String((result as { error: unknown }).error)
            : 'Báo cáo tạm thời chưa thể cập nhật.';
          throw new Error(message);
        }
        if (!isTrafficReportBundle(result)) throw new Error('Dữ liệu báo cáo chưa sẵn sàng.');
        payload = result;
      }
      if (controller.signal.aborted) return null;
      setV2Bundle(nextV2);
      setRegularCache({});
      setBundle(payload);
      setSyncing(false);
      setNewDataAvailable(false);
      syncRetryCountRef.current = 0;
      busyRetryCountRef.current = 0;
      lastSuccessfulQueryRef.current = toTrafficReportSearchParams(payload.metadata.normalized_filter).toString();
      return payload;
    } catch (reason) {
      if (controller.signal.aborted) return null;

      if (reason instanceof TrafficReportRequestError && reason.status === 304) {
        setSyncing(false);
        return bundle;
      }

      const isSyncingError = reason instanceof TrafficReportSyncingError
        || (reason instanceof Error && /REPORT_SYNCING|STALE_OPERATIONAL_PROJECTION/i.test(reason.message));
      if (isSyncingError && syncRetryCountRef.current < 3 && !document.hidden) {
        syncRetryCountRef.current += 1;
        setSyncing(true);
        retryTimerRef.current = window.setTimeout(() => {
          if (!document.hidden) void requestReport(filter, 'sync');
        }, 1500);
        return null;
      }

      if (reason instanceof TrafficReportRequestError && reason.status === 503 && reason.errorCode === 'REPORT_BACKEND_BUSY') {
        if (busyRetryCountRef.current < 2 && !document.hidden) {
          busyRetryCountRef.current += 1;
          const baseSeconds = Math.max(1, reason.retryAfterSeconds ?? 5);
          const jitterMs = Math.floor(Math.random() * 900);
          const delayMs = baseSeconds * 1000 + jitterMs;
          let remaining = Math.ceil(delayMs / 1000);
          setRetryCountdown(remaining);
          setErrorCode('REPORT_BACKEND_BUSY');
          setError(formatUiError(reason, 'Hệ thống dữ liệu đang bận.'));
          countdownIntervalRef.current = window.setInterval(() => {
            remaining = Math.max(0, remaining - 1);
            setRetryCountdown(remaining);
          }, 1000);
          retryTimerRef.current = window.setTimeout(() => {
            clearScheduledRetries();
            if (!document.hidden) void requestReport(filter, 'busy');
          }, delayMs);
          return null;
        }
      }

      if (reason instanceof TrafficReportRequestError && reason.status === 429) {
        const waitSec = reason.retryAfterSeconds;
        setErrorCode('RATE_LIMITED');
        setError(waitSec != null
          ? `Bạn đang gửi yêu cầu quá nhanh. Vui lòng chờ khoảng ${waitSec} giây rồi thử lại.`
          : 'Bạn đang gửi yêu cầu quá nhanh. Vui lòng chờ ít giây rồi thử lại.');
        setSyncing(false);
        return null;
      }

      if (reason instanceof TrafficReportRequestError && reason.status === 400) {
        setErrorCode('INVALID_REPORT_FILTER');
        setError(formatUiError(reason, 'Bộ lọc báo cáo chưa hợp lệ. Vui lòng điều chỉnh lại.'));
        setSyncing(false);
        return null;
      }

      setSyncing(false);
      setErrorCode(reason instanceof TrafficReportRequestError ? (reason.errorCode ?? null) : null);
      setError(formatUiError(reason, 'Không thể tải báo cáo.'));
      return null;
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [bundle, clearScheduledRetries]);

  useEffect(() => {
    if (!parsed.state) {
      setLoading(false);
      return;
    }
    if (lastSuccessfulQueryRef.current === globalQuery) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void requestBundle(parsed.state!.filter).then((payload) => {
        if (!active || !payload) return;
        const canonical = toTrafficReportPageSearchParams({ ...parsed.state!, filter: payload.metadata.normalized_filter }).toString();
        if (canonical !== searchParams.toString()) {
          window.history.replaceState(null, '', `${pathname}${canonical ? `?${canonical}` : ''}`);
        }
      });
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [globalQuery, parsed.error, parsed.state, pathname, requestBundle, searchParams]);

  useEffect(() => () => {
    controllerRef.current?.abort();
    clearScheduledRetries();
  }, [clearScheduledRetries]);

  // Check /api/report/v2/version when user returns to the tab (no polling, no initial call).
  useEffect(() => {
    if (!TRAFFIC_REPORT_V2_ENABLED || !v2Bundle) return;
    const currentBusinessDate = nextIsoDate(v2Bundle.report.latestCompletedOpsDate);
    const controller = new AbortController();
    const checkVersionOnReturn = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastVersionCheckRef.current < 15_000) return;
      lastVersionCheckRef.current = now;
      void fetchTrafficReportV2Version({ signal: controller.signal })
        .then((latest) => {
          const changed = latest.source_watermark !== v2Bundle.version.sourceWatermark
            || latest.data_version !== v2Bundle.version.dataVersion
            || latest.projection_refreshed_at !== (v2Bundle.version.projectionRefreshedAt ?? null)
            || latest.source_mode !== v2Bundle.version.sourceMode
            || latest.business_date !== currentBusinessDate;
          if (changed) setNewDataAvailable(true);
        })
        .catch(() => {
          // Silent on background version check failure (including 304).
        });
    };
    document.addEventListener('visibilitychange', checkVersionOnReturn);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', checkVersionOnReturn);
    };
  }, [v2Bundle]);

  useEffect(() => {
    const bar = document.querySelector<HTMLElement>('[data-report-sticky-bar]');
    if (!bar) return;
    const updateHeight = () => {
      document.documentElement.style.setProperty('--report-filter-bar-height', `${bar.offsetHeight}px`);
    };
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(bar);
    return () => {
      observer.disconnect();
    };
  }, [bundle, error]);

  const pageState = parsed.state;
  const normalizedFilter = bundle?.metadata.normalized_filter
    ?? (pageState?.filter.from && pageState.filter.to ? pageState.filter as NormalizedTrafficReportFilter : null);

  const setUrlState = useCallback((next: TrafficReportPageState, mode: 'push' | 'replace' = 'push') => {
    const serialized = toTrafficReportPageSearchParams(next).toString();
    const url = `${pathname}${serialized ? `?${serialized}` : ''}`;
    if (mode === 'replace') window.history.replaceState(null, '', url);
    else window.history.pushState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, [pathname]);

  const applyFilter = async (nextFilter: NormalizedTrafficReportFilter): Promise<boolean> => {
    const baseState: TrafficReportPageState = pageState ?? {
      filter: nextFilter,
      tab: 'overview',
      trendType: 'all',
      marketDimension: 'route',
      marketType: 'all',
      airlineType: 'all',
    };
    const payload = await requestBundle({ ...nextFilter, type: 'all' });
    if (!payload) return false;
    setUrlState({ ...baseState, filter: payload.metadata.normalized_filter });
    return true;
  };

  const applyDatePreset = (preset: TrafficDatePreset) => {
    if (!bundle || !pageState) return;
    const latest = bundle.metadata.latest_completed_ops_date ?? getLatestCompletedOpsDate(bundle.data_as_of, bundle.metadata.max_ops_date);
    const range = getTrafficReportPresetRange(preset, bundle.metadata.min_ops_date, latest);
    void applyFilter({ ...bundle.metadata.normalized_filter, ...range, type: 'all' });
  };

  const updateViewState = (patch: Partial<Omit<TrafficReportPageState, 'filter'>>) => {
    if (!pageState || !normalizedFilter) return;
    setUrlState({ ...pageState, ...patch, filter: normalizedFilter });
  };

  const selectTab = (tab: TrafficReportTab, focusTab = false) => {
    updateViewState({ tab });
    if (focusTab) {
      window.requestAnimationFrame(() => {
        tabButtonRefs.current[tab]?.focus();
      });
    }
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % REPORT_TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + REPORT_TABS.length) % REPORT_TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = REPORT_TABS.length - 1;
    if (nextIndex !== null) {
      event.preventDefault();
      selectTab(REPORT_TABS[nextIndex].id, true);
    }
  };

  const applyTimeBasis = (tz: NormalizedTrafficReportFilter['tz']) => {
    if (!normalizedFilter || normalizedFilter.tz === tz) return;
    void applyFilter({ ...normalizedFilter, tz });
  };

  const reloadVersionedBundle = useCallback(() => {
    if (!normalizedFilter || reloadInFlightRef.current) return;
    reloadInFlightRef.current = true;
    void requestBundle(normalizedFilter).finally(() => {
      reloadInFlightRef.current = false;
    });
  }, [normalizedFilter, requestBundle]);

  const current = bundle?.kpis.current;
  const comparison = bundle?.kpis.comparison;
  const comparisonLabel = comparison?.mode === 'year_ago' ? 'cùng kỳ năm trước' : 'kỳ trước liền kề';
  const comparisonAvailable = current?.status === 'complete' && comparison?.status === 'complete';
  const insights = bundle ? buildInsights(bundle) : null;
  const currentReportedLegs = current?.reported_legs ?? bundle?.kpis.pax_coverage.reported_legs ?? null;
  const avgPaxCurrent = currentReportedLegs && currentReportedLegs > 0 && current?.reported_pax != null
    ? Math.round(current.reported_pax / currentReportedLegs)
    : null;
  const comparisonRange = comparison && normalizedFilter?.comp !== 'none' && comparison.from && comparison.to
    ? { from: comparison.from, to: comparison.to, mode: comparison.mode }
    : null;

  const fleetRows = useMemo(() => {
    if (!bundle) return [];
    const aircraftTypes = bundle.breakdowns.aircraft_type ?? [];
    return bundle.breakdowns.aircraft_group.map((group) => ({
      ...group,
      children: aircraftTypes.filter((aircraftType) => aircraftType.aircraft_group === group.label),
    }));
  }, [bundle]);

  const latestCompletedOpsDate = bundle
    ? (bundle.metadata.latest_completed_ops_date ?? getLatestCompletedOpsDate(bundle.data_as_of, bundle.metadata.max_ops_date))
    : null;
  const activeDatePreset = bundle && latestCompletedOpsDate && normalizedFilter
    ? detectTrafficReportDatePreset(normalizedFilter.from, normalizedFilter.to, bundle.metadata.min_ops_date, latestCompletedOpsDate)
    : null;

  const sourceMode = v2Bundle?.version.sourceMode ?? 'live';
  const isSnapshotFallback = sourceMode === 'snapshot-fallback';
  const refreshedAt = v2Bundle?.version.projectionRefreshedAt ?? bundle?.metadata.projection?.refreshed_at ?? null;
  const visibleError = parsed.error ?? error;
  const readVersion = bundle?.contract_version === 'traffic-report-v2' ? 'v2' as const : 'v1' as const;
  const expectedWatermark = readVersion === 'v2' && typeof bundle?.source_watermark === 'number' ? bundle.source_watermark : undefined;
  const readVersionToken = readVersion === 'v2' ? bundle?.read_version_token : undefined;

  const arrivalPct = current?.flights && current.flights > 0 && current.arrivals != null
    ? Math.round((current.arrivals / current.flights) * 100)
    : null;
  const departurePct = arrivalPct != null ? 100 - arrivalPct : null;

  const exportTrigger = bundle && normalizedFilter && workbookExportEnabled ? (
    <TrafficWorkbookExportDialog
      filter={normalizedFilter}
      minOpsDate={bundle.metadata.min_ops_date}
      maxOpsDate={bundle.metadata.max_ops_date}
      expectedWatermark={expectedWatermark}
      disabled={isSnapshotFallback}
      disabledReason="Bản lưu dự phòng chưa hỗ trợ xuất file. Vui lòng đợi hệ thống đồng bộ xong và tải lại báo cáo."
    />
  ) : null;

  const headerStatusNode = bundle ? (
    <div className="flex flex-wrap items-center gap-2">
      <span
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold',
          isSnapshotFallback
            ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-300/40'
            : 'bg-emerald-400/15 text-emerald-200 ring-1 ring-emerald-300/30',
        )}
      >
        <span className={cn('size-2 rounded-full', isSnapshotFallback ? 'bg-amber-400' : 'bg-emerald-400')} aria-hidden="true" />
        {isSnapshotFallback ? 'Bản lưu dự phòng' : 'Dữ liệu hoạt động'}
      </span>
      {refreshedAt ? (
        <span className="text-[11px] text-slate-300 tabular-nums">
          Đồng bộ {formatVnDateTime(refreshedAt)}
        </span>
      ) : null}
    </div>
  ) : null;

  return (
    <>
      {headerSlotEl && headerStatusNode ? createPortal(headerStatusNode, headerSlotEl) : null}
      <h1 className="sr-only">Báo cáo sản lượng khai thác</h1>

      <TrafficReportFilters
        filter={normalizedFilter ?? pageState?.filter ?? { from: null, to: null, type: 'all', airline: [], route: [], country: [], comp: 'previous', tz: 'local' }}
        minOpsDate={bundle?.metadata.min_ops_date ?? null}
        maxOpsDate={bundle?.metadata.max_ops_date ?? null}
        latestCompletedOpsDate={latestCompletedOpsDate}
        filterOptions={{
          airline: bundle?.metadata.filter_options.airline ?? [],
          route: bundle?.metadata.filter_options.route ?? [],
          country: bundle?.metadata.filter_options.country ?? [],
        }}
        activePreset={activeDatePreset}
        loading={loading}
        dayCount={bundle?.metadata.day_count ?? null}
        onApply={applyFilter}
        onPreset={applyDatePreset}
        exportSlot={exportTrigger}
      />

      <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        {newDataAvailable ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-300 bg-cyan-50 px-4 py-3 text-sm text-cyan-950" role="status">
            <p className="font-semibold">Có dữ liệu mới — Bấm để làm mới</p>
            <button
              type="button"
              onClick={reloadVersionedBundle}
              className="report-focus min-h-9 rounded-lg bg-[#0e3b69] px-3.5 text-xs font-bold text-white hover:bg-[#081322]"
            >
              Làm mới ngay
            </button>
          </div>
        ) : null}

        {isSnapshotFallback ? (
          <aside className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950" role="status" aria-label="Cảnh báo bản lưu dự phòng">
            <p className="font-semibold">
              Đang hiển thị bản lưu dự phòng{refreshedAt ? ` (đồng bộ lúc ${formatVnDateTime(refreshedAt)})` : ''}.
            </p>
            <p className="mt-1 text-xs text-amber-900">
              Hệ thống dữ liệu trực tuyến đang đồng bộ. Tính năng xuất file tạm khóa cho tới khi bản dữ liệu đầy đủ sẵn sàng.
            </p>
          </aside>
        ) : null}

        {syncing ? (
          <div className="flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950" role="status">
            <div className="size-4 animate-spin rounded-full border-2 border-amber-800 border-t-transparent" />
            <p className="text-sm font-semibold">Đang đồng bộ dữ liệu vận hành…</p>
          </div>
        ) : null}

        {loading && !syncing && !bundle && parsed.state ? <LoadingSkeleton /> : null}

        {loading && !syncing && bundle ? (
          <div className="rounded-xl border border-cyan-200 bg-cyan-50 px-4 py-3 text-sm font-medium text-cyan-950" role="status">
            Đang cập nhật số liệu theo bộ lọc mới…
          </div>
        ) : null}

        {visibleError ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-rose-950" role="alert">
            <p className="font-semibold">Không thể cập nhật báo cáo</p>
            <p className="mt-1 text-sm">{visibleError}</p>
            {retryCountdown != null && retryCountdown > 0 ? (
              <p className="mt-1 text-xs font-medium text-rose-800 tabular-nums">
                Tự động thử lại sau {retryCountdown} giây…
              </p>
            ) : null}
            {pageState && errorCode !== 'INVALID_REPORT_FILTER' ? (
              <button
                className="report-focus mt-3 min-h-10 rounded-lg bg-rose-800 px-4 text-sm font-bold text-white hover:bg-rose-900"
                type="button"
                onClick={() => void requestBundle(pageState.filter)}
              >
                Thử lại
              </button>
            ) : null}
          </div>
        ) : null}

        {bundle && normalizedFilter && pageState ? (
          <>
            {/* 4 Primary KPI Cards */}
            <section aria-label="Bốn chỉ số sản lượng chính">
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <SingleKpiCard
                  label="Tổng chuyến bay"
                  value={current?.flights ?? null}
                  unit="chuyến"
                  delta={comparisonDelta(current?.flights ?? null, comparison?.flights ?? null, comparisonAvailable)}
                  absDelta={comparisonAvailable && current?.flights != null && comparison?.flights != null ? current.flights - comparison.flights : null}
                  isDropped={comparisonAvailable && (comparison?.flights ?? 0) > 0 && current?.flights === 0}
                  comparisonLabel={comparisonLabel}
                  subline={
                    <div className="space-y-1">
                      {arrivalPct != null && departurePct != null ? (
                        <div className="flex items-center justify-between text-[11px] font-medium text-[#526274] tabular-nums">
                          <span>Đến {arrivalPct}%</span>
                          <span>Đi {departurePct}%</span>
                        </div>
                      ) : null}
                      {insights?.peakDayNote ? <p>{insights.peakDayNote}</p> : null}
                    </div>
                  }
                />

                <SingleKpiCard
                  label="Sản lượng khách"
                  value={current?.reported_pax ?? null}
                  unit="khách"
                  delta={comparisonDelta(current?.reported_pax ?? null, comparison?.reported_pax ?? null, comparisonAvailable)}
                  absDelta={comparisonAvailable && current?.reported_pax != null && comparison?.reported_pax != null ? current.reported_pax - comparison.reported_pax : null}
                  isDropped={comparisonAvailable && (comparison?.reported_pax ?? 0) > 0 && current?.reported_pax === 0}
                  comparisonLabel={comparisonLabel}
                  subline={
                    <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
                      <span>{avgPaxCurrent != null ? `TB ${formatNumber(avgPaxCurrent)} khách/chuyến` : 'Chưa có số liệu khách'}</span>
                    </div>
                  }
                />

                <SingleKpiCard
                  label="Chuyến bay đến"
                  value={current?.arrivals ?? null}
                  unit="chuyến"
                  delta={comparisonDelta(current?.arrivals ?? null, comparison?.arrivals ?? null, comparisonAvailable)}
                  absDelta={comparisonAvailable && current?.arrivals != null && comparison?.arrivals != null ? current.arrivals - comparison.arrivals : null}
                  isDropped={comparisonAvailable && (comparison?.arrivals ?? 0) > 0 && current?.arrivals === 0}
                  comparisonLabel={comparisonLabel}
                  subline={
                    <div className="space-y-0.5 tabular-nums">
                      <p>Khách đến: <strong className="font-semibold text-[#1a1c1f]">{formatNumber(current?.arrival_reported_pax ?? null)}</strong></p>
                      {insights?.arrivalPeakNote ? <p className="text-[#526274]">{insights.arrivalPeakNote}</p> : null}
                    </div>
                  }
                />

                <SingleKpiCard
                  label="Chuyến bay đi"
                  value={current?.departures ?? null}
                  unit="chuyến"
                  delta={comparisonDelta(current?.departures ?? null, comparison?.departures ?? null, comparisonAvailable)}
                  absDelta={comparisonAvailable && current?.departures != null && comparison?.departures != null ? current.departures - comparison.departures : null}
                  isDropped={comparisonAvailable && (comparison?.departures ?? 0) > 0 && current?.departures === 0}
                  comparisonLabel={comparisonLabel}
                  subline={
                    <div className="space-y-0.5 tabular-nums">
                      <p>Khách đi: <strong className="font-semibold text-[#1a1c1f]">{formatNumber(current?.departure_reported_pax ?? null)}</strong></p>
                      {insights?.departurePeakNote ? <p className="text-[#526274]">{insights.departurePeakNote}</p> : null}
                    </div>
                  }
                />
              </div>
              {!comparisonAvailable && comparison?.mode !== 'none' ? (
                <p className="mt-2 text-xs text-[#526274]">Chưa đủ dữ liệu để đối chiếu với {comparisonLabel}.</p>
              ) : null}
            </section>

            {/* 7-Tab WAI-ARIA Navigation */}
            <div className="border-b border-[#d7e0e8]">
              <div
                role="tablist"
                aria-label="Các phân mục báo cáo sản lượng"
                className="-mb-px flex gap-1 overflow-x-auto overscroll-x-contain pb-px"
              >
                {REPORT_TABS.map((tab, index) => {
                  const isSelected = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => { tabButtonRefs.current[tab.id] = el; }}
                      id={`report-tab-${tab.id}`}
                      role="tab"
                      type="button"
                      aria-selected={isSelected}
                      aria-controls={`report-tabpanel-${tab.id}`}
                      tabIndex={isSelected ? 0 : -1}
                      onKeyDown={(event) => handleTabKeyDown(event, index)}
                      onClick={() => selectTab(tab.id)}
                      className={cn(
                        'report-focus shrink-0 border-b-2 px-4 py-2.5 text-sm font-semibold transition whitespace-nowrap',
                        isSelected
                          ? 'border-[#0e3b69] text-[#0e3b69]'
                          : 'border-transparent text-[#526274] hover:border-[#c3c6d0] hover:text-[#1a1c1f]',
                      )}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active Tab Panel (Lazy Mounted) */}
            <div
              id={`report-tabpanel-${activeTab}`}
              role="tabpanel"
              aria-labelledby={`report-tab-${activeTab}`}
              className="min-w-0"
            >
              {activeTab === 'overview' ? (
                <section className="space-y-6" aria-labelledby="overview-title">
                  <div className="rounded-xl border border-[#d4e3ff] bg-[#f4f3f8] p-4 sm:p-5">
                    <h2 id="overview-title" className="text-sm font-bold text-[#0e3b69]">Nhận định nhanh kỳ báo cáo</h2>
                    <p className="mt-1.5 text-sm leading-6 text-[#1a1c1f]">
                      Kỳ từ <strong className="tabular-nums">{formatDate(normalizedFilter.from)}</strong> đến <strong className="tabular-nums">{formatDate(normalizedFilter.to)}</strong> ghi nhận{' '}
                      <strong className="tabular-nums">{formatNumber(current?.flights)}</strong> chuyến bay và{' '}
                      <strong className="tabular-nums">{formatNumber(current?.reported_pax)}</strong> lượt khách
                      {avgPaxCurrent != null ? <> (trung bình <strong className="tabular-nums">{formatNumber(avgPaxCurrent)}</strong> khách/chuyến)</> : null}.
                      {insights?.topAirlineNote ? ` ${insights.topAirlineNote}` : ''}
                    </p>
                  </div>

                  {bundle.kpis.coverage_counts ? (
                    <div className="grid gap-4 sm:grid-cols-3">
                      {([
                        { key: 'route', label: 'Chặng bay khai thác', value: bundle.kpis.coverage_counts.routes, targetTab: 'market' as TrafficReportTab, marketDim: 'route' as const },
                        { key: 'airline', label: 'Hãng hàng không', value: bundle.kpis.coverage_counts.airlines, targetTab: 'airline' as TrafficReportTab, marketDim: undefined },
                        { key: 'country', label: 'Quốc gia kết nối', value: bundle.kpis.coverage_counts.countries, targetTab: 'market' as TrafficReportTab, marketDim: 'country' as const },
                      ]).map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => updateViewState({
                            tab: item.targetTab,
                            ...(item.marketDim ? { marketDimension: item.marketDim } : {}),
                          })}
                          className="report-focus flex items-center justify-between rounded-xl border border-[#d7e0e8] bg-white p-4 text-left transition hover:border-[#0e3b69]"
                        >
                          <div>
                            <p className="text-xs font-semibold uppercase tracking-wider text-[#526274]">{item.label}</p>
                            <p className="mt-1 text-2xl font-bold text-[#1a1c1f] tabular-nums">{formatNumber(item.value)}</p>
                          </div>
                          <span className="text-sm font-bold text-[#0e3b69]" aria-hidden="true">Xem →</span>
                        </button>
                      ))}
                    </div>
                  ) : null}

                  <div className="grid gap-5 lg:grid-cols-2">
                    <article className="rounded-xl border border-[#d7e0e8] bg-white p-5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-base font-bold text-[#1a1c1f]">Top 5 chặng bay theo số chuyến</h3>
                        <button type="button" onClick={() => updateViewState({ tab: 'market', marketDimension: 'route' })} className="report-focus text-xs font-semibold text-[#0e3b69] hover:underline">
                          Xem tất cả →
                        </button>
                      </div>
                      <ul className="mt-4 space-y-2.5">
                        {bundle.breakdowns.route.slice(0, 5).map((row) => (
                          <li key={row.key} className="flex items-center justify-between gap-3 text-sm">
                            <span className="truncate font-semibold text-[#1a1c1f]">{row.label}</span>
                            <span className="shrink-0 tabular-nums text-[#43474f]">
                              <strong>{formatNumber(row.flights)}</strong> chuyến
                              {row.share != null ? ` (${percentFormat.format(row.share * 100)}%)` : ''}
                            </span>
                          </li>
                        ))}
                        {bundle.breakdowns.route.length === 0 ? <li className="text-sm text-[#526274]">Chưa có dữ liệu chặng bay.</li> : null}
                      </ul>
                    </article>

                    <article className="rounded-xl border border-[#d7e0e8] bg-white p-5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-base font-bold text-[#1a1c1f]">Top 5 hãng hàng không theo số chuyến</h3>
                        <button type="button" onClick={() => selectTab('airline')} className="report-focus text-xs font-semibold text-[#0e3b69] hover:underline">
                          Xem tất cả →
                        </button>
                      </div>
                      <ul className="mt-4 space-y-2.5">
                        {bundle.breakdowns.airline.slice(0, 5).map((row) => (
                          <li key={row.key} className="flex items-center justify-between gap-3 text-sm">
                            <span className="truncate font-semibold text-[#1a1c1f]">{row.label}</span>
                            <span className="shrink-0 tabular-nums text-[#43474f]">
                              <strong>{formatNumber(row.flights)}</strong> chuyến
                              {row.share != null ? ` (${percentFormat.format(row.share * 100)}%)` : ''}
                            </span>
                          </li>
                        ))}
                        {bundle.breakdowns.airline.length === 0 ? <li className="text-sm text-[#526274]">Chưa có dữ liệu hãng bay.</li> : null}
                      </ul>
                    </article>
                  </div>

                  {v2Bundle?.dimensionsTruncated ? (
                    <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-950">
                      Lưu ý: Một số bảng nhóm vượt quá giới hạn 732 dòng hiển thị. Hãy mở tab Thị trường / Hãng bay hoặc xuất file báo cáo để xem đầy đủ.
                    </p>
                  ) : null}
                </section>
              ) : null}

              {activeTab === 'trend' ? (
                <TrafficReportTrend
                  filter={normalizedFilter}
                  scope={pageState.trendType}
                  readVersion={readVersion}
                  expectedWatermark={expectedWatermark}
                  readVersionToken={readVersionToken}
                  summaryBundle={v2Bundle}
                  comparison={comparison}
                  comparisonLabel={comparisonLabel}
                  onVersionChanged={reloadVersionedBundle}
                  onScopeChange={(trendType) => updateViewState({ trendType })}
                />
              ) : null}

              {activeTab === 'market' ? (
                <TrafficReportDimensionSection
                  key={`market-${globalQuery}-${pageState.marketDimension}-${pageState.marketType}`}
                  kind="market"
                  filter={normalizedFilter}
                  scope={pageState.marketType}
                  marketDimension={pageState.marketDimension}
                  readVersion={readVersion}
                  expectedWatermark={expectedWatermark}
                  readVersionToken={readVersionToken}
                  summaryBundle={v2Bundle}
                  comparisonRange={comparisonRange}
                  onVersionChanged={reloadVersionedBundle}
                  onScopeChange={(marketType) => updateViewState({ marketType })}
                  onMarketDimensionChange={(marketDimension) => updateViewState({ marketDimension })}
                />
              ) : null}

              {activeTab === 'airline' ? (
                <TrafficReportDimensionSection
                  key={`airline-${globalQuery}-${pageState.airlineType}`}
                  kind="airline"
                  filter={normalizedFilter}
                  scope={pageState.airlineType}
                  readVersion={readVersion}
                  expectedWatermark={expectedWatermark}
                  readVersionToken={readVersionToken}
                  summaryBundle={v2Bundle}
                  comparisonRange={comparisonRange}
                  onVersionChanged={reloadVersionedBundle}
                  onScopeChange={(airlineType) => updateViewState({ airlineType })}
                />
              ) : null}

              {activeTab === 'peak-hour' ? (
                <section className="space-y-5" aria-label="Phân tích giờ cao điểm và thứ trong tuần">
                  <PeakHourChart
                    regularCache={regularCache}
                    setRegularCache={setRegularCache}
                    rows={bundle.breakdowns.peak_hour}
                    monthlyRows={bundle.breakdowns.peak_hour_monthly ?? []}
                    filter={normalizedFilter}
                    timeBasis={bundle.metadata.normalized_filter.tz}
                    selectedDayCount={bundle.metadata.day_count}
                    fromDate={bundle.metadata.normalized_filter.from}
                    toDate={bundle.metadata.normalized_filter.to}
                    expectedWatermark={expectedWatermark}
                    readVersionToken={readVersionToken}
                    summaryMode={readVersion === 'v2' && Boolean(v2Bundle)}
                    onVersionChanged={reloadVersionedBundle}
                    onTimeBasisChange={applyTimeBasis}
                  />
                  <DayOfWeekChart
                    rows={bundle.breakdowns.day_of_week ?? []}
                    monthlyRows={bundle.breakdowns.day_of_week_monthly ?? []}
                  />
                </section>
              ) : null}

              {activeTab === 'fleet' ? (
                <section className="grid items-start gap-5 lg:grid-cols-2" aria-label="Cơ cấu tàu bay và loại chuyến">
                  <FleetMixChart rows={fleetRows} />
                  <FlightCategoryChart rows={bundle.breakdowns.flight_category ?? []} />
                </section>
              ) : null}

              {activeTab === 'details' ? (
                <section className="space-y-5" aria-labelledby="details-title">
                  <article className="rounded-xl border border-[#d7e0e8] bg-white p-6">
                    <h2 id="details-title" className="text-xl font-bold text-[#1a1c1f]">Xuất dữ liệu & Thông tin phiên bản</h2>
                    <p className="mt-2 text-sm leading-6 text-[#43474f]">
                      File xuất Excel hoặc HTML offline chứa đầy đủ dữ liệu tổng hợp theo kỳ và các kỳ đối chiếu bạn chọn, không chứa thông tin cá nhân của từng chuyến bay.
                    </p>
                    <div className="mt-4 flex flex-wrap items-center gap-3">
                      {exportTrigger}
                      {isSnapshotFallback ? (
                        <span className="text-xs font-medium text-amber-900">Tạm khóa xuất file khi đang dùng bản lưu dự phòng.</span>
                      ) : null}
                    </div>
                  </article>

                  <article className="rounded-xl border border-[#d7e0e8] bg-white p-6">
                    <h3 className="text-base font-bold text-[#1a1c1f]">Quy ước đọc số liệu & Độ phủ dữ liệu</h3>
                    <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
                      <div className="rounded-lg bg-[#f4f3f8] p-3">
                        <dt className="text-xs font-semibold text-[#526274]">Thời điểm đồng bộ</dt>
                        <dd className="mt-1 font-bold text-[#1a1c1f] tabular-nums">{formatVnDateTime(refreshedAt)}</dd>
                      </div>
                      <div className="rounded-lg bg-[#f4f3f8] p-3">
                        <dt className="text-xs font-semibold text-[#526274]">Trạng thái nguồn</dt>
                        <dd className="mt-1 font-bold text-[#1a1c1f]">{isSnapshotFallback ? 'Bản lưu dự phòng' : 'Dữ liệu hoạt động'}</dd>
                      </div>
                      <div className="rounded-lg bg-[#f4f3f8] p-3">
                        <dt className="text-xs font-semibold text-[#526274]">Ngày đủ dữ liệu</dt>
                        <dd className="mt-1 font-bold text-[#1a1c1f] tabular-nums">
                          {formatNumber(bundle.metadata.covered_day_count ?? null)} / {formatNumber(bundle.metadata.selected_day_count ?? bundle.metadata.day_count)} ngày
                        </dd>
                      </div>
                      <div className="rounded-lg bg-[#f4f3f8] p-3">
                        <dt className="text-xs font-semibold text-[#526274]">Chặng chưa ánh xạ quốc gia</dt>
                        <dd className="mt-1 font-bold text-[#1a1c1f] tabular-nums">{formatNumber(bundle.quality.unknown_country_legs)} chuyến</dd>
                      </div>
                    </dl>
                    <ul className="mt-4 space-y-1.5 text-sm leading-6 text-[#43474f]">
                      <li>• Sản lượng khách chỉ tính số khách đã báo cáo; dấu <strong>—</strong> nghĩa là chưa có số liệu, số <strong>0</strong> là giá trị đã báo cáo bằng 0.</li>
                      <li>• Ngày khai thác bắt đầu từ 05:00 đến 04:59 theo giờ Việt Nam (Asia/Ho_Chi_Minh).</li>
                      <li>• Quốc gia chưa xác định được hiển thị là <strong>Unknown</strong>.</li>
                    </ul>
                  </article>
                </section>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}
