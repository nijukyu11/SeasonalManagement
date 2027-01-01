import { analyzePublish, type Comparison } from '../_shared/publishScheduleAnalysis.ts';
import { range } from '../_shared/seasonalCalendar.ts';

export type Summary = Comparison & {
  versionId: string; versionTag: string; firstPublish: boolean; publishedAt: string;
  publisherName: string | null; publishNotes: string;
  rangeStart: string; rangeEnd: string; skippedChangedDays: number; total: number;
  base: { versionTag: string } | null;
  carriers: { airline: string; designators: number; movements: number }[];
};

function clean(text: string) {
  return text.replace(/(?:https?:\/\/|www\.)\S+/gi, '').replace(/\s+/g, ' ').replace(/[<>*_`[\]]/g, '').trim();
}

type Block = { type: string; text: string; wrap: boolean; spacing: string }
  | { type: 'FactSet'; facts: {title: string; value: string}[] };
export type TeamsMessage = {
  type: 'message'; attachments: { contentType: string; content: { type: string; version: string; body: Block[] } }[];
};
const envelope = (body: Block[]): TeamsMessage => ({ type: 'message', attachments: [{
  contentType: 'application/vnd.microsoft.card.adaptive', content: { type: 'AdaptiveCard', version: '1.4', body },
}] });
const block = (text: string, style = {}) => ({ type: 'TextBlock', text, wrap: true, spacing: 'Small', ...style });
const encoder = new TextEncoder();
const size = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
const n = (v: number) => v.toLocaleString('vi-VN');

export function renderCards(s: Summary) {
  const title = `${s.firstPublish ? 'Công bố' : 'Cập nhật'} lịch bay · ${s.versionTag}`;
  const reference = s.base ? ` · So với ${s.base.versionTag}` : '';
  const heading = (suffix: string) => block(`${title}${reference}${suffix}`, { weight: 'Bolder', color: 'Accent' });
  const report = s.firstPublish ? null : analyzePublish(s);
  const overview: Block[] = [];
  const date = new Date(s.publishedAt).toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
  });
  overview.push(block([clean(s.publisherName ?? ''), `${date} (GMT+7)`].filter(Boolean).join(' · '), { isSubtle: true }));
  if (report) {
    const units = [report.pairs && `${n(report.pairs)} cặp chuyến`, report.singles && `${n(report.singles)} chuyến đơn`,
      report.links && `${n(report.links)} nhóm liên kết hoặc số hiệu`].filter(Boolean);
    overview.push(block(`${units.join(' và ')} thay đổi`, { weight: 'Bolder' }));
    if (report.items.length > 1 && report.counts.size) overview.push(block([...report.counts].map(([label,count]) => `${n(count)} mục ${label}`).join(' · ')));
  } else {
    overview.push(block(`Hiệu lực: ${range(s.rangeStart, s.rangeEnd)}`));
    overview.push(block(`${n(s.total)} lượt · ${n(s.carriers.reduce((sum, c) => sum + c.designators, 0))} số hiệu theo chiều · ${s.carriers.length} hãng`));
  }
  const months = s.months.filter(m => m.before !== m.after);
  if (!months.length && report) overview.push(block('Sản lượng các tháng không đổi'));
  if (months.length) overview.push({ type: 'FactSet', facts: months.map(({month,before,after}) => ({
    title: month.split('-').reverse().join('/'),
    value: before === null ? `${n(after)} lượt` : `${n(before)} → ${n(after)} lượt (${after > before ? '+' : ''}${n(after - before)})`,
  })) });
  if (s.skippedChangedDays) overview.push(block(`${n(s.skippedChangedDays)} ngày vận hành có thay đổi không áp dụng do lịch ngày quản lý`, { color: 'Warning' }));
  const notes = clean(s.publishNotes);
  if (notes) overview.push(block(`Ghi chú: ${notes}`));

  const pages: Block[][] = [overview];
  const limit = 24 * 1024;
  // Each subsequent block contributes its JSON bytes and one comma.
  const overhead = size(envelope([heading(' · Phần 9999999999/9999999999')]));
  let used = overhead + size(overview) - 1;
  if (used > limit) throw new Error('Teams overview exceeds payload budget');
  function appendItem(item: Block[]) {
    const bytes = size(item) - 1;
    if (bytes + overhead > limit) throw new Error('Teams item exceeds payload budget');
    if (used + bytes > limit) {
      pages.push([]);
      used = overhead;
    }
    pages[pages.length - 1].push(...item);
    used += bytes;
  }
  for (const c of s.carriers) appendItem([block(`${c.airline}: ${n(c.designators)} số hiệu · ${n(c.movements)} lượt`)]);
  for (const [i, item] of (report?.items ?? []).entries()) {
    const label = report?.items.length === 1 ? clean(item.title) : `${i + 1}. ${clean(item.title)}`;
    const itemTitle = (continued: boolean) => block(label + (continued ? ' (tiếp theo)' : ''),
      { separator: true, weight: 'Bolder', spacing: 'Medium', color: 'Accent' });
    const maxBody = limit - overhead - size(itemTitle(true)) - 1;
    let chunk = [itemTitle(false)];
    let bytes = 0;
    for (const line of item.lines) {
      let rest = clean(line);
      while (rest) {
        let end = Math.min(rest.length, maxBody);
        while (end > 0 && size(block(rest.slice(0, end))) + 1 > maxBody) end = Math.floor(end / 2);
        if (end < rest.length) {
          const space = rest.lastIndexOf(' ', end);
          if (space > 0) end = space;
          else if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
        }
        if (end <= 0) throw new Error('Teams heading exceeds payload budget');
        const row = block(rest.slice(0, end));
        const length = size(row) + 1;
        if (bytes + length > maxBody) {
          // Only split a flight once we know it cannot fit on a fresh card.
          if (used + size(chunk) - 1 > limit) {
            let room = limit - used - size(chunk[0]) - 1;
            let cut = 1;
            while (cut < chunk.length && (room -= size(chunk[cut]) + 1) >= 0) cut++;
            if (cut > 1) {
              appendItem(chunk.slice(0, cut));
              chunk = [itemTitle(true), ...chunk.slice(cut)];
              bytes = size(chunk) - size([chunk[0]]);
            }
          }
          if (bytes + length > maxBody) {
            appendItem(chunk);
            chunk = [itemTitle(true)];
            bytes = 0;
          }
        }
        chunk.push(row);
        bytes += length;
        rest = rest.slice(end).trimStart();
      }
    }
    appendItem(chunk);
  }
  return pages.map((page, i) => envelope([heading(pages.length > 1 ? ` · Phần ${i + 1}/${pages.length}` : ''), ...page]));
}
