/** Rounds that use the optional knockout duration (quartos, meias, final, and related KO). */
export function isKnockoutRound(round: string | null | undefined): boolean {
  if (!round) return false;
  if (round === 'group_stage' || round.startsWith('group_')) return false;
  if (round === 'round_robin' || /^round_\d+$/.test(round) || round.startsWith('swiss_')) return false;
  return true;
}

export type KnockoutRoundDurations = {
  round_of_32?: number | null;
  round_of_16?: number | null;
  quarterfinal?: number | null;
  semifinal?: number | null;
  final?: number | null;
};

export type DurationSource = {
  match_duration_minutes?: number | null;
  knockout_match_duration_minutes?: number | null;
  knockout_round_durations?: KnockoutRoundDurations | null;
};

export const KNOCKOUT_PHASE_KEYS = ['round_of_32', 'round_of_16', 'quarterfinal', 'semifinal', 'final'] as const;
export type KnockoutPhaseKey = (typeof KNOCKOUT_PHASE_KEYS)[number];

/** Fase cuja duração se aplica a esta ronda. Cuadro B usa a fase equivalente. */
export function knockoutPhaseKey(round: string | null | undefined): KnockoutPhaseKey | null {
  if (!round) return null;
  const base = round.startsWith('cuadro_b_') ? round.slice('cuadro_b_'.length) : round;
  if (base === 'round_of_32' || base === 'round_32') return 'round_of_32';
  if (base === 'round_of_16' || base === 'round_16') return 'round_of_16';
  if (base === 'quarterfinal' || base === 'quarter_final' || base === '5th_semi' || base === '5th_semifinal') return 'quarterfinal';
  if (base === 'semifinal' || base === 'semi_final') return 'semifinal';
  if (
    base === 'final' ||
    base === '3rd_place' ||
    base === '5th_place' ||
    base === '7th_place' ||
    base === 'consolation'
  ) {
    return 'final';
  }
  if (base.startsWith('round_of_')) return 'round_of_16';
  return null;
}

function phaseMinutes(source: DurationSource | null | undefined, round: string | null | undefined): number | null {
  const key = knockoutPhaseKey(round);
  if (!key || !source?.knockout_round_durations) return null;
  return positiveMinutes(source.knockout_round_durations[key]);
}

function positiveMinutes(value: number | null | undefined): number | null {
  if (value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n);
}

/** Normal (group / round-robin) duration: category overrides tournament. */
export function resolveGroupDurationMinutes(
  tournament: DurationSource | null | undefined,
  category?: DurationSource | null,
  fallback = 30
): number {
  return (
    positiveMinutes(category?.match_duration_minutes) ??
    positiveMinutes(tournament?.match_duration_minutes) ??
    fallback
  );
}

/**
 * Knockout duration: category knockout, then tournament knockout,
 * then the normal category/tournament duration.
 */
export function resolveKnockoutDurationMinutes(
  tournament: DurationSource | null | undefined,
  category?: DurationSource | null,
  fallback = 30
): number {
  return (
    positiveMinutes(category?.knockout_match_duration_minutes) ??
    positiveMinutes(tournament?.knockout_match_duration_minutes) ??
    resolveGroupDurationMinutes(tournament, category, fallback)
  );
}

export function resolveMatchDurationMinutes(
  round: string | null | undefined,
  tournament: DurationSource | null | undefined,
  category?: DurationSource | null,
  fallback = 30
): number {
  if (isKnockoutRound(round)) {
    return (
      phaseMinutes(category, round) ??
      positiveMinutes(category?.knockout_match_duration_minutes) ??
      phaseMinutes(tournament, round) ??
      resolveKnockoutDurationMinutes(tournament, category, fallback)
    );
  }
  return resolveGroupDurationMinutes(tournament, category, fallback);
}

export const MATCH_DURATION_OPTIONS: number[] = [
  ...Array.from({ length: 13 }, (_, i) => i + 8),
  ...Array.from({ length: 20 }, (_, i) => 25 + i * 5),
];
