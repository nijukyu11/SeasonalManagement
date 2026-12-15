import {
  TRAFFIC_REPORT_V2_API_BASE,
  decodeTrafficV2ApiEnvelope,
  isTrafficDimensionShareResponse,
  isTrafficV2ApiMonthlyTimelinePoint,
  isTrafficV2RegularFlightsResponse,
  isTrafficV2VersionResponse,
  type TrafficDimensionShareResponse,
  type TrafficV2ApiDimensionRow,
  type TrafficV2ApiMonthlyTimelinePoint,
  type TrafficV2ApiTimelinePoint,
  type TrafficV2Bundle,
  type TrafficV2DimensionRow,
  type TrafficV2RegularFlightsResponse,
  type TrafficV2TimelinePoint,
  type TrafficV2VersionResponse,
} from './trafficReportV2Contract.ts';
import {
  isTrafficDimensionResponse,
  isTrafficReportBundle,
  toTrafficReportSearchParams,
  type TrafficBreakdownRow,
  type TrafficDimension,
  type TrafficDimensionResponse,
  type TrafficDimensionRow,
  type TrafficDimensionSort,
  type TrafficReportFilter,
  type TrafficReportBundle,
  type TrafficTimelinePoint,
  type TrafficType,
} from './trafficReportContract.ts';

export interface TrafficReportFetchOptions {
  signal?: AbortSignal;
  expectedWatermark?: number;
  detail?: 'summary';
  fetchImpl?: typeof fetch;
  /** A 409 means the caller must replace, not merge, its current bundle. */
  reloadOnVersionChange?: boolean;
  maxSyncRetries?: number;
  syncRetryDelayMs?: number;
  onSyncStatus?: (syncing: boolean) => void;
}

export class TrafficReportVersionChangedError extends Error {
  readonly expectedWatermark: number | null;
  readonly actualWatermark: number | null;

  constructor(expectedWatermark: number | null, actualWatermark: number | null) {
    super('Dữ liệu báo cáo đã thay đổi. Cần tải lại toàn bộ báo cáo.');
    this.name = 'TrafficReportVersionChangedError';
    this.expectedWatermark = expectedWatermark;
    this.actualWatermark = actualWatermark;
  }
}

export class TrafficReportRequestError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  readonly errorCode?: string;
  readonly retryAfterSeconds: number | null;

  constructor(message: string, status: number, errorCode?: string, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = 'TrafficReportRequestError';
    this.status = status;
    this.retryable = status === 408 || status === 429 || status >= 500;
    this.errorCode = errorCode;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function parseRetryAfterSeconds(response: Response): number | null {
  const raw = response.headers?.get('Retry-After');
  if (!raw) return null;
  const numeric = Number(raw.trim());
  if (Number.isFinite(numeric) && numeric >= 0) return numeric;
  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, Math.ceil((parsedDate - Date.now()) / 1000));
  }
  return null;
}

export class TrafficReportSyncingError extends TrafficReportRequestError {
  constructor(message = 'Đang đồng bộ dữ liệu vận hành. Vui lòng đợi trong giây lát.', status = 503) {
    super(message, status, 'REPORT_SYNCING');
    this.name = 'TrafficReportSyncingError';
  }
}

interface TrafficErrorPayload {
  error?: unknown;
  error_code?: unknown;
  expected_watermark?: unknown;
  actual_watermark?: unknown;
}

function asSafeWatermark(value: unknown): number | null {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
}

function errorPayload(value: unknown): TrafficErrorPayload {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as TrafficErrorPayload
    : {};
}

export function buildTrafficReportV2OverviewUrl(
  filter: TrafficReportFilter,
  expectedWatermark?: number,
  options?: { detail?: 'summary' },
): string {
  const query = toTrafficReportSearchParams(filter);
  if (options?.detail === 'summary') {
    query.set('detail', 'summary');
  }
  if (expectedWatermark !== undefined) {
    if (!Number.isSafeInteger(expectedWatermark) || expectedWatermark < 0) {
      throw new Error('Watermark kỳ vọng không hợp lệ.');
    }
    query.set('expected_watermark', String(expectedWatermark));
  }
  const serialized = query.toString();
  return `${TRAFFIC_REPORT_V2_API_BASE}/overview${serialized ? `?${serialized}` : ''}`;
}

export function buildTrafficReportV2RegularFlightsUrl(
  filter: TrafficReportFilter,
  hour: number,
  readVersionToken: string,
  expectedWatermark?: number,
): string {
  if (!filter.from || !filter.to) {
    throw new Error('Phạm vi ngày chưa sẵn sàng.');
  }
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error('Khung giờ phải là số nguyên từ 0 đến 23.');
  }
  const query = toTrafficReportSearchParams(filter);
  query.set('hour', String(hour));
  if (expectedWatermark !== undefined) {
    appendExpectedWatermark(query, expectedWatermark);
  }
  appendReadVersion(query, readVersionToken);
  return `${TRAFFIC_REPORT_V2_API_BASE}/regular-flights?${query.toString()}`;
}

