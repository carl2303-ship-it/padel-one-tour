/** Extra hours shown before predicted day start / after predicted day end. */
export const GRID_PAD_BEFORE_MS = 2 * 60 * 60 * 1000;
export const GRID_PAD_AFTER_MS = 3 * 60 * 60 * 1000;

/** Fixed vertical scale: same pixels per hour for every day and every match length. */
export const GRID_PX_PER_HOUR = 240;

/** Visible span of the courts grid when the day window is shorter. */
export const GRID_MIN_SPAN_HOURS = 12;

export type DayScheduleWindow = {
  date: string;
  start_time: string;
  end_time: string;
};

export type CourtsGridMatch = {
  id: string;
  scheduled_time?: string | null;
  court?: string | null;
  match_number?: number | null;
  round?: string | null;
  category_id?: string | null;
};

export type CourtsGridRow<T extends CourtsGridMatch> = {
  time: string;
  timeLabel: string;
  byCourt: Record<string, T[]>;
};

export type CourtsGridDay<T extends CourtsGridMatch> = {
  dayKey: string;
  dayLabel: string;
  courts: string[];
  rows: CourtsGridRow<T>[];
};

export type CourtsGridHourMark = {
  ts: number;
  label: string;
  topPx: number;
};

export type CourtsGridBlock<T extends CourtsGridMatch> = {
  match: T;
  startTs: number;
  durationMinutes: number;
  topPx: number;
  heightPx: number;
};

export type CourtsGridTimelineDay<T extends CourtsGridMatch> = {
  dayKey: string;
  dayLabel: string;
  courts: string[];
  startTs: number;
  endTs: number;
  heightPx: number;
  pxPerHour: number;
  hours: CourtsGridHourMark[];
  blocksByCourt: Record<string, CourtsGridBlock<T>[]>;
};

/** Truncate a timestamp to the local minute. Used as the grid row key. */
export function toMinuteTimestamp(ts: number): number {
  const d = new Date(ts);
  return new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate(),
    d.getHours(),
    d.getMinutes(),
    0,
    0
  ).getTime();
}

