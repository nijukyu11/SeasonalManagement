const MS_PER_DAY = 86400000;

export function dayIndex(isoDate: string): number {
  const jsDay = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return jsDay === 0 ? 6 : jsDay - 1;
}

export function computeDaysOfWeek(dates: string[]): boolean[] {
  const days = [false, false, false, false, false, false, false];
  for (const date of dates) days[dayIndex(date)] = true;
  return days;
}

export function splitIntoCompleteRuns(dates: string[]): string[][] {
  const uniqueDates = [...new Set(dates)].sort();
  const count = uniqueDates.length;
  if (count === 0) return [];
  if (count === 1) return [uniqueDates];

  const calendarDays = uniqueDates.map((date) => new Date(`${date}T00:00:00Z`).getTime() / MS_PER_DAY);
  const weekdays = uniqueDates.map(dayIndex);
  const lastComplete = new Int32Array(count);
  const weekdayCounts = new Int32Array(7);

  // A missing active weekday inside an interval cannot be repaired by
  // extending its end. Cache the longest valid endpoint for every start.
  for (let start = 0; start < count; start++) {
    weekdayCounts.fill(0);
    lastComplete[start] = start;
    for (let end = start; end < count; end++) {
      weekdayCounts[weekdays[end]]++;
      const span = calendarDays[end] - calendarDays[start];
      let complete = true;
      for (let weekday = 0; weekday < 7; weekday++) {
        if (weekdayCounts[weekday] === 0) continue;
        const firstOffset = (weekday - weekdays[start] + 7) % 7;
        const expectedCount = Math.floor((span - firstOffset) / 7) + 1;
        if (weekdayCounts[weekday] !== expectedCount) {
          complete = false;
          break;
        }
      }
      if (!complete) break;
      lastComplete[start] = end;
    }
  }

  const pending: Array<[number, number]> = [[0, count - 1]];
  const phases: Array<[number, number]> = [];
  while (pending.length > 0) {
    const [left, right] = pending.pop()!;
    let bestStart = left;
    let bestEnd = left;
    let bestSpan = 0;
    for (let start = left; start <= right; start++) {
      const end = Math.min(lastComplete[start], right);
      const span = calendarDays[end] - calendarDays[start];
      if (span > bestSpan || (span === bestSpan && end - start > bestEnd - bestStart)) {
        bestStart = start;
        bestEnd = end;
        bestSpan = span;
      }
    }
    // Ascending starts retain the earliest phase when span and count tie.
    phases.push([bestStart, bestEnd]);
    if (left < bestStart) pending.push([left, bestStart - 1]);
    if (bestEnd < right) pending.push([bestEnd + 1, right]);
  }

  return phases.sort((left, right) => left[0] - right[0])
    .map(([start, end]) => uniqueDates.slice(start, end + 1));
}