export function buildTrafficReportV2VersionUrl(): string {
  return `${TRAFFIC_REPORT_V2_API_BASE}/version`;
}

function appendExpectedWatermark(query: URLSearchParams, expectedWatermark: number): void {
  if (!Number.isSafeInteger(expectedWatermark) || expectedWatermark < 0) {
    throw new Error('Watermark kỳ vọng không hợp lệ.');
  }
  query.set('expected_watermark', String(expectedWatermark));
}

function appendReadVersion(query: URLSearchParams, readVersionToken: string): void {
  if (!/^rv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(readVersionToken)) {
    throw new Error('Report Read Version không hợp lệ.');
  }
  query.set('read_version', readVersionToken);
}

export function buildTrafficReportV2TimelineUrl(
  filter: TrafficReportFilter,
  scope: TrafficType,
  after: string | null,
  expectedWatermark: number,
  readVersionToken: string,
): string {
  const query = toTrafficReportSearchParams({ ...filter, type: scope });
  query.set('page_size', '366');
  if (after) query.set('after', after);
  appendExpectedWatermark(query, expectedWatermark);
  appendReadVersion(query, readVersionToken);
  return `${TRAFFIC_REPORT_V2_API_BASE}/timeline?${query.toString()}`;
}

export function buildTrafficReportV2MonthlyTimelineUrl(
  filter: TrafficReportFilter,
  scope: TrafficType,
  expectedWatermark: number,
  readVersionToken: string,
): string {
  const query = toTrafficReportSearchParams({ ...filter, type: scope });
  query.set('granularity', 'month');
  query.set('page_size', '732');
  appendExpectedWatermark(query, expectedWatermark);
  appendReadVersion(query, readVersionToken);
  return `${TRAFFIC_REPORT_V2_API_BASE}/timeline?${query.toString()}`;
}

export function buildTrafficReportV2MonthDetailUrl(
  filter: TrafficReportFilter,
  scope: TrafficType,
  month: string,
  expectedWatermark: number,
  readVersionToken: string,
): string {
  if (!/^\d{4}-\d{2}$/u.test(month)) throw new Error('Tháng cần xem không hợp lệ.');
  const query = toTrafficReportSearchParams({ ...filter, type: scope });
  query.set('month', month);
  query.set('page_size', '62');
  appendExpectedWatermark(query, expectedWatermark);
  appendReadVersion(query, readVersionToken);
  return `${TRAFFIC_REPORT_V2_API_BASE}/timeline?${query.toString()}`;
}
export function buildTrafficReportV2DimensionUrl(
  filter: TrafficReportFilter,
  dimension: TrafficDimension,
  scope: TrafficType,
  sort: TrafficDimensionSort,
  page: number,
  pageSize: number,
  expectedWatermark: number,
  readVersionToken: string,
  exportAll = false,
): string {
  const query = toTrafficReportSearchParams({ ...filter, type: scope });
  query.set('dimension', dimension);
  query.set('sort', sort);
  query.set('page', String(page));
  query.set('page_size', String(pageSize));
  appendExpectedWatermark(query, expectedWatermark);
  appendReadVersion(query, readVersionToken);
  return `${TRAFFIC_REPORT_V2_API_BASE}/${exportAll ? 'dimension-export' : 'dimension'}?${query.toString()}`;
}

export function buildTrafficReportV2DimensionShareUrl(
  filter: TrafficReportFilter,
  dimension: TrafficDimension,
  scope: TrafficType,
  metric: 'flights' | 'reported_pax',
  expectedWatermark: number,
  readVersionToken: string,
): string {
  const query = toTrafficReportSearchParams({ ...filter, type: scope });
  query.set('dimension', dimension);
  query.set('metric', metric);
  query.set('limit', '10');
  appendExpectedWatermark(query, expectedWatermark);
  appendReadVersion(query, readVersionToken);
  return `${TRAFFIC_REPORT_V2_API_BASE}/dimension-share?${query.toString()}`;
}
export function buildTrafficReportV2ExportUrl(
  filter: TrafficReportFilter,
  expectedWatermark: number,
  readVersionToken: string,
): string {
  const query = toTrafficReportSearchParams(filter);
  appendExpectedWatermark(query, expectedWatermark);
  appendReadVersion(query, readVersionToken);
  return `${TRAFFIC_REPORT_V2_API_BASE}/export?${query.toString()}`;
}

