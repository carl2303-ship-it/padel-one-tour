/** Formats that share the Liga de Clubes engine (teams, captains, 3 doubles). */
export const CLUB_LEAGUE_FORMAT = 'club_league';
export const CLUB_TOURNAMENT_FORMAT = 'club_tournament';

export function isClubEngineFormat(format?: string | null): boolean {
  return format === CLUB_LEAGUE_FORMAT || format === CLUB_TOURNAMENT_FORMAT;
}

export function isClubTournamentFormat(format?: string | null): boolean {
  return format === CLUB_TOURNAMENT_FORMAT;
}

export function isClubLeagueFormat(format?: string | null): boolean {
  return format === CLUB_LEAGUE_FORMAT;
}

/** Torneio Clubes: duas equipas. */
export const CLUB_TOURNAMENT_TEAM_COUNT = 2;

export function clubTournamentCapacity(maxPlayersPerTeam?: number | null): number {
  const max = Number(maxPlayersPerTeam);
  const perTeam = Number.isFinite(max) && max > 0 ? max : 12;
  return CLUB_TOURNAMENT_TEAM_COUNT * perTeam;
}

/** Calendar/dates are managed on the club engine view, not the generic tournament form. */
export function isClubEngineCalendarFormat(format?: string | null): boolean {
  return isClubEngineFormat(format);
}
