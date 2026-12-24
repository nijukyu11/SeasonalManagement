'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getSupabaseClient } from './supabase';

type Change = Record<string, unknown>;
const labels: Record<string, string> = {
  gate: 'Gate', stand: 'Stand', carousel: 'Băng chuyền', pax: 'Pax', counters: 'Quầy',
  check_in_start: 'Mở quầy', check_in_end: 'Đóng quầy', checkin_windows: 'Giờ từng quầy',
  check_in_allocation_mode: 'Chế độ quầy', scheduled_date: 'Ngày bay', scheduled_time: 'Giờ bay',
  flight_number: 'Số hiệu', status: 'Trạng thái', route: 'Đường bay', aircraft_type: 'Loại tàu bay',
};

function display(value: unknown): string {
  if (Array.isArray(value)) return value.map(item => item.counter_value ?? (item.counter_key
    ? `${item.counter_key} ${item.window_start}–${item.window_end}` : String(item))).join(', ') || '—';
  return String(value ?? '—');
}

function ChangeDetails({ event, actor }: { event: Change; actor?: string }) {
  const before = event.before_state as Change | null;
  const after = event.after_state as Change | null;
  const fields = Array.isArray(event.changed_fields) ? event.changed_fields : [];
  return <div className="break-words text-xs text-on-surface-variant">
    {fields.map((field: string) => <div key={field}>
      {labels[field] ?? field.toUpperCase()}{': '}{display(before?.[field])} → {display(after?.[field])}
    </div>)}
    <div className="mt-1 text-on-surface-variant">{actor ?? (event.actor_id ? `ID ${String(event.actor_id).slice(0, 8)}` : 'Hệ thống')}
      {event.created_at ? ` · ${new Date(String(event.created_at)).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}` : ''}
    </div>
  </div>;
}

function ChangeNotice({ event, close }: { event: Change; close: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState<Change[] | null>(null);
  const [names, setNames] = useState(new Map<string, string>());
  const [error, setError] = useState(false);
  useEffect(() => {
    if (expanded) return;
    const timer = window.setTimeout(close, 10000);
    return () => window.clearTimeout(timer);
  }, [close, expanded]);

  async function showHistory() {
    setExpanded(true);
    const client = getSupabaseClient();
    const result = await client.from('operational_change_events')
      .select('event_id,created_at,actor_id,changed_fields,before_state,after_state')
      .eq('target_id', String(event.target_id)).order('server_seq', { ascending: false }).limit(20);
    if (result.error) { setError(true); return; }
    setHistory(result.data);
    const ids = [...new Set(result.data.map(row => row.actor_id).filter(Boolean))];
    if (!ids.length) return;
    const operators = await client.from('app_operators').select('user_id,display_name,username').in('user_id', ids);
    if (operators.data) setNames(new Map(operators.data.map(row => [row.user_id, row.display_name || row.username])));
  }

  const flight = (event.after_state ?? event.before_state) as Change | null;
  return <aside role="status" aria-live="polite" className="fixed bottom-4 right-4 z-[1300] w-[min(400px,calc(100vw-32px))] rounded-md border border-outline-variant bg-surface-container-high p-4 text-sm shadow-xl">
    <div className="mb-2 flex items-center justify-between gap-3 font-semibold text-on-surface">
      {expanded ? 'Lịch sử' : 'Vừa cập nhật'} {String(flight?.flight_number ?? 'chuyến bay')} · {String(event.operational_date)}
      <button type="button" className="text-xs text-primary" onClick={close}>Đóng</button>
    </div>
    {!expanded ? <>
      <ChangeDetails event={event} />
      <button type="button" className="mt-2 text-xs font-semibold text-primary" onClick={showHistory}>Xem lịch sử</button>
    </> : <div className="max-h-[50vh] divide-y divide-outline-variant overflow-auto">
      {error ? 'Không tải được lịch sử.' : !history ? 'Đang tải…' : !history.length ? 'Không có thay đổi.' : history.map(row =>
        <div key={String(row.event_id)} className="py-2"><ChangeDetails event={row} actor={names.get(String(row.actor_id))} /></div>)}
    </div>}
  </aside>;
}

export function useOperationalChangeNotice() {
  const [event, setEvent] = useState<Change>();
  const lastSeq = useRef(0);
  const close = useCallback(() => setEvent(undefined), []);
  const notifyChange = useCallback((row: Change | undefined) => {
    if (!row?.target_id || !row.server_seq || Number(row.server_seq) <= lastSeq.current) return;
    lastSeq.current = Number(row.server_seq);
    setEvent(row);
  }, []);
  return { notifyChange, noticeNode: event && <ChangeNotice key={String(event.server_seq)} event={event} close={close} /> };
}
