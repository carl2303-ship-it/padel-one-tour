import { supabase, type Player } from './supabase';
import { normalizePhone, normalizePhoneKey } from './phoneUtils';

const PAGE_SIZE = 1000;
export const ROSTER_PLAYER_ID_PREFIX = 'roster:';

export type OrganizerPickerPlayer = {
  id: Player['id'];
  name: Player['name'];
  email: Player['email'];
  phone_number: string | null;
  tournament_id?: string | null;
  player_account_id?: string | null;
  /** From player_accounts.level (rating), when resolved. */
  level?: number | null;
};

type PlayerRow = OrganizerPickerPlayer;

type PlayerIdentity = {
  name: string;
  email?: string | null;
  phone_number?: string | null;
  player_account_id?: string | null;
};

function normalizeName(name: string): string {
  return name.trim().toLocaleLowerCase('pt').replace(/\s+/g, ' ');
}

function normalizeEmail(email: string | null | undefined): string {
  return email?.trim().toLocaleLowerCase('pt') ?? '';
}

/** Last 9 digits — matches +351 / 351 / national PT formats in lists. */
function phoneIdentityKey(phone: string | null | undefined): string {
  const digits = normalizePhoneKey(phone);
  if (!digits) return '';
  return digits.length >= 9 ? digits.slice(-9) : digits;
}

export function isRosterPlayerId(id: string | null | undefined): boolean {
  return !!id && id.startsWith(ROSTER_PLAYER_ID_PREFIX);
}

export function isSameOrganizerPlayer(
  first: PlayerIdentity,
  second: PlayerIdentity,
): boolean {
  if (
    first.player_account_id &&
    second.player_account_id &&
    first.player_account_id === second.player_account_id
  ) {
    return true;
  }

  const firstPhone = phoneIdentityKey(first.phone_number);
  const secondPhone = phoneIdentityKey(second.phone_number);
  if (firstPhone && secondPhone && firstPhone === secondPhone) return true;

  const firstEmail = normalizeEmail(first.email);
  const secondEmail = normalizeEmail(second.email);
  if (firstEmail && secondEmail && firstEmail === secondEmail) return true;

  const sameName = normalizeName(first.name) === normalizeName(second.name);
  const compatibleEmail = !firstEmail || !secondEmail || firstEmail === secondEmail;
  return sameName && compatibleEmail && (!firstPhone || !secondPhone);
}

function playerScore(player: PlayerRow, preferredTournamentId?: string): number {
  return (
    (player.tournament_id === preferredTournamentId ? 100 : 0) +
    (!isRosterPlayerId(player.id) ? 50 : 0) +
    (player.player_account_id ? 10 : 0) +
    (player.email ? 4 : 0) +
    (normalizePhoneKey(player.phone_number) ? 2 : 0)
  );
}

function mergePlayerRows<T extends PlayerRow>(
  first: T,
  second: T,
  preferredTournamentId?: string,
): T {
  const primary = playerScore(second, preferredTournamentId) > playerScore(first, preferredTournamentId)
    ? second
    : first;
  const fallback = primary === first ? second : first;

  return {
    ...fallback,
    ...primary,
    email: primary.email || fallback.email,
    phone_number: normalizePhone(primary.phone_number || fallback.phone_number) || null,
    player_account_id: primary.player_account_id || fallback.player_account_id,
    level: primary.level ?? fallback.level ?? null,
  };
}

function dedupePlayers<T extends PlayerRow>(
  players: T[],
  preferredTournamentId?: string,
): T[] {
  return players.reduce((unique: T[], player) => {
    const index = unique.findIndex(existing => isSameOrganizerPlayer(existing, player));
    if (index === -1) {
      unique.push({
        ...player,
        phone_number: normalizePhone(player.phone_number) || null,
      });
    } else {
      unique[index] = mergePlayerRows(unique[index], player, preferredTournamentId);
    }
    return unique;
  }, []);
}

