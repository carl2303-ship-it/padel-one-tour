import { CategoryScheduleEntry } from './supabase';
import { DailySchedule } from './scheduler';

export interface CategoryRRMatch {
  team1_id: string;
  team2_id: string;
  category_id: string;
}

export interface CategoryRRInput {
  categoryId: string;
  categoryName: string;
  /** Round-robin rounds in play order; a team appears at most once per round. */
  rounds: CategoryRRMatch[][];
  durationMinutes: number;
  /** 1-based indices into the tournament court list. Empty = all courts. */
  courtNumbers: number[];
  categorySchedule?: CategoryScheduleEntry[] | null;
}

export interface CategoryRRScheduled extends CategoryRRMatch {
  scheduled_time: string;
  court: string;
  courtNumber: number;
  durationMinutes: number;
}

export interface CategoryRRResult {
  matches: CategoryRRScheduled[];
  warnings: string[];
}

interface Window { start: number; end: number; }

const toMs = (date: string, time: string): number => {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  return new Date(y, mo - 1, d, h, mi || 0, 0, 0).getTime();
};

const buildWindows = (entries: { date: string; start_time: string; end_time: string }[]): Window[] =>
  entries
    .map(e => {
      const start = toMs(e.date, e.start_time);
      let end = toMs(e.date, e.end_time);
      if (end <= start) end += 24 * 60 * 60000;
      return { start, end };
    })
    .sort((a, b) => a.start - b.start);

const fmtTime = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * Event-driven scheduler for team round-robins split into categories that may
 * each have their own time window, match duration and court subset.
 * A court is free again only when its current match ends (that match's own
 * category duration), so categories with different durations interleave
 * without overlapping. Matches that cannot fit inside their category window
 * are still placed at the earliest free time after it and reported as warnings.
 */