export function localDayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatGridTimeLabel(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function resolveDayWindow(
  dayKey: string,
  dailySchedules: DayScheduleWindow[],
  dayStartTime: string,
  dayEndTime: string
): { start: string; end: string } {
  const schedule = dailySchedules.find((s) => s.date === dayKey);
  if (schedule) {
    return {
      start: schedule.start_time || dayStartTime || '09:00',
      end: schedule.end_time || dayEndTime || '21:00',
    };
  }
  return {
    start: dayStartTime || '09:00',
    end: dayEndTime || '21:00',
  };
}

function snapToDurationSlot(ts: number, anchorTs: number, durationMs: number): number {
  const offset = ts - anchorTs;
  const slotIndex = Math.floor(offset / durationMs);
  return anchorTs + slotIndex * durationMs;
}

/**
 * Courts grid: duration slots for empty drop targets, plus a row for every
 * actual match minute so a game is never drawn on a different hour.
 * Kept for callers that still need discrete rows; the UI uses the timeline.
 */
export function buildCourtsGridModel<T extends CourtsGridMatch>(
  list: T[],
  options: {
    matchDurationMinutes: number;
    dayStartTime?: string;
    dayEndTime?: string;
    dailySchedules?: DayScheduleWindow[];
  }
): CourtsGridDay<T>[] {
  const matchDurationMinutes = Math.max(1, options.matchDurationMinutes || 30);
  const dayStartTime = options.dayStartTime || '09:00';
  const dayEndTime = options.dayEndTime || '21:00';
  const dailySchedules = options.dailySchedules || [];
  const durationMs = matchDurationMinutes * 60 * 1000;

  const byDay = new Map<string, T[]>();
  for (const m of list) {
    if (!m.scheduled_time) continue;
    const ts = new Date(m.scheduled_time).getTime();
    if (Number.isNaN(ts)) continue;
    const dayKey = localDayKey(ts);
    if (!byDay.has(dayKey)) byDay.set(dayKey, []);
    byDay.get(dayKey)!.push(m);
  }

  const result: CourtsGridDay<T>[] = [];
  for (const dayKey of [...byDay.keys()].sort()) {
    const dayMatches = byDay.get(dayKey)!;
    const courtSet = new Set<string>();
    dayMatches.forEach((m) => {
      if (m.court && m.court.trim()) courtSet.add(m.court.trim());
    });
    const courts = [...courtSet].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    const [yy, mm, dd] = dayKey.split('-').map(Number);
    const { start: windowStart, end: windowEnd } = resolveDayWindow(
      dayKey,
      dailySchedules,
      dayStartTime,
      dayEndTime
    );
    const [startH, startM] = windowStart.split(':').map(Number);
    const [endH, endM] = windowEnd.split(':').map(Number);
    const anchorTs = new Date(yy, mm - 1, dd, startH || 0, startM || 0, 0, 0).getTime();
    const windowEndTs = new Date(yy, mm - 1, dd, endH || 0, endM || 0, 0, 0).getTime();

    const matchSlots = new Map<string, number>();
    for (const m of dayMatches) {
      const court = (m.court || '').trim();
      if (!court) continue;
      const mTs = new Date(m.scheduled_time!).getTime();
      if (Number.isNaN(mTs)) continue;
      matchSlots.set(m.id, toMinuteTimestamp(mTs));
    }

    const usedTimes = [...matchSlots.values()];
    const paddedMin = snapToDurationSlot(anchorTs - GRID_PAD_BEFORE_MS, anchorTs, durationMs);
    const paddedMax = snapToDurationSlot(windowEndTs + GRID_PAD_AFTER_MS, anchorTs, durationMs);
    let minSlot = paddedMin;
    let maxSlot = paddedMax;
    if (usedTimes.length > 0) {
      minSlot = Math.min(minSlot, ...usedTimes);
      maxSlot = Math.max(maxSlot, ...usedTimes);
    }

    const rowSet = new Set<number>();
    for (let ts = minSlot; ts <= maxSlot; ts += durationMs) {
      rowSet.add(toMinuteTimestamp(ts));
    }
    for (const ts of usedTimes) rowSet.add(ts);
    const slotTimestamps = [...rowSet].sort((a, b) => a - b);
    if (slotTimestamps.length === 0) slotTimestamps.push(minSlot);

    const slotCells = new Map<number, Record<string, T[]>>();
    for (const ts of slotTimestamps) {
      const byCourt: Record<string, T[]> = {};
      courts.forEach((c) => {
        byCourt[c] = [];
      });
      slotCells.set(ts, byCourt);
    }

    const sortedDayMatches = [...dayMatches].sort((a, b) => {
      const ta = new Date(a.scheduled_time!).getTime();
      const tb = new Date(b.scheduled_time!).getTime();
      if (ta !== tb) return ta - tb;
      return (a.match_number || 0) - (b.match_number || 0);
    });

    for (const m of sortedDayMatches) {
      const court = (m.court || '').trim();
      if (!court) continue;
      const slotTs = matchSlots.get(m.id);
      if (slotTs == null) continue;
      const cell = slotCells.get(slotTs);
      if (!cell) continue;
      cell[court].push(m);
    }

    const rows: CourtsGridRow<T>[] = slotTimestamps.map((ts) => ({
      time: new Date(ts).toISOString(),
      timeLabel: formatGridTimeLabel(ts),
      byCourt: slotCells.get(ts)!,
    }));

    const dayLabel = new Date(yy, mm - 1, dd).toLocaleDateString('pt-PT', {
      weekday: 'long',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    result.push({ dayKey, dayLabel, courts, rows });
  }

  return result;
}

function minutesFromMidnight(ts: number): number {
  const d = new Date(ts);
  return d.getHours() * 60 + d.getMinutes();
}

function atLocalMinutes(dayKey: string, totalMinutes: number): number {
  const [yy, mm, dd] = dayKey.split('-').map(Number);
  const dayOffset = Math.floor(totalMinutes / (24 * 60));
  const mins = ((totalMinutes % (24 * 60)) + 24 * 60) % (24 * 60);
  return new Date(yy, mm - 1, dd + dayOffset, Math.floor(mins / 60), mins % 60, 0, 0).getTime();
}

/**
 * Timeline grid: fixed hourly scale. Each match is placed at its scheduled
 * minute (never snapped to a duration slot) and its block height equals
 * that match duration.
 */
export function buildCourtsTimelineModel<T extends CourtsGridMatch>(
  list: T[],
  options: {
    dayStartTime?: string;
    dayEndTime?: string;
    dailySchedules?: DayScheduleWindow[];
    durationOf: (match: T) => number;
    pxPerHour?: number;
    minSpanHours?: number;
  }
): CourtsGridTimelineDay<T>[] {
  const dayStartTime = options.dayStartTime || '09:00';
  const dayEndTime = options.dayEndTime || '21:00';
  const dailySchedules = options.dailySchedules || [];
  const pxPerHour = options.pxPerHour || GRID_PX_PER_HOUR;
  const minSpanHours = options.minSpanHours ?? GRID_MIN_SPAN_HOURS;
  const pxPerMinute = pxPerHour / 60;

  const byDay = new Map<string, T[]>();
  for (const m of list) {
    if (!m.scheduled_time) continue;
    const ts = new Date(m.scheduled_time).getTime();
    if (Number.isNaN(ts)) continue;
    const dayKey = localDayKey(ts);
    if (!byDay.has(dayKey)) byDay.set(dayKey, []);
    byDay.get(dayKey)!.push(m);
  }

  const result: CourtsGridTimelineDay<T>[] = [];
  for (const dayKey of [...byDay.keys()].sort()) {
    const dayMatches = byDay.get(dayKey)!;
    const courtSet = new Set<string>();
    dayMatches.forEach((m) => {
      if (m.court && m.court.trim()) courtSet.add(m.court.trim());
    });
    const courts = [...courtSet].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    const [yy, mm, dd] = dayKey.split('-').map(Number);
    const { start: windowStart, end: windowEnd } = resolveDayWindow(
      dayKey,
      dailySchedules,
      dayStartTime,
      dayEndTime
    );
    const [startH, startM] = windowStart.split(':').map(Number);
    const [endH, endM] = windowEnd.split(':').map(Number);
    let startMin = (startH || 0) * 60 + (startM || 0);
    let endMin = (endH || 0) * 60 + (endM || 0);
    if (endMin <= startMin) endMin += 24 * 60;

    for (const m of dayMatches) {
      const mTs = new Date(m.scheduled_time!).getTime();
      if (Number.isNaN(mTs)) continue;
      const mStart = minutesFromMidnight(mTs);
      const duration = Math.max(1, options.durationOf(m) || 30);
      startMin = Math.min(startMin, mStart);
      endMin = Math.max(endMin, mStart + duration);
    }

    // Align the scale to the hour so labels stay on a fixed grid.
    startMin = Math.floor(startMin / 60) * 60;
    endMin = Math.ceil(endMin / 60) * 60;
    if (endMin - startMin < minSpanHours * 60) {
      endMin = startMin + minSpanHours * 60;
    }

    const startTs = atLocalMinutes(dayKey, startMin);
    const endTs = atLocalMinutes(dayKey, endMin);
    const heightPx = ((endTs - startTs) / 60000) * pxPerMinute;

    const hours: CourtsGridHourMark[] = [];
    for (let ts = startTs; ts <= endTs; ts += 60 * 60 * 1000) {
      hours.push({
        ts,
        label: formatGridTimeLabel(ts),
        topPx: ((ts - startTs) / 60000) * pxPerMinute,
      });
    }

    const blocksByCourt: Record<string, CourtsGridBlock<T>[]> = {};
    courts.forEach((c) => {
      blocksByCourt[c] = [];
    });

    const sortedDayMatches = [...dayMatches].sort((a, b) => {
      const ta = new Date(a.scheduled_time!).getTime();
      const tb = new Date(b.scheduled_time!).getTime();
      if (ta !== tb) return ta - tb;
      return (a.match_number || 0) - (b.match_number || 0);
    });

    for (const m of sortedDayMatches) {
      const court = (m.court || '').trim();
      if (!court || !blocksByCourt[court]) continue;
      const startTsMatch = toMinuteTimestamp(new Date(m.scheduled_time!).getTime());
      const durationMinutes = Math.max(1, options.durationOf(m) || 30);
      blocksByCourt[court].push({
        match: m,
        startTs: startTsMatch,
        durationMinutes,
        topPx: ((startTsMatch - startTs) / 60000) * pxPerMinute,
        heightPx: durationMinutes * pxPerMinute,
      });
    }

    const dayLabel = new Date(yy, mm - 1, dd).toLocaleDateString('pt-PT', {
      weekday: 'long',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    result.push({
      dayKey,
      dayLabel,
      courts,
      startTs,
      endTs,
      heightPx,
      pxPerHour,
      hours,
      blocksByCourt,
    });
  }

  return result;
}

/** Snap a drop Y position on the timeline to a 5-minute mark, never to duration slots. */
export function timelineDropTimestamp(
  dayStartTs: number,
  offsetY: number,
  pxPerHour: number,
  snapMinutes = 5
): number {
  const pxPerMinute = pxPerHour / 60;
  const rawMinutes = offsetY / pxPerMinute;
  const snapped = Math.round(rawMinutes / snapMinutes) * snapMinutes;
  return toMinuteTimestamp(dayStartTs + Math.max(0, snapped) * 60000);
}

/** Row a match occupies: its scheduled minute, not a floored duration slot. */
export function matchGridRowTimestamp(scheduledTime: string): number {
  return toMinuteTimestamp(new Date(scheduledTime).getTime());
}
