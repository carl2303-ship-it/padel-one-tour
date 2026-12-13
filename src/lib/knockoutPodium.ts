/**
 * Pódio de fases finais (knockout): só faz sentido 1º/2º da final
 * e, se existir pequena final, 3º/4º. Não inventa ranking
 * todos-contra-todos a partir de QF/SF/consolação ou stats agregados.
 */

export type KnockoutMatchLike = {
  round?: string | null;
  status?: string | null;
  team1_id?: string | null;
  team2_id?: string | null;
  winner_id?: string | null;
  team1_score_set1?: number | null;
  team2_score_set1?: number | null;
  team1_score_set2?: number | null;
  team2_score_set2?: number | null;
  team1_score_set3?: number | null;
  team2_score_set3?: number | null;
};

export type TeamPodiumEntry = {
  position: number;
  label: string;
  teamId: string;
};

const FINAL_ROUNDS = new Set(['final', 'mixed_final', 'crossed_r3_final']);
const THIRD_PLACE_ROUNDS = new Set(['3rd_place', 'mixed_3rd_place', 'crossed_r3_3rd_place', 'third_place']);

function gamesForSide(match: KnockoutMatchLike, side: 1 | 2): number {
  if (side === 1) {
    return (match.team1_score_set1 || 0) + (match.team1_score_set2 || 0) + (match.team1_score_set3 || 0);
  }
  return (match.team2_score_set1 || 0) + (match.team2_score_set2 || 0) + (match.team2_score_set3 || 0);
}

export function getTeamMatchWinnerLoser(match: KnockoutMatchLike): {
  winnerId: string | null;
  loserId: string | null;
} {
  const t1 = gamesForSide(match, 1);
  const t2 = gamesForSide(match, 2);
  if (t1 > t2) return { winnerId: match.team1_id || null, loserId: match.team2_id || null };
  if (t2 > t1) return { winnerId: match.team2_id || null, loserId: match.team1_id || null };
  const winnerId = match.winner_id || match.team1_id || null;
  const loserId =
    winnerId && winnerId === match.team2_id
      ? match.team1_id || null
      : match.team2_id || null;
  return { winnerId, loserId };
}

function isCompletedTeamMatch(match: KnockoutMatchLike): boolean {
  return match.status === 'completed' && !!match.team1_id && !!match.team2_id;
}

/**
 * Classificação final para formatos com KO (groups_knockout, etc.):
 * apenas campeão, finalista e (opcional) 3º/4º da pequena final.
 */
export function buildTeamsKnockoutPodium(matches: KnockoutMatchLike[]): TeamPodiumEntry[] {
  const completed = matches.filter(isCompletedTeamMatch);
  const finalMatch = completed.find((m) => m.round && FINAL_ROUNDS.has(m.round));
  const thirdPlaceMatch = completed.find((m) => m.round && THIRD_PLACE_ROUNDS.has(m.round));

  const podium: TeamPodiumEntry[] = [];
  const placed = new Set<string>();

  const add = (position: number, label: string, teamId: string | null) => {
    if (!teamId || placed.has(teamId)) return;
    podium.push({ position, label, teamId });
    placed.add(teamId);
  };

  if (finalMatch) {
    const { winnerId, loserId } = getTeamMatchWinnerLoser(finalMatch);
    add(1, '1º - Campeão', winnerId);
    add(2, '2º - Finalista', loserId);
  }

  if (thirdPlaceMatch) {
    const { winnerId, loserId } = getTeamMatchWinnerLoser(thirdPlaceMatch);
    add(3, '3º Lugar', winnerId);
    add(4, '4º Lugar', loserId);
  }

  return podium.sort((a, b) => a.position - b.position);
}

/** Formatos em que a classificação final completa (estilo americano) faz sentido. */
export function formatUsesFullFinalStandings(
  format: string,
  roundRobinType?: string | null
): boolean {
  if (format === 'round_robin') return true;
  if (format === 'swiss_teams') return true;
  // americano individual sem KO
  if (format === 'round_robin' && roundRobinType === 'individual') return true;
  return false;
}

/** Formatos com fases finais onde o pódio KO substitui a tabela agregada. */
export function formatUsesKnockoutPodium(format: string): boolean {
  return (
    format === 'groups_knockout' ||
    format === 'individual_groups_knockout' ||
    format === 'mixed_american' ||
    format === 'single_elimination'
  );
}