export async function getOrganizerTournamentIds(organizerId: string): Promise<string[]> {
  const { data } = await supabase
    .from('tournaments')
    .select('id')
    .eq('user_id', organizerId);
  return data?.map(t => t.id) ?? [];
}

/** Format player_accounts.level for picker labels (e.g. "Nv 3" / "Nv 3.5"). */
export function formatPlayerLevel(level: number | null | undefined): string | null {
  if (level == null || Number.isNaN(Number(level))) return null;
  const n = Number(level);
  return n % 1 === 0 ? `Nv ${n}` : `Nv ${n.toFixed(1)}`;
}

/** Label for assign-player selects: name · Nv X · (phone when needed). */
export function formatPlayerPickerLabel(
  player: {
    name: string;
    phone_number?: string | null;
    level?: number | null;
  },
  options?: { includePhone?: boolean },
): string {
  const parts = [player.name.trim()];
  const levelLabel = formatPlayerLevel(player.level);
  if (levelLabel) parts.push(levelLabel);
  if (options?.includePhone && player.phone_number) {
    parts.push(`(${player.phone_number})`);
  }
  return parts.join(' · ');
}

async function loadAccountMaps(): Promise<{
  byAccountId: Map<string, number>;
  byPhone: Map<string, { id: string; level: number | null }>;
}> {
  const byAccountId = new Map<string, number>();
  const byPhone = new Map<string, { id: string; level: number | null }>();
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from('player_accounts')
      .select('id, phone_number, level')
      .range(from, from + PAGE_SIZE - 1);

    if (error) throw error;
    if (!data?.length) break;

    for (const row of data) {
      const level = row.level == null ? null : Number(row.level);
      if (level != null) byAccountId.set(row.id, level);
      const phoneKey = phoneIdentityKey(row.phone_number);
      if (phoneKey) byPhone.set(phoneKey, { id: row.id, level });
    }

    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return { byAccountId, byPhone };
}

async function enrichPlayersWithAccounts<T extends PlayerRow>(
  players: T[],
): Promise<(T & { level: number | null })[]> {
  if (!players.length) return [];

  const { byAccountId, byPhone } = await loadAccountMaps();

  return players.map((player) => {
    let playerAccountId = player.player_account_id || null;
    let level: number | null = null;

    if (playerAccountId && byAccountId.has(playerAccountId)) {
      level = byAccountId.get(playerAccountId)!;
    } else {
      const phoneKey = phoneIdentityKey(player.phone_number);
      const account = phoneKey ? byPhone.get(phoneKey) : undefined;
      if (account) {
        playerAccountId = playerAccountId || account.id;
        level = account.level;
      }
    }

    return {
      ...player,
      player_account_id: playerAccountId,
      level,
    };
  });
}