async function requestBundle(
  filter: TrafficReportFilter,
  fetchImpl: typeof fetch,
  signal: AbortSignal | undefined,
  expectedWatermark: number | undefined,
  detail: 'summary' | undefined,
): Promise<TrafficV2Bundle> {
  const response = await fetchImpl(buildTrafficReportV2OverviewUrl(filter, expectedWatermark, detail ? { detail } : undefined), {
    method: 'GET',
    credentials: 'omit',
    headers: { Accept: 'application/json' },
    signal,
  });
  if (response.status === 304) {
    throw new TrafficReportRequestError('Báo cáo không thay đổi (304).', 304, 'NOT_MODIFIED');
  }
  const payload: unknown = await response.json().catch(() => null);
  if (response.status === 409) {
    const details = errorPayload(payload);
    throw new TrafficReportVersionChangedError(
      asSafeWatermark(details.expected_watermark) ?? expectedWatermark ?? null,
      asSafeWatermark(details.actual_watermark),
    );
  }
  if (!response.ok) {
    const details = errorPayload(payload);
    const errorCode = typeof details.error_code === 'string' ? details.error_code : undefined;
    const retryAfterSeconds = parseRetryAfterSeconds(response);
    const message = typeof details.error === 'string'
      ? details.error
      : 'Báo cáo tạm thời chưa thể cập nhật.';
    if (response.status === 503 && (errorCode === 'REPORT_SYNCING' || /STALE_OPERATIONAL_PROJECTION/i.test(message))) {
      throw new TrafficReportSyncingError(message, response.status);
    }
    throw new TrafficReportRequestError(message, response.status, errorCode, retryAfterSeconds);
  }
  return decodeTrafficV2ApiEnvelope(payload);
}

/**
 * Shared read adapter for Report and Dashboard Report Mode.
 * It never derives KPI values from row-level data. If a pinned request races a
 * data change, the optional retry deliberately fetches an unpinned full bundle.
 */
export async function fetchTrafficReportV2Bundle(
  filter: TrafficReportFilter,
  options: TrafficReportFetchOptions = {},
): Promise<TrafficV2Bundle> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxSyncRetries = Math.max(0, options.maxSyncRetries ?? 0);
  const syncRetryDelayMs = options.syncRetryDelayMs ?? 1500;
  let attempt = 0;
  while (true) {
    try {
      const bundle = await requestBundle(filter, fetchImpl, options.signal, options.expectedWatermark, options.detail);
      options.onSyncStatus?.(false);
      return bundle;
    } catch (error) {
      if (error instanceof TrafficReportVersionChangedError
        && options.expectedWatermark !== undefined
        && options.reloadOnVersionChange !== false) {
        return requestBundle(filter, fetchImpl, options.signal, undefined, options.detail);
      }
      if (error instanceof TrafficReportSyncingError && attempt < maxSyncRetries) {
        attempt += 1;
        options.onSyncStatus?.(true);
        if (options.signal?.aborted) throw error;
        if (syncRetryDelayMs > 0) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, syncRetryDelayMs);
            options.signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(options.signal?.reason ?? new Error('Aborted'));
            }, { once: true });
          });
        }
        continue;
      }
      options.onSyncStatus?.(false);
      throw error;
    }
  }
}

export async function fetchTrafficReportV2SummaryBundle(
  filter: TrafficReportFilter,
  options: Omit<TrafficReportFetchOptions, 'detail'> = {},
): Promise<TrafficV2Bundle> {
  return fetchTrafficReportV2Bundle(filter, { ...options, detail: 'summary' });
}

const inFlightSecondaryReads = new Map<string, Promise<unknown>>();

function deduplicateSecondaryRead<T>(
  key: string,
  hasCustomFetch: boolean,
  factory: () => Promise<T>,
): Promise<T> {
  if (hasCustomFetch) return factory();
  const existing = inFlightSecondaryReads.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = factory().finally(() => {
    if (inFlightSecondaryReads.get(key) === promise) {
      inFlightSecondaryReads.delete(key);
    }
  });
  inFlightSecondaryReads.set(key, promise);
  return promise;
}

export async function fetchTrafficReportV2RegularFlights(
  filter: TrafficReportFilter,
  hour: number,
  expectedWatermark: number,
  readVersionToken: string,
  options: Pick<TrafficReportFetchOptions, 'signal' | 'fetchImpl'> = {},
): Promise<TrafficV2RegularFlightsResponse> {
  const url = buildTrafficReportV2RegularFlightsUrl(filter, hour, readVersionToken, expectedWatermark);
  return deduplicateSecondaryRead(`regular:${url}`, Boolean(options.fetchImpl), async () => {
    const response = await (options.fetchImpl ?? fetch)(url, {
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal: options.signal,
    });
    const payload = await v2ResourcePayload(response, expectedWatermark, readVersionToken);
    if (payload.source_watermark !== expectedWatermark) {
      throw new TrafficReportVersionChangedError(expectedWatermark, asSafeWatermark(payload.source_watermark));
    }
    if (!isTrafficV2RegularFlightsResponse(payload)) {
      throw new Error('Dữ liệu chuyến bay thường lệ chưa sẵn sàng.');
    }
    return payload;
  });
}