export function scheduleCategoryRoundRobin(
  categories: CategoryRRInput[],
  courtNames: string[],
  numberOfCourts: number,
  startDate: string,
  dailyStartTime: string,
  dailyEndTime: string,
  dailySchedules: DailySchedule[] = []
): CategoryRRResult {
  const courtCount = Math.max(numberOfCourts, 1);
  const allCourts = Array.from({ length: courtCount }, (_, i) => i + 1);
  const courtLabel = (n: number) => courtNames[n - 1] || String(n);

  const defaultWindows: Window[] = [];
  {
    const [y, mo, d] = startDate.split('-').map(Number);
    for (let i = 0; i < 60; i++) {
      const day = new Date(y, mo - 1, d + i, 12);
      const dateStr = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
      const ds = dailySchedules.find(s => s.date === dateStr);
      defaultWindows.push(...buildWindows([{
        date: dateStr,
        start_time: ds?.start_time || dailyStartTime,
        end_time: ds?.end_time || dailyEndTime,
      }]));
    }
  }

  interface CatState {
    input: CategoryRRInput;
    durMs: number;
    courts: number[];
    windows: Window[];
    hasOwnWindow: boolean;
    pending: CategoryRRMatch[];
  }

  const states: CatState[] = categories
    .filter(c => c.rounds.some(r => r.length > 0))
    .map(c => {
      const own = c.categorySchedule && c.categorySchedule.length > 0 ? buildWindows(c.categorySchedule) : [];
      const courts = c.courtNumbers.filter(n => n >= 1 && n <= courtCount);
      return {
        input: c,
        durMs: Math.max(1, c.durationMinutes) * 60000,
        courts: courts.length > 0 ? courts : allCourts,
        windows: own.length > 0 ? own : defaultWindows,
        hasOwnWindow: own.length > 0,
        pending: c.rounds.flat(),
      };
    })
    // Categories with fewer courts / longer matches pick first at contested instants.
    .sort((a, b) => a.courts.length - b.courts.length || b.durMs - a.durMs);

  const courtFreeAt = new Map<number, number>();
  const teamFreeAt = new Map<string, number>();
  const gamesPlayed = new Map<string, number>();
  const out: CategoryRRScheduled[] = [];
  const warnings: string[] = [];

  const teamFree = (id: string) => teamFreeAt.get(id) ?? -Infinity;
  const load = (m: CategoryRRMatch) => (gamesPlayed.get(m.team1_id) || 0) + (gamesPlayed.get(m.team2_id) || 0);

  const courtDemand = (court: number, self: CatState) =>
    states.filter(s => s !== self && s.pending.length > 0 && s.courts.includes(court)).length;

  const place = (s: CatState, m: CategoryRRMatch, court: number, t: number) => {
    const end = t + s.durMs;
    courtFreeAt.set(court, end);
    teamFreeAt.set(m.team1_id, end);
    teamFreeAt.set(m.team2_id, end);
    gamesPlayed.set(m.team1_id, (gamesPlayed.get(m.team1_id) || 0) + 1);
    gamesPlayed.set(m.team2_id, (gamesPlayed.get(m.team2_id) || 0) + 1);
    s.pending.splice(s.pending.indexOf(m), 1);
    out.push({
      ...m,
      scheduled_time: new Date(t).toISOString(),
      court: courtLabel(court),
      courtNumber: court,
      durationMinutes: s.input.durationMinutes,
    });
  };

  const tryPlaceOne = (s: CatState, t: number, respectWindow: boolean): boolean => {
    if (s.pending.length === 0) return false;
    if (respectWindow && !s.windows.some(w => w.start <= t && t + s.durMs <= w.end)) return false;
    if (!respectWindow && t < s.windows[0].start) return false;

    const freeCourts = s.courts
      .filter(c => (courtFreeAt.get(c) ?? -Infinity) <= t)
      .sort((a, b) => courtDemand(a, s) - courtDemand(b, s) || a - b);
    if (freeCourts.length === 0) return false;

    let best: CategoryRRMatch | undefined;
    let bestKey: [number, number] = [Infinity, Infinity];
    for (const m of s.pending) {
      const f1 = teamFree(m.team1_id);
      const f2 = teamFree(m.team2_id);
      if (f1 > t || f2 > t) continue;
      const justPlayed = (f1 === t ? 1 : 0) + (f2 === t ? 1 : 0);
      const key: [number, number] = [load(m), justPlayed];
      if (key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) {
        best = m;
        bestKey = key;
      }
    }
    if (!best) return false;
    place(s, best, freeCourts[0], t);
    return true;
  };

  const run = (respectWindow: boolean) => {
    const active = () => states.filter(s => s.pending.length > 0);
    let t = Math.min(...active().map(s => s.windows[0].start));
    for (let guard = 0; guard < 100000 && active().length > 0; guard++) {
      let progress = true;
      while (progress) {
        progress = false;
        for (const s of active()) {
          if (tryPlaceOne(s, t, respectWindow)) progress = true;
        }
      }
      const events: number[] = [];
      courtFreeAt.forEach(v => { if (v > t) events.push(v); });
      teamFreeAt.forEach(v => { if (v > t) events.push(v); });
      for (const s of active()) {
        for (const w of s.windows) {
          if (w.start > t) { events.push(w.start); break; }
        }
      }
      if (events.length === 0) break;
      t = Math.min(...events);
    }
  };

  run(true);

  const overflowStart = out.length;
  if (states.some(s => s.pending.length > 0)) run(false);

  for (const m of out.slice(overflowStart)) {
    const s = states.find(st => st.input.categoryId === m.category_id)!;
    const startMs = new Date(m.scheduled_time).getTime();
    const endMs = startMs + s.durMs;
    const windowText = s.hasOwnWindow
      ? s.windows.map(w => `${fmtTime(w.start)}–${fmtTime(w.end)}`).join(', ')
      : 'horário do torneio';
    warnings.push(
      `${s.input.categoryName}: 1 jogo não coube na janela da categoria (${windowText}); ` +
      `ficou ${fmtTime(startMs)}–${fmtTime(endMs)} no campo "${m.court}".`
    );
  }

  for (const s of states) {
    if (s.pending.length > 0) {
      warnings.push(`${s.input.categoryName}: ${s.pending.length} jogo(s) não foram agendados.`);
    }
  }

  out.sort((a, b) =>
    new Date(a.scheduled_time).getTime() - new Date(b.scheduled_time).getTime() || a.courtNumber - b.courtNumber
  );

  return { matches: out, warnings };
}
