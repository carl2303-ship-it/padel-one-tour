export type ClubTournamentPair = {
  player1_id: string;
  player2_id: string;
};

/** Quantidade do Torneio Clubes: vazio ou texto parcial fica como está até sair do campo ou gravar. */
export type ClubTournamentQuantityDraft = number | '';

export function clubTournamentQuantityDraft(raw: string): ClubTournamentQuantityDraft {
  if (raw === '') return '';
  if (!/^\d+$/.test(raw)) return '';
  return Number(raw);
}

/** Mínimo e máximo só ao gravar ou ao sair do campo. Vazio ou inválido volta ao mínimo. */
export function clampClubTournamentQuantity(
  value: ClubTournamentQuantityDraft | string | number | null | undefined,
  min: number,
  max: number,
): number {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function clubTournamentDoublesNeeded(params: {
  courts?: number | null;
  teamPlayerCounts: number[];
}): number {
  const courts = Math.max(1, Number(params.courts) || 1);
  if (params.teamPlayerCounts.length < 2) return 0;
  const minPlayers = Math.min(...params.teamPlayerCounts);
  return Math.min(courts, Math.floor(minPlayers / 2));
}

export function clubTournamentRosterMessage(params: {
  courts?: number | null;
  teams: { name: string; players: number }[];
}): string | null {
  const needed = clubTournamentDoublesNeeded({
    courts: params.courts,
    teamPlayerCounts: params.teams.map((team) => team.players),
  });
  if (needed >= 1) return null;
  const courts = Math.max(1, Number(params.courts) || 1);
  const short = params.teams
    .filter((team) => team.players < 2)
    .map((team) => `${team.name} tem ${team.players}`)
    .join('; ');
  return `Ainda não dá para formar duplas. Cada equipa precisa de pelo menos 2 jogadores e o torneio precisa de pelo menos 1 campo. Agora há ${courts} campo(s)${short ? `. ${short}` : ''}. Inscreve mais jogadores ou aumenta o número de campos.`;
}

export function orderPairsByLevel<T extends ClubTournamentPair>(
  pairs: T[],
  levelOf: (playerId: string) => number,
): Array<T & { level_sum: number }> {
  return pairs
    .map((pair, index) => ({
      ...pair,
      level_sum: levelOf(pair.player1_id) + levelOf(pair.player2_id),
      index,
    }))
    .sort((a, b) => b.level_sum - a.level_sum || a.index - b.index)
    .map(({ index: _index, ...pair }) => pair as T & { level_sum: number });
}

export function repeatedPartnerMessage(
  player1: string,
  player2: string,
): string {
  return `${player1} e ${player2} já jogaram juntos noutra jornada. Escolhe outro parceiro: o mesmo jogador pode voltar a jogar, mas não com o mesmo parceiro.`;
}

export type ClubTournamentStandingRow = {
  teamId: string;
  played: number;
  won: number;
  lost: number;
  setsWon: number;
  setsLost: number;
  points: number;
  setsDiff: number;
  position: number;
};

type StandingMatch = {
  homeTeamId: string;
  awayTeamId: string;
  winnerTeamId: string | null;
  homeSetsWon: number;
  awaySetsWon: number;
};

/** Classificação do Torneio Clubes. Empate conta como jornada jogada, sem vitória inventada. */
export function buildClubTournamentStandings(
  teamIds: string[],
  matches: StandingMatch[],
): ClubTournamentStandingRow[] {
  const map = new Map<string, ClubTournamentStandingRow>();
  for (const id of teamIds) {
    map.set(id, {
      teamId: id,
      played: 0,
      won: 0,
      lost: 0,
      setsWon: 0,
      setsLost: 0,
      points: 0,
      setsDiff: 0,
      position: 0,
    });
  }

  for (const match of matches) {
    const home = map.get(match.homeTeamId);
    const away = map.get(match.awayTeamId);
    if (!home || !away) continue;
    home.played += 1;
    away.played += 1;
    home.setsWon += match.homeSetsWon;
    home.setsLost += match.awaySetsWon;
    away.setsWon += match.awaySetsWon;
    away.setsLost += match.homeSetsWon;
    if (match.winnerTeamId === match.homeTeamId) {
      home.won += 1;
      home.points += 3;
      away.lost += 1;
      away.points += 1;
    } else if (match.winnerTeamId === match.awayTeamId) {
      away.won += 1;
      away.points += 3;
      home.lost += 1;
      home.points += 1;
    }
  }

  const ranked = [...map.values()].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.won !== a.won) return b.won - a.won;
    const aDiff = a.setsWon - a.setsLost;
    const bDiff = b.setsWon - b.setsLost;
    if (bDiff !== aDiff) return bDiff - aDiff;
    if (b.setsWon !== a.setsWon) return b.setsWon - a.setsWon;
    return 0;
  });

  ranked.forEach((row, index) => {
    row.setsDiff = row.setsWon - row.setsLost;
    const prev = ranked[index - 1];
    const tied =
      !!prev &&
      prev.points === row.points &&
      prev.won === row.won &&
      prev.setsWon - prev.setsLost === row.setsDiff &&
      prev.setsWon === row.setsWon;
    row.position = tied ? prev.position : index + 1;
  });

  return ranked;
}