export async function fetchTrafficReportV2Version(
  options: Pick<TrafficReportFetchOptions, 'signal' | 'fetchImpl'> = {},
): Promise<TrafficV2VersionResponse> {
  const response = await (options.fetchImpl ?? fetch)(buildTrafficReportV2VersionUrl(), {
    method: 'GET',
    credentials: 'omit',
    headers: { Accept: 'application/json' },
    signal: options.signal,
  });
  if (response.status === 304) {
    throw new TrafficReportRequestError('Phiên bản không thay đổi (304).', 304, 'NOT_MODIFIED');
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const details = errorPayload(payload);
    const errorCode = typeof details.error_code === 'string' ? details.error_code : undefined;
    const message = typeof details.error === 'string' ? details.error : 'Không thể kiểm tra phiên bản dữ liệu.';
    throw new TrafficReportRequestError(message, response.status, errorCode, parseRetryAfterSeconds(response));
  }
  if (!isTrafficV2VersionResponse(payload)) {
    throw new Error('Payload phiên bản báo cáo không hợp lệ.');
  }
  return payload;
}

function presentationBreakdowns(
  rows: TrafficV2Bundle['dimensions'][keyof TrafficV2Bundle['dimensions']],
): TrafficBreakdownRow[] {
  return (rows ?? []).map((row) => ({
    key: row.key,
    label: row.label,
    flights: row.flights,
    arrivals: row.arrivals,
    departures: row.departures,
    reported_pax: row.reportedPax,
    share: row.flightShare,
    suppressed: false,
    status: row.status,
  }));
}

function presentationTimeline(bundle: TrafficV2Bundle): TrafficTimelinePoint[] {
  return bundle.timeline.map((row) => ({
    ops_date: row.opsDate,
    flights: row.flights,
    arrivals: row.arrivals,
    departures: row.departures,
    reported_pax: row.reportedPax,
    reported_legs: row.reportedLegs,
    due_legs: row.dueLegs,
    pax_coverage_pct: row.dueLegs != null && row.dueLegs > 0 && row.reportedLegs != null
      ? Math.round((row.reportedLegs * 1000) / row.dueLegs) / 10
      : null,
    pax_status: row.status === 'future'
      ? 'not_due'
      : row.dueLegs != null && row.dueLegs > 0 ? 'available' : 'unavailable',
    completeness: row.status === 'missing' || row.flights === null ? 'missing' : row.status === 'partial' ? 'partial' : 'complete',
    suppressed: false,
    status: row.status,
  }));
}

function apiTimelinePoint(row: TrafficV2ApiTimelinePoint): TrafficTimelinePoint {
  const dueLegs = row.due_legs;
  const reportedLegs = row.reported_legs;
  return {
    ops_date: row.ops_date,
    flights: row.flights,
    arrivals: row.arrivals,
    departures: row.departures,
    reported_pax: row.reported_pax,
    reported_legs: reportedLegs,
    due_legs: dueLegs,
    pax_coverage_pct: dueLegs != null && dueLegs > 0 && reportedLegs != null
      ? Math.round((reportedLegs * 1000) / dueLegs) / 10
      : null,
    pax_status: row.status === 'future'
      ? 'not_due'
      : dueLegs != null && dueLegs > 0 ? 'available' : 'unavailable',
    completeness: row.status === 'missing' || row.flights === null ? 'missing' : row.status === 'partial' ? 'partial' : 'complete',
    suppressed: false,
    status: row.status,
  };
}

async function v2ResourcePayload(
  response: Response,
  expectedWatermark: number,
  readVersionToken: string,
): Promise<Record<string, unknown>> {
  if (response.status === 304) {
    throw new TrafficReportRequestError('Tài nguyên không thay đổi (304).', 304, 'NOT_MODIFIED');
  }
  const payload: unknown = await response.json().catch(() => null);
  if (response.status === 409) {
    const details = errorPayload(payload);
    throw new TrafficReportVersionChangedError(
      asSafeWatermark(details.expected_watermark) ?? expectedWatermark,
      asSafeWatermark(details.actual_watermark),
    );
  }
  if (!response.ok) {
    const details = errorPayload(payload);
    const errorCode = typeof details.error_code === 'string' ? details.error_code : undefined;
    const retryAfterSeconds = parseRetryAfterSeconds(response);
    const message = typeof details.error === 'string'
      ? details.error
      : 'Báo cáo tạm thời chưa thể cập nhật.';
    if (response.status === 503 && (errorCode === 'REPORT_SYNCING' || /STALE_OPERATIONAL_PROJECTION/i.test(message))) {
      throw new TrafficReportSyncingError(message, response.status);
    }
    throw new TrafficReportRequestError(message, response.status, errorCode, retryAfterSeconds);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Payload traffic-report-v2 không hợp lệ.');
  }
  const resource = payload as Record<string, unknown>;
  if (resource.read_version_token !== readVersionToken) {
    throw new Error('Tài nguyên báo cáo không cùng Report Read Version.');
  }
  return resource;
}

