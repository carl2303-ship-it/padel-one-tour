import { supabase } from './supabase';
import { normalizePhone, phonesEqual, normalizePhoneKey } from './phoneUtils';

export type ConflictingTeam = {
  id: string;
  name: string;
  category_id: string | null;
};

export type TeamPlayerConflictOptions = {
  excludeTeamId?: string;
  /** When set, only teams in this category conflict (null = uncategorized). */
  categoryId?: string | null;
  /** If true (default), ignore teams in other categories — dual-category regs are allowed. */
  sameCategoryOnly?: boolean;
};

/** Teams in this tournament that already use any of the given player row IDs. */
export async function findTeamsUsingPlayerIds(
  tournamentId: string,
  playerIds: string[],
  options?: TeamPlayerConflictOptions
): Promise<ConflictingTeam[]> {
  const ids = [...new Set(playerIds.filter(Boolean))];
  if (ids.length === 0) return [];

  let q1 = supabase
    .from('teams')
    .select('id, name, category_id')
    .eq('tournament_id', tournamentId)
    .in('player1_id', ids);
  let q2 = supabase
    .from('teams')
    .select('id, name, category_id')
    .eq('tournament_id', tournamentId)
    .in('player2_id', ids);

  if (options?.excludeTeamId) {
    q1 = q1.neq('id', options.excludeTeamId);
    q2 = q2.neq('id', options.excludeTeamId);
  }

  const [{ data: asP1, error: e1 }, { data: asP2, error: e2 }] = await Promise.all([q1, q2]);
  if (e1) throw e1;
  if (e2) throw e2;

  const byId = new Map<string, ConflictingTeam>();
  for (const row of [...(asP1 || []), ...(asP2 || [])]) {
    byId.set(row.id, row as ConflictingTeam);
  }

  let teams = [...byId.values()];
  const sameCategoryOnly = options?.sameCategoryOnly !== false;
  if (sameCategoryOnly && options && 'categoryId' in options) {
    const cat = options.categoryId ?? null;
    teams = teams.filter((t) => (t.category_id || null) === cat);
  }
  return teams;
}

/**
 * Find teams whose player1/player2 phone matches any of the given numbers.
 * By default only conflicts within the same category (dual-category = 2 fees OK).
 */
export async function findTeamsUsingPhones(
  tournamentId: string,
  phones: string[],
  options?: TeamPlayerConflictOptions
): Promise<ConflictingTeam[]> {
  const normalized = [...new Set(phones.map((p) => normalizePhone(p) || p.trim()).filter(Boolean))];
  if (normalized.length === 0) return [];

  const { data: players, error } = await supabase
    .from('players')
    .select('id, phone_number')
    .eq('tournament_id', tournamentId);
  if (error) throw error;

  const matchingPlayerIds = (players || [])
    .filter((p) => {
      if (!p.phone_number) return false;
      return normalized.some(
        (phone) =>
          phonesEqual(p.phone_number, phone) ||
          normalizePhoneKey(p.phone_number) === normalizePhoneKey(phone)
      );
    })
    .map((p) => p.id as string);

  return findTeamsUsingPlayerIds(tournamentId, matchingPlayerIds, options);
}

export function alreadyRegisteredTeamMessage(teams: ConflictingTeam[]): string {
  if (teams.length === 0) {
    return 'Este jogador já está inscrito numa equipa nesta categoria.';
  }
  const names = teams.map((t) => t.name.trim() || 'Equipa').join(', ');
  return `Este jogador já está inscrito nesta categoria (${names}).`;
}
