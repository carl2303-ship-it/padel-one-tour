/** Rounds that use the optional knockout duration (quartos, meias, final, and related KO). */
export function isKnockoutRound(round: string | null | undefined): boolean {
  if (!round) return false;
  if (round === 'group_stage' || round.startsWith('group_')) return false;
  if (round === 'round_robin' || round.startsWith('round_') || round.startsWith('swiss_')) return false;
  return true;
}

export type DurationSource = {
  match_duration_minutes?: number | null;
  knockout_match_duration_minutes?: number | null;
};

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
    return resolveKnockoutDurationMinutes(tournament, category, fallback);
  }
  return resolveGroupDurationMinutes(tournament, category, fallback);
}

export const MATCH_DURATION_OPTIONS: number[] = [
  ...Array.from({ length: 13 }, (_, i) => i + 8),
  ...Array.from({ length: 20 }, (_, i) => 25 + i * 5),
];