export async function fetchTrafficReportV2TimelinePage(
  filter: TrafficReportFilter,
  scope: TrafficType,
  after: string | null,
  expectedWatermark: number,
  readVersionToken: string,
  options: Pick<TrafficReportFetchOptions, 'signal' | 'fetchImpl'> = {},
): Promise<{ timeline: TrafficTimelinePoint[]; hasMore: boolean; nextCursor: string | null }> {
  const url = buildTrafficReportV2TimelineUrl(filter, scope, after, expectedWatermark, readVersionToken);
  return deduplicateSecondaryRead(`timeline:${url}`, Boolean(options.fetchImpl), async () => {
    const response = await (options.fetchImpl ?? fetch)(
      url,
      { credentials: 'omit', headers: { Accept: 'application/json' }, signal: options.signal },
    );
    const payload = await v2ResourcePayload(response, expectedWatermark, readVersionToken);
    if (payload.source_watermark !== expectedWatermark || !Array.isArray(payload.timeline)) {
      throw new TrafficReportVersionChangedError(expectedWatermark, asSafeWatermark(payload.source_watermark));
    }
    return {
      timeline: (payload.timeline as TrafficV2ApiTimelinePoint[]).map(apiTimelinePoint),
      hasMore: Boolean(payload.has_more),
      nextCursor: typeof payload.next_cursor === 'string' ? payload.next_cursor : null,
    };
  });
}

export async function fetchTrafficReportV2MonthlyTimeline(
  filter: TrafficReportFilter,
  scope: TrafficType,
  expectedWatermark: number,
  readVersionToken: string,
  options: Pick<TrafficReportFetchOptions, 'signal' | 'fetchImpl'> = {},
): Promise<TrafficV2ApiMonthlyTimelinePoint[]> {
  const url = buildTrafficReportV2MonthlyTimelineUrl(filter, scope, expectedWatermark, readVersionToken);
  return deduplicateSecondaryRead(`monthly:${url}`, Boolean(options.fetchImpl), async () => {
    const response = await (options.fetchImpl ?? fetch)(
      url,
      { credentials: 'omit', headers: { Accept: 'application/json' }, signal: options.signal },
    );
    const payload = await v2ResourcePayload(response, expectedWatermark, readVersionToken);
    if (payload.source_watermark !== expectedWatermark || !Array.isArray(payload.timeline)) {
      throw new TrafficReportVersionChangedError(expectedWatermark, asSafeWatermark(payload.source_watermark));
    }
    if (!payload.timeline.every(isTrafficV2ApiMonthlyTimelinePoint)) {
      throw new Error('Dữ liệu xu hướng theo tháng chưa sẵn sàng.');
    }
    return payload.timeline;
  });
}

export async function fetchTrafficReportV2MonthDetail(
  filter: TrafficReportFilter,
  scope: TrafficType,
  month: string,
  expectedWatermark: number,
  readVersionToken: string,
  options: Pick<TrafficReportFetchOptions, 'signal' | 'fetchImpl'> = {},
): Promise<TrafficTimelinePoint[]> {
  const url = buildTrafficReportV2MonthDetailUrl(filter, scope, month, expectedWatermark, readVersionToken);
  return deduplicateSecondaryRead(`monthDetail:${url}`, Boolean(options.fetchImpl), async () => {
    const response = await (options.fetchImpl ?? fetch)(
      url,
      { credentials: 'omit', headers: { Accept: 'application/json' }, signal: options.signal },
    );
    const payload = await v2ResourcePayload(response, expectedWatermark, readVersionToken);
    if (payload.source_watermark !== expectedWatermark || !Array.isArray(payload.timeline)) {
      throw new TrafficReportVersionChangedError(expectedWatermark, asSafeWatermark(payload.source_watermark));
    }
    return (payload.timeline as TrafficV2ApiTimelinePoint[]).map(apiTimelinePoint);
  });
}

export async function fetchTrafficReportV2DimensionShare(
  filter: TrafficReportFilter,
  dimension: TrafficDimension,
  scope: TrafficType,
  metric: 'flights' | 'reported_pax',
  expectedWatermark: number,
  readVersionToken: string,
  options: Pick<TrafficReportFetchOptions, 'signal' | 'fetchImpl'> = {},
): Promise<TrafficDimensionShareResponse> {
  const url = buildTrafficReportV2DimensionShareUrl(filter, dimension, scope, metric, expectedWatermark, readVersionToken);
  return deduplicateSecondaryRead(`share:${url}`, Boolean(options.fetchImpl), async () => {
    const response = await (options.fetchImpl ?? fetch)(
      url,
      { credentials: 'omit', headers: { Accept: 'application/json' }, signal: options.signal },
    );
    const payload = await v2ResourcePayload(response, expectedWatermark, readVersionToken);
    if (payload.source_watermark !== expectedWatermark) {
      throw new TrafficReportVersionChangedError(expectedWatermark, asSafeWatermark(payload.source_watermark));
    }
    if (!isTrafficDimensionShareResponse(payload)) throw new Error('Dữ liệu tỷ trọng chưa sẵn sàng.');
    return payload;
  });
}
function apiDimensionRow(row: TrafficV2ApiDimensionRow) {
  return {
    key: row.key,
    label: row.label,
    flights: row.flights,
    arrivals: row.arrivals,
    departures: row.departures,
    reported_pax: row.reported_pax,
    flight_share: row.flight_share,
    pax_share: row.pax_share,
    reported_legs: row.reported_legs,
    due_legs: row.due_legs,
    pax_coverage_pct: row.due_legs > 0 ? Math.round((row.reported_legs * 1000) / row.due_legs) / 10 : null,
    pax_status: row.status === 'future' ? 'not_due' as const
      : row.due_legs > 0 ? 'available' as const : 'unavailable' as const,
    suppressed: false,
    status: row.status,
  };
}