async function fetchTournamentPlayers(tournamentIds: string[]): Promise<PlayerRow[]> {
  if (!tournamentIds.length) return [];

  const all: PlayerRow[] = [];
  for (let i = 0; i < tournamentIds.length; i += 50) {
    const batchIds = tournamentIds.slice(i, i + 50);
    let from = 0;
    while (true) {
      const { data, error } = await supabase
        .from('players')
        .select('id, name, email, phone_number, tournament_id, player_account_id')
        .in('tournament_id', batchIds)
        .order('name', { ascending: true })
        .range(from, from + PAGE_SIZE - 1);

      if (error) throw error;
      if (!data?.length) break;

      all.push(...data);
      if (data.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }
  }

  return all;
}

/** CRM roster (Manager → Jogadores). Source of truth for organizer contacts. */
async function fetchOrganizerRosterPlayers(organizerId: string): Promise<PlayerRow[]> {
  const all: PlayerRow[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from('organizer_players')
      .select('id, name, email, phone_number')
      .eq('organizer_id', organizerId)
      .order('name', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (error) throw error;
    if (!data?.length) break;

    for (const row of data) {
      all.push({
        id: `${ROSTER_PLAYER_ID_PREFIX}${row.id}`,
        name: row.name,
        email: row.email,
        phone_number: row.phone_number,
        tournament_id: null,
        player_account_id: null,
      });
    }

    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  return all;
}

function sortPickerPlayers<T extends PlayerRow>(
  players: T[],
  preferredTournamentId?: string,
): T[] {
  return [...players].sort((a, b) => {
    const aPreferred = a.tournament_id === preferredTournamentId ? 0 : 1;
    const bPreferred = b.tournament_id === preferredTournamentId ? 0 : 1;
    if (aPreferred !== bPreferred) return aPreferred - bPreferred;
    return a.name.localeCompare(b.name, 'pt');
  });
}

/**
 * Full organizer picker roster: tournament history players + CRM `organizer_players`.
 * Paginated past PostgREST 1000-row default. Deduped by phone/email/name/account.
 */
export async function fetchAllOrganizerPlayers(
  tournamentIds: string[],
  preferredTournamentId?: string,
  organizerId?: string,
): Promise<OrganizerPickerPlayer[]> {
  const [tournamentPlayers, rosterPlayers] = await Promise.all([
    fetchTournamentPlayers(tournamentIds),
    organizerId ? fetchOrganizerRosterPlayers(organizerId) : Promise.resolve([] as PlayerRow[]),
  ]);

  if (!tournamentPlayers.length && !rosterPlayers.length) return [];

  const merged = dedupePlayers(
    [...tournamentPlayers, ...rosterPlayers],
    preferredTournamentId,
  );
  return sortPickerPlayers(
    await enrichPlayersWithAccounts(merged),
    preferredTournamentId,
  );
}

function matchesPickerQuery(player: PlayerRow, term: string): boolean {
  const normalized = term.trim().toLocaleLowerCase('pt');
  if (!normalized) return true;
  if (player.name.toLocaleLowerCase('pt').includes(normalized)) return true;

  const levelLabel = formatPlayerLevel(player.level)?.toLocaleLowerCase('pt');
  if (levelLabel && levelLabel.includes(normalized)) return true;

  const bareLevel = normalized.replace(/^nv\s*/i, '').trim();
  if (bareLevel && player.level != null) {
    const levelStr = String(player.level);
    if (levelStr === bareLevel || levelStr.startsWith(bareLevel)) return true;
  }

  return false;
}

/** Server-side name search across tournament players + CRM roster. */
export async function searchOrganizerPlayers(
  tournamentIds: string[],
  query: string,
  preferredTournamentId?: string,
  organizerId?: string,
): Promise<OrganizerPickerPlayer[]> {
  const term = query.trim();
  if (term.length < 2) return [];

  const searches: Promise<PlayerRow[]>[] = [];

  if (tournamentIds.length) {
    searches.push(
      (async () => {
        const { data, error } = await supabase
          .from('players')
          .select('id, name, email, phone_number, tournament_id, player_account_id')
          .in('tournament_id', tournamentIds)
          .ilike('name', `%${term}%`)
          .order('name', { ascending: true })
          .limit(200);
        if (error) throw error;
        return data ?? [];
      })(),
    );
  }

  if (organizerId) {
    searches.push(
      (async () => {
        const { data, error } = await supabase
          .from('organizer_players')
          .select('id, name, email, phone_number')
          .eq('organizer_id', organizerId)
          .ilike('name', `%${term}%`)
          .order('name', { ascending: true })
          .limit(200);
        if (error) throw error;
        return (data ?? []).map((row) => ({
          id: `${ROSTER_PLAYER_ID_PREFIX}${row.id}`,
          name: row.name,
          email: row.email,
          phone_number: row.phone_number,
          tournament_id: null,
          player_account_id: null,
        }));
      })(),
    );
  }

  if (!searches.length) return [];

  const chunks = await Promise.all(searches);
  const merged = dedupePlayers(chunks.flat(), preferredTournamentId);
  const enriched = await enrichPlayersWithAccounts(merged);

  // Also allow filtering by level label when the term looks like a level ("3.5", "nv 4").
  const filtered = enriched.filter((player) => matchesPickerQuery(player, term));
  return sortPickerPlayers(filtered, preferredTournamentId);
}
