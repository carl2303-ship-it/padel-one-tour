import type { ScheduledMatch } from './scheduler';

const MAIN_FIRST_ROUNDS = [
  'round_of_128',
  'round_of_64',
  'round_of_32',
  'round_of_16',
  'quarter_final',
  'quarterfinal',
  'semi_final',
  'semifinal',
] as const;

export function isCuadroBRound(round: string | null | undefined): boolean {
  return !!round && round.startsWith('cuadro_b_');
}

export function cuadroBRoundName(teamsInRound: number): string {
  if (teamsInRound <= 2) return 'cuadro_b_final';
  if (teamsInRound === 4) return 'cuadro_b_semi_final';
  if (teamsInRound === 8) return 'cuadro_b_quarter_final';
  return `cuadro_b_round_of_${teamsInRound}`;
}

export function firstMainKnockoutRound(rounds: string[]): string | null {
  for (const round of MAIN_FIRST_ROUNDS) {
    if (rounds.includes(round)) return round;
  }
  return null;
}

/** Cuadro B: derrotados da primeira ronda do quadro principal, em eliminatória simples. */
export function buildCuadroBMatches(firstRoundMatchCount: number, matchNumberStart: number): ScheduledMatch[] {
  if (firstRoundMatchCount < 2) return [];
  const matches: ScheduledMatch[] = [];
  let matchNumber = matchNumberStart;
  let teamsInRound = firstRoundMatchCount;
  // Emparelhar os derrotados. Se o número for ímpar, o quadro sobe à potência de 2 seguinte.
  let bracket = 1;
  while (bracket < teamsInRound) bracket *= 2;
  teamsInRound = bracket;

  while (teamsInRound >= 2) {
    const round = cuadroBRoundName(teamsInRound);
    const count = teamsInRound / 2;
    for (let i = 0; i < count; i++) {
      matches.push({
        round,
        match_number: matchNumber++,
        team1_id: null,
        team2_id: null,
        scheduled_time: '',
        court: '',
      });
    }
    teamsInRound = count;
  }
  return matches;
}

export function appendCuadroBMatches(matches: ScheduledMatch[]): ScheduledMatch[] {
  const firstRound = firstMainKnockoutRound(matches.map((m) => m.round));
  if (!firstRound) return matches;
  const firstCount = matches.filter((m) => m.round === firstRound).length;
  const nextNumber = matches.reduce((max, m) => Math.max(max, m.match_number || 0), 0) + 1;
  return [...matches, ...buildCuadroBMatches(firstCount, nextNumber)];
}

export function resolveHasCuadroB(
  categoryFlag: boolean | null | undefined,
  tournamentFlag: boolean | null | undefined
): boolean {
  if (categoryFlag === true || categoryFlag === false) return categoryFlag;
  return tournamentFlag === true;
}