export async function fetchTrafficReportV2DimensionPage(
  filter: TrafficReportFilter,
  dimension: TrafficDimension,
  scope: TrafficType,
  sort: TrafficDimensionSort,
  page: number,
  pageSize: number,
  expectedWatermark: number,
  readVersionToken: string,
  options: Pick<TrafficReportFetchOptions, 'signal' | 'fetchImpl'> = {},
): Promise<TrafficDimensionResponse> {
  const url = buildTrafficReportV2DimensionUrl(filter, dimension, scope, sort, page, pageSize, expectedWatermark, readVersionToken);
  return deduplicateSecondaryRead(`dim:${url}`, Boolean(options.fetchImpl), async () => {
    const response = await (options.fetchImpl ?? fetch)(
      url,
      { credentials: 'omit', headers: { Accept: 'application/json' }, signal: options.signal },
    );
    const payload = await v2ResourcePayload(response, expectedWatermark, readVersionToken);
    if (payload.source_watermark !== expectedWatermark || !Array.isArray(payload.rows)) {
      throw new TrafficReportVersionChangedError(expectedWatermark, asSafeWatermark(payload.source_watermark));
    }
    const result: TrafficDimensionResponse = {
      contract_version: 'traffic-report-v2',
      request_hash: typeof payload.filter_hash === 'string' ? payload.filter_hash : '',
      data_as_of: String(payload.data_as_of ?? ''),
      dimension,
      type: scope,
      page: Number(payload.page),
      page_size: Number(payload.page_size),
      total_rows: Number(payload.total_rows),
      has_more: Boolean(payload.has_more),
      rows: (payload.rows as TrafficV2ApiDimensionRow[]).map(apiDimensionRow),
    };
    if (!isTrafficDimensionResponse(result)) throw new Error('Dimension traffic-report-v2 không hợp lệ.');
    return result;
  });
}

function v2DimensionRowToPresentation(row: TrafficV2DimensionRow): TrafficDimensionRow {
  return {
    key: row.key,
    label: row.label,
    flights: row.flights,
    arrivals: row.arrivals,
    departures: row.departures,
    reported_pax: row.reportedPax,
    flight_share: row.flightShare,
    pax_share: row.paxShare,
    reported_legs: row.reportedLegs,
    due_legs: row.dueLegs,
    pax_coverage_pct: row.dueLegs > 0 ? Math.round((row.reportedLegs * 1000) / row.dueLegs) / 10 : null,
    pax_status: row.status === 'future' ? 'not_due'
      : row.dueLegs > 0 ? 'available' : 'unavailable',
    suppressed: false,
    status: row.status,
  };
}

const COMPLETE_TIMELINE_STATUSES = new Set(['complete', 'zero']);

/**
 * Mirrors buildV2MonthlyTimeline in trafficReportPresentationAggregates.ts so
 * monthly rollups from the summary bundle match the server endpoint identically.
 */
export function buildV2MonthlyTimelineFromSummary(
  timeline: readonly TrafficV2TimelinePoint[],
): TrafficV2ApiMonthlyTimelinePoint[] {
  const months = [...new Set(timeline.flatMap((row) => (
    /^\d{4}-\d{2}-\d{2}$/u.test(row.opsDate) ? [row.opsDate.slice(0, 7)] : []
  )))].sort();

  return months.map((month) => {
    const rows = timeline.filter((row) => row.opsDate.startsWith(`${month}-`));
    const completeDayCount = rows.filter((row) => COMPLETE_TIMELINE_STATUSES.has(row.status)).length;
    const partialDayCount = rows.filter((row) => row.status === 'partial').length;
    const missingDayCount = rows.filter((row) => row.status === 'missing').length;
    const sum = (field: 'flights' | 'arrivals' | 'departures' | 'reportedPax' | 'reportedLegs' | 'dueLegs' | 'missingDueLegs' | 'trueZeroReportedLegs'): number | null => {
      const values = rows.flatMap((row) => {
        const value = row[field];
        return typeof value === 'number' && Number.isFinite(value) ? [value] : [];
      });
      return values.length === 0 ? null : Math.max(0, Math.round(values.reduce((total, value) => total + value, 0)));
    };
    const flights = sum('flights');
    const [yearValue, monthValue] = month.split('-').map(Number);
    const lastDay = Number.isInteger(yearValue) && Number.isInteger(monthValue)
      ? new Date(Date.UTC(yearValue, monthValue, 0)).getUTCDate()
      : 0;
    const monthEnd = `${month}-${String(lastDay).padStart(2, '0')}`;
    const coversFullMonth = lastDay > 0
      && rows.length === lastDay
      && rows.at(0)?.opsDate === `${month}-01`
      && rows.at(-1)?.opsDate === monthEnd;
    const containsFutureDay = rows.some((row) => row.status === 'future');
    const status: TrafficV2ApiMonthlyTimelinePoint['status'] = rows.length > 0 && rows.every((row) => row.status === 'future')
      ? 'future'
      : flights === null
        ? 'missing'
        : rows.some((row) => !COMPLETE_TIMELINE_STATUSES.has(row.status))
          ? 'partial'
          : flights === 0 ? 'zero' : 'complete';
    return {
      month,
      from: rows.at(0)?.opsDate ?? `${month}-01`,
      to: rows.at(-1)?.opsDate ?? `${month}-01`,
      selected_day_count: rows.length,
      complete_day_count: completeDayCount,
      partial_day_count: partialDayCount,
      missing_day_count: missingDayCount,
      flights,
      arrivals: sum('arrivals'),
      departures: sum('departures'),
      reported_pax: sum('reportedPax'),
      reported_legs: sum('reportedLegs') ?? 0,
      due_legs: sum('dueLegs') ?? 0,
      missing_due_legs: sum('missingDueLegs') ?? 0,
      true_zero_reported_legs: sum('trueZeroReportedLegs') ?? 0,
      period_status: coversFullMonth && !containsFutureDay ? 'complete' : 'partial',
      status,
    };
  });
}

