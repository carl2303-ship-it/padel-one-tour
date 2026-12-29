/**
 * Motor de classificação do Torneio Clubes: vitória 3, empate 1, derrota 0.
 * A Liga de Clubes continua vitória 3 e derrota 1.
 */
import { buildClubTournamentStandings } from '../src/lib/clubTournamentRules.ts';
import { buildStandingsFromResults } from '../src/lib/clubLeagueStandings.ts';

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const home = 'team-home';
const away = 'team-away';

const win = buildClubTournamentStandings([home, away], [
  { homeTeamId: home, awayTeamId: away, winnerTeamId: home, homeSetsWon: 3, awaySetsWon: 0 },
]);
const winHome = win.find((row) => row.teamId === home)!;
const winAway = win.find((row) => row.teamId === away)!;
assert(winHome.points === 3 && winHome.won === 1 && winHome.drawn === 0 && winHome.lost === 0, 'vitória da casa dá 3 pontos');
assert(winAway.points === 0 && winAway.lost === 1 && winAway.drawn === 0, 'derrota dá 0 pontos');
assert(winHome.played === 1 && winAway.played === 1, 'vitória conta como jogada');

const draw = buildClubTournamentStandings([home, away], [
  { homeTeamId: home, awayTeamId: away, winnerTeamId: null, homeSetsWon: 1, awaySetsWon: 1 },
]);
const drawHome = draw.find((row) => row.teamId === home)!;
const drawAway = draw.find((row) => row.teamId === away)!;
assert(drawHome.played === 1 && drawAway.played === 1, 'empate conta como jornada jogada');
assert(drawHome.drawn === 1 && drawAway.drawn === 1, 'empate aparece nos empates');
assert(drawHome.points === 1 && drawAway.points === 1, 'empate dá 1 ponto a cada equipa');
assert(drawHome.won === 0 && drawAway.won === 0 && drawHome.lost === 0 && drawAway.lost === 0, 'empate não inventa vitória nem derrota');

const combined = buildClubTournamentStandings([home, away], [
  { homeTeamId: home, awayTeamId: away, winnerTeamId: home, homeSetsWon: 3, awaySetsWon: 0 },
  { homeTeamId: home, awayTeamId: away, winnerTeamId: null, homeSetsWon: 1, awaySetsWon: 1 },
]);
const combinedHome = combined.find((row) => row.teamId === home)!;
const combinedAway = combined.find((row) => row.teamId === away)!;
assert(combinedHome.played === 2 && combinedHome.won === 1 && combinedHome.drawn === 1 && combinedHome.lost === 0, 'casa: 1 vitória e 1 empate');
assert(combinedHome.points === 4, 'casa: 3 + 1 = 4');
assert(combinedAway.played === 2 && combinedAway.won === 0 && combinedAway.drawn === 1 && combinedAway.lost === 1, 'fora: 1 derrota e 1 empate');
assert(combinedAway.points === 1, 'fora: 0 + 1 = 1');
assert(combinedHome.position === 1 && combinedAway.position === 2, 'mais pontos fica à frente');

const leagueWin = buildStandingsFromResults([home, away], [
  { homeTeamId: home, awayTeamId: away, winnerTeamId: home, homeSetsWon: 4, awaySetsWon: 2 },
]);
const leagueHome = leagueWin.find((row) => row.teamId === home)!;
const leagueAway = leagueWin.find((row) => row.teamId === away)!;
assert(leagueHome.points === 3, 'Liga: vitória continua a 3 pontos');
assert(leagueAway.points === 1, 'Liga: derrota continua a 1 ponto');

console.log('smoke-club-tournament-standings: ok');
