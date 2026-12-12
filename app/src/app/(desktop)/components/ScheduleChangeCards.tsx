import { useMemo, useState } from 'react';
import { analyzeScheduleChanges, type ScheduleGroup } from '@/lib/seasonalScheduleAnalysis';
import { formatDateDisplay } from '@/lib/seasonalDiffFormatters';

const actions = {
  added: ['Thêm', 'text-emerald-700 dark:text-emerald-400'],
  removed: ['Bớt', 'text-error'],
  modified: ['Điều chỉnh', 'text-primary'],
};

export default function ScheduleChangeCards({ groups, filters }: {
  groups: ScheduleGroup[];
  filters: Parameters<typeof analyzeScheduleChanges>[1];
}) {
  const [limit, setLimit] = useState(50);
  const cards = useMemo(() => analyzeScheduleChanges(groups, filters), [groups, filters]);
  if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) {
    return <p className="p-4 text-sm text-error">Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.</p>;
  }
  if (!cards.length) return <p className="p-6 text-center text-sm">Không có thay đổi lịch bay phù hợp.</p>;
  const totals = { added: [0, 0], removed: [0, 0], modified: [0, 0] };
  for (const card of cards) {
    for (const line of card.lines) totals[line.kind][card.pair ? 0 : 1] += line.dates.length;
  }
  return (
    <div className="space-y-3 p-4 text-xs">
      <div className="grid gap-2 sm:grid-cols-3">
        {(['added', 'removed', 'modified'] as const).map(kind => {
          const [pairs, singles] = totals[kind];
          return <div key={kind} className="rounded-lg border border-outline-variant p-3">
            <strong className={actions[kind][1]}>{actions[kind][0]}</strong>
            <div className="my-1 text-sm font-semibold">{pairs} cặp · {singles} chuyến lẻ</div>
            <span className="text-on-surface-variant">{pairs * 2 + singles} lượt chuyến</span>
          </div>;
        })}
      </div>
      <p className="text-on-surface-variant">{cards.length} nhóm theo mức ảnh hưởng · Lọc theo ngày bay, lấy ngày đến cho cặp qua đêm. Quy luật so sánh theo toàn kỳ.</p>
      {cards.slice(0, limit).map(card => (
        <article key={card.id} className="space-y-2 rounded-lg border border-outline-variant p-3">
          <h4 className="text-sm font-bold">{card.title}</h4>
          {card.pattern && <p className="font-semibold text-primary">{card.pattern}</p>}
          {card.description.map((line, i) => <p key={i}>{line}</p>)}
          {card.lines.map(line => (
            <div key={line.kind} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-t border-outline-variant/50 pt-2">
              <strong className={actions[line.kind][1]}>{actions[line.kind][0]} {line.dates.length} {card.pair ? 'cặp chuyến' : 'chuyến lẻ'}</strong>
              <div className="flex-1 min-w-48">{line.periods.map(period => <p key={period}>{period}</p>)}</div>
              <details className="text-on-surface-variant open:basis-full">
                <summary className="cursor-pointer text-primary">Xem từng ngày</summary>
                <p className="mt-2 leading-6">{line.dates.map(formatDateDisplay).join(' · ')}</p>
              </details>
            </div>
          ))}
        </article>
      ))}
      {limit < cards.length && <button type="button" className="rounded-lg border border-outline-variant px-4 py-2 font-semibold text-primary"
        onClick={() => setLimit(n => n + 50)}>Tải thêm nhóm ({limit}/{cards.length})</button>}
    </div>
  );
}