export function buildV2DailyTimelineFromSummary(bundle: TrafficV2Bundle): TrafficTimelinePoint[] {
  return presentationTimeline(bundle);
}

/**
 * Mirrors buildV2DimensionShare in trafficReportPresentationAggregates.ts.
 * Returns null when dimensionsTruncated is true so the UI never fabricates
 * totals, Top 10 passenger shares, or an Other slice from a truncated set.
 */
export function buildV2DimensionShareFromSummary(
  bundle: TrafficV2Bundle,
  dimension: TrafficDimension,
  metric: 'flights' | 'reported_pax',
): TrafficDimensionShareResponse | null {
  if (bundle.dimensionsTruncated) return null;
  const sourceRows = bundle.dimensions[dimension] ?? [];
  const valued = sourceRows.flatMap((row) => {
    const value = metric === 'flights' ? row.flights : row.reportedPax;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return [];
    return [{ key: row.key, label: row.label, value }];
  });
  const totalValue = valued.length === 0
    ? null
    : Math.max(0, Math.round(valued.reduce((sum, row) => sum + row.value, 0)));
  if (totalValue === null || totalValue <= 0) {
    return {
      contract_version: 'traffic-report-v2',
      dimension,
      metric,
      type: 'all',
      limit: 10,
      total_value: totalValue,
      top_rows: [],
      other: null,
      source_watermark: bundle.version.sourceWatermark,
      read_version_token: bundle.version.readVersionToken,
    };
  }
  const sorted = valued
    .filter((row) => row.value > 0)
    .sort((left, right) => right.value - left.value || left.label.localeCompare(right.label, 'vi'));
  const topRows = sorted.slice(0, 10).map((row) => ({ ...row, share: row.value / totalValue }));
  const topTotal = topRows.reduce((sum, row) => sum + row.value, 0);
  const otherValue = Math.max(0, totalValue - topTotal);
  return {
    contract_version: 'traffic-report-v2',
    dimension,
    metric,
    type: 'all',
    limit: 10,
    total_value: totalValue,
    top_rows: topRows,
    other: otherValue > 0 ? { label: 'Khác', value: otherValue, share: otherValue / totalValue } : null,
    source_watermark: bundle.version.sourceWatermark,
    read_version_token: bundle.version.readVersionToken,
  };
}

export function buildV2DimensionPageFromSummary(
  bundle: TrafficV2Bundle,
  dimension: TrafficDimension,
  sort: TrafficDimensionSort,
  page: number,
  pageSize: number,
  searchQuery = '',
): TrafficDimensionResponse {
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const sourceRows = (bundle.dimensions[dimension] ?? []).map(v2DimensionRowToPresentation);
  const filtered = normalizedQuery
    ? sourceRows.filter((row) => row.label.toLowerCase().includes(normalizedQuery) || row.key.toLowerCase().includes(normalizedQuery))
    : sourceRows;
  const sorted = [...filtered].sort((left, right) => {
    if (sort === 'label') {
      return left.label.localeCompare(right.label, 'vi');
    }
    const leftValue = typeof left[sort] === 'number' ? left[sort] as number : null;
    const rightValue = typeof right[sort] === 'number' ? right[sort] as number : null;
    if (leftValue === null && rightValue !== null) return 1;
    if (leftValue !== null && rightValue === null) return -1;
    if (leftValue !== rightValue) return (rightValue ?? 0) - (leftValue ?? 0);
    return left.label.localeCompare(right.label, 'vi');
  });
  const safePage = Math.max(1, page);
  const offset = (safePage - 1) * pageSize;
  return {
    contract_version: 'traffic-report-v2',
    request_hash: bundle.version.filterHash,
    data_as_of: bundle.version.dataAsOf,
    dimension,
    type: 'all',
    page: safePage,
    page_size: pageSize,
    total_rows: sorted.length,
    has_more: offset + pageSize < sorted.length,
    rows: sorted.slice(offset, offset + pageSize),
  };
}

/**
 * Matches comparison dimension rows strictly by key (never by array position).
 * Returns null when comparison is disabled or the group is unavailable.
 */
export function buildV2ComparisonDimensionMap(
  bundle: TrafficV2Bundle,
  dimension: TrafficDimension,
): Record<string, TrafficDimensionRow> | null {
  if (bundle.comparisonMode === 'none') return null;
  const rows = bundle.comparisonDimensions[dimension];
  if (!rows) return null;
  const map: Record<string, TrafficDimensionRow> = {};
  for (const row of rows) {
    if (row.dimension === dimension) {
      map[row.key] = v2DimensionRowToPresentation(row);
    }
  }
  return map;
}

/**
 * Converts the strict live v2 contract into the existing Report presentation
 * model. Values are renamed only; KPI, Pax and breakdown totals are never
 * recomputed from browser-visible flight rows.
 */
export function toTrafficReportPresentationBundle(bundle: TrafficV2Bundle): TrafficReportBundle {
  const current = bundle.current;
  const comparison = bundle.comparison;
  const report = bundle.report;
  const result: TrafficReportBundle = {
    contract_version: 'traffic-report-v2',
    request_hash: bundle.version.filterHash,
    data_as_of: bundle.version.dataAsOf,
    source_watermark: bundle.version.sourceWatermark,
    read_version_token: bundle.version.readVersionToken,
    metadata: {
      min_ops_date: report.minOpsDate,
      max_ops_date: report.maxOpsDate,
      latest_completed_ops_date: report.latestCompletedOpsDate,
      normalized_filter: bundle.filter,
      day_count: report.dayCount,
      timeline_granularity: 'day',
      timeline_has_more: false,
      timeline_next_cursor: null,
      filter_options: report.filterOptions,
      available_dimensions: ['route', 'country', 'airline'],
      projection: {
        status: bundle.version.sourceMode === 'snapshot-fallback' ? 'stale' : 'fresh',
        source_data_version: bundle.version.dataVersion,
        current_data_version: bundle.version.dataVersion,
        source_watermark: bundle.version.sourceWatermark,
        current_watermark: bundle.version.sourceWatermark,
        refreshed_at: bundle.version.projectionRefreshedAt ?? bundle.version.dataAsOf,
        snapshot_rows: null,
      },
      selected_day_count: report.coverage.selectedDayCount,
      covered_day_count: report.coverage.coveredDayCount,
      partial_day_count: report.coverage.partialDayCount,
      missing_day_count: report.coverage.missingDayCount,
      filter_options_limit: 250,
    },
    kpis: {
      current: {
        flights: current.flights,
        arrivals: current.arrivals,
        departures: current.departures,
        reported_pax: current.reportedPax,
        arrival_reported_pax: current.arrivalReportedPax ?? null,
        departure_reported_pax: current.departureReportedPax ?? null,
        reported_legs: current.reportedLegs,
        due_legs: current.dueLegs,
        status: current.status,
      },
      comparison: {
        from: comparison.from,
        to: comparison.to,
        mode: bundle.comparisonMode,
        flights: comparison.flights,
        arrivals: comparison.arrivals,
        departures: comparison.departures,
        reported_pax: comparison.reportedPax,
        arrival_reported_pax: comparison.arrivalReportedPax ?? null,
        departure_reported_pax: comparison.departureReportedPax ?? null,
        reported_legs: comparison.reportedLegs,
        due_legs: comparison.dueLegs,
        status: comparison.status,
      },
      peak_day: report.peakDay,
      coverage_counts: report.coverageCounts,
      pax_coverage: report.paxCoverage,
    },
    timeline: presentationTimeline(bundle),
    breakdowns: {
      airline: presentationBreakdowns(bundle.dimensions.airline),
      route: presentationBreakdowns(bundle.dimensions.route),
      country: presentationBreakdowns(bundle.dimensions.country),
      aircraft_group: report.breakdowns.aircraft_group,
      aircraft_type: report.breakdowns.aircraft_type,
      peak_hour: report.breakdowns.peak_hour,
      peak_hour_monthly: report.breakdowns.peak_hour_monthly,
      day_of_week: report.breakdowns.day_of_week,
      day_of_week_monthly: report.breakdowns.day_of_week_monthly,
      flight_category: report.breakdowns.flight_category ?? [],
    },
    quality: {
      ...report.quality,
      notes: [
        'Pax NULL là chưa có dữ liệu; Pax 0 là giá trị đã báo cáo.',
        'Dữ liệu live được khóa bằng watermark cho toàn bộ phiên bản báo cáo.',
        'Country chưa được ánh xạ thuộc nhóm Unknown.',
      ],
    },
  };
  if (!isTrafficReportBundle(result)) throw new Error('Không thể dựng mô hình hiển thị traffic-report-v2.');
  return result;
}
