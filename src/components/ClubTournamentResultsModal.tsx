import { useEffect, useRef, useState } from 'react';
import { Loader2, Save, Trophy, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import type { ClubLeagueConfrontation, ClubLeaguePlayer, ClubLeagueTeam } from '../lib/supabase';
import { duoMatchSets } from '../lib/clubLeagueStandings';
import { buildClubTournamentStandings } from '../lib/clubTournamentRules';
import { syncClubTournamentRatings } from '../lib/clubTournamentRating';

type Props = {
  confrontation: ClubLeagueConfrontation;
  homeTeam: ClubLeagueTeam | null | undefined;
  awayTeam: ClubLeagueTeam | null | undefined;
  teams: Array<ClubLeagueTeam & { club_league_players?: ClubLeaguePlayer[] }>;
  nextMatchdayId: string | null;
  canAssignJoker: boolean;
  canSaveResults: boolean;
  onClose: () => void;
  onSuccess: () => void;
};

type DuoScores = {
  homeSet1: string;
  awaySet1: string;
  homeSet2: string;
  awaySet2: string;
  homeStb: string;
  awayStb: string;
};

const emptyDuo = (): DuoScores => ({
  homeSet1: '',
  awaySet1: '',
  homeSet2: '',
  awaySet2: '',
  homeStb: '',
  awayStb: '',
});

function needsStb(d: DuoScores) {
  if (!d.homeSet1 || !d.awaySet1 || !d.homeSet2 || !d.awaySet2) return false;
  const result = duoMatchSets(
    Number(d.homeSet1),
    Number(d.awaySet1),
    Number(d.homeSet2),
    Number(d.awaySet2),
    null,
    null,
  );
  return result.winner == null;
}

async function refreshClubTournamentStandings(tournamentId: string, categoryId: string | null) {
  const [{ data: teams }, { data: completed }] = await Promise.all([
    supabase.from('club_league_teams').select('id').eq('tournament_id', tournamentId),
    supabase
      .from('club_league_confrontations')
      .select('id, home_team_id, away_team_id, winner_team_id')
      .eq('tournament_id', tournamentId)
      .eq('status', 'completed'),
  ]);
  const confrontationIds = (completed || []).map((row) => row.id);
  const { data: results } = confrontationIds.length
    ? await supabase
        .from('club_tournament_results')
        .select('confrontation_id, home_set1, away_set1, home_set2, away_set2, home_stb, away_stb')
        .in('confrontation_id', confrontationIds)
    : { data: [] as Array<{
        confrontation_id: string;
        home_set1: number | null;
        away_set1: number | null;
        home_set2: number | null;
        away_set2: number | null;
        home_stb: number | null;
        away_stb: number | null;
      }> };

  const setsByConfrontation = new Map<string, { home: number; away: number }>();
  for (const row of results || []) {
    if (
      row.home_set1 == null ||
      row.away_set1 == null ||
      row.home_set2 == null ||
      row.away_set2 == null
    ) {
      continue;
    }
    const scored = duoMatchSets(
      row.home_set1,
      row.away_set1,
      row.home_set2,
      row.away_set2,
      row.home_stb,
      row.away_stb,
    );
    const current = setsByConfrontation.get(row.confrontation_id) || { home: 0, away: 0 };
    current.home += scored.homeSets;
    current.away += scored.awaySets;
    setsByConfrontation.set(row.confrontation_id, current);
  }

  const ranked = buildClubTournamentStandings(
    (teams || []).map((team) => team.id),
    (completed || [])
      .filter((row) => row.home_team_id && row.away_team_id)
      .map((row) => ({
        homeTeamId: row.home_team_id as string,
        awayTeamId: row.away_team_id as string,
        winnerTeamId: row.winner_team_id,
        homeSetsWon: setsByConfrontation.get(row.id)?.home || 0,
        awaySetsWon: setsByConfrontation.get(row.id)?.away || 0,
      })),
  );

  for (const row of ranked) {
    const { error } = await supabase.from('club_league_standings').upsert(
      {
        tournament_id: tournamentId,
        category_id: categoryId,
        team_id: row.teamId,
        played: row.played,
        won: row.won,
        lost: row.lost,
        sets_won: row.setsWon,
        sets_lost: row.setsLost,
        sets_diff: row.setsDiff,
        points: row.points,
        position: row.position,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'tournament_id,team_id' },
    );
    if (error) throw error;
  }
}

export default function ClubTournamentResultsModal({
  confrontation,
  homeTeam,
  awayTeam,
  teams,
  nextMatchdayId,
  canAssignJoker,
  canSaveResults,
  onClose,
  onSuccess,
}: Props) {
  const [needed, setNeeded] = useState(0);
  const [scores, setScores] = useState<DuoScores[]>([]);
  const [jokerTeamId, setJokerTeamId] = useState<string | null>(null);
  const [jokerOrder, setJokerOrder] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<'home' | 'away' | 'tie' | null>(null);
  const [winnerText, setWinnerText] = useState('');
  const [winnerDoubles, setWinnerDoubles] = useState<Array<{ duo_order: number; label: string }>>([]);
  const [chosenJoker, setChosenJoker] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const teamsRef = useRef(teams);
  teamsRef.current = teams;
  const homeTeamRef = useRef(homeTeam);
  homeTeamRef.current = homeTeam;
  const awayTeamRef = useRef(awayTeam);
  awayTeamRef.current = awayTeam;

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      const [{ data: neededData }, { data: existing }, { data: joker }] = await Promise.all([
        supabase.rpc('club_tournament_doubles_needed', { p_tournament_id: confrontation.tournament_id }),
        supabase
          .from('club_tournament_results')
          .select('*')
          .eq('confrontation_id', confrontation.id)
          .order('duo_order'),
        confrontation.matchday_id
          ? supabase
              .from('club_tournament_jokers')
              .select('winning_team_id, beneficiary_duo_order')
              .eq('applied_matchday_id', confrontation.matchday_id)
              .maybeSingle()
          : Promise.resolve({ data: null }),
      ]);
      const count = Number(neededData) || 0;
      setNeeded(count);
      setJokerTeamId(joker?.winning_team_id || null);
      setJokerOrder(joker?.beneficiary_duo_order || null);
      setScores(
        Array.from({ length: count }, (_, index) => {
          const row = (existing || []).find((item) => item.duo_order === index + 1);
          if (!row) return emptyDuo();
          return {
            homeSet1: row.home_set1 == null ? '' : String(row.home_set1),
            awaySet1: row.away_set1 == null ? '' : String(row.away_set1),
            homeSet2: row.home_set2 == null ? '' : String(row.home_set2),
            awaySet2: row.away_set2 == null ? '' : String(row.away_set2),
            homeStb: row.home_stb == null ? '' : String(row.home_stb),
            awayStb: row.away_stb == null ? '' : String(row.away_stb),
          };
        }),
      );
      if (confrontation.status === 'completed') {
        if (!confrontation.winner_team_id) {
          setOutcome('tie');
          setWinnerText('');
        } else if (confrontation.winner_team_id === confrontation.home_team_id) {
          setOutcome('home');
          setWinnerText(`${homeTeamRef.current?.name || 'A equipa da casa'} ganhou a jornada, ${confrontation.home_duos_won ?? 0}-${confrontation.away_duos_won ?? 0} em duplas.`);
        } else {
          setOutcome('away');
          setWinnerText(`${awayTeamRef.current?.name || 'A equipa de fora'} ganhou a jornada, ${confrontation.away_duos_won ?? 0}-${confrontation.home_duos_won ?? 0} em duplas.`);
        }

        if (confrontation.winner_team_id && nextMatchdayId) {
          const { data: doubles } = await supabase
            .from('club_tournament_doubles')
            .select('duo_order, player1_id, player2_id')
            .eq('matchday_id', nextMatchdayId)
            .eq('team_id', confrontation.winner_team_id)
            .order('duo_order');
          const roster = teamsRef.current.find((team) => team.id === confrontation.winner_team_id)?.club_league_players || [];
          const nameOf = (id: string) => roster.find((player) => player.id === id)?.name || 'Jogador';
          setWinnerDoubles(
            (doubles || []).map((row) => ({
              duo_order: row.duo_order,
              label: `Dupla ${row.duo_order}: ${nameOf(row.player1_id)} e ${nameOf(row.player2_id)}`,
            })),
          );
        }
      }
      setLoading(false);
    };
    void load();
    // `teams` muda de referência a cada poll de 8s. Recarregar aqui apagava os sets
    // que o organizador estava a escrever e impedia gravar o resultado.
  }, [confrontation.id, confrontation.matchday_id, confrontation.status, confrontation.tournament_id, confrontation.winner_team_id, confrontation.home_team_id, confrontation.home_duos_won, confrontation.away_duos_won, nextMatchdayId]);

  const save = async () => {
    setError('');
    if (!homeTeam || !awayTeam) {
      setError('Faltam as duas equipas. Volta ao torneio e confirma que ambas existem.');
      return;
    }
    const payload = [];
    for (let index = 0; index < scores.length; index += 1) {
      const row = scores[index];
      if (!row.homeSet1 || !row.awaySet1 || !row.homeSet2 || !row.awaySet2) {
        setError(`Preenche os 2 sets da Dupla ${index + 1}. Se o jogo começou 1-0 por causa do joker, o resultado do 1.º set já deve incluir esse jogo.`);
        return;
      }
      if (needsStb(row) && (!row.homeStb || !row.awayStb)) {
        setError(`A Dupla ${index + 1} ficou 1-1 nos sets. Preenche o Super TB.`);
        return;
      }
      payload.push({
        duo_order: index + 1,
        home_set1: Number(row.homeSet1),
        away_set1: Number(row.awaySet1),
        home_set2: Number(row.homeSet2),
        away_set2: Number(row.awaySet2),
        home_stb: needsStb(row) ? Number(row.homeStb) : null,
        away_stb: needsStb(row) ? Number(row.awayStb) : null,
      });
    }

    if (!canSaveResults) {
      setError('Só o organizador grava os resultados. O capitão da equipa vencedora escolhe o joker depois.');
      return;
    }
    if (saving) return;
    setSaving(true);
    const { data, error: rpcError } = await supabase.rpc('save_club_tournament_results', {
      p_confrontation_id: confrontation.id,
      p_results: payload,
    });
    if (!rpcError) {
      try {
        await syncClubTournamentRatings(confrontation.tournament_id, confrontation.id);
      } catch (ratingError: unknown) {
        const msg = ratingError instanceof Error ? ratingError.message : 'Não foi possível actualizar o nível.';
        setSaving(false);
        setError(`${msg} O resultado ficou gravado. Grava outra vez para repetir o nível sem duplicar.`);
        return;
      }
    }
    setSaving(false);
    if (rpcError) {
      const msg = rpcError.message || '';
      if (msg.includes('lineups_incomplete')) {
        setError('A jornada ainda não está fechada. Os dois capitães têm de submeter, ou o organizador tem de forçar o fecho, antes dos resultados.');
      } else if (msg.includes('result_incomplete')) {
        setError('Há um resultado incompleto. Preenche os sets e, se ficarem 1-1, o Super TB.');
      } else {
        setError(`${msg} Corrige os resultados e grava outra vez.`);
      }
      return;
    }

    const nextOutcome = data === 'tie' || data === 'home' || data === 'away' ? data : null;
    setOutcome(nextOutcome);
    try {
      await refreshClubTournamentStandings(confrontation.tournament_id, confrontation.category_id);
    } catch (standingsError: unknown) {
      const msg = standingsError instanceof Error ? standingsError.message : 'Não foi possível actualizar a classificação.';
      setError(`${msg} O resultado ficou gravado. Abre a classificação e confirma, ou grava o resultado outra vez.`);
    }
    if (nextOutcome === 'tie') {
      setWinnerText('');
      setError('A jornada terminou empatada. Não há joker. O vencedor do dérbi só se decide no fim, pelos jogos ganhos.');
      return;
    }

    const homeWon = payload.filter((row) => {
      const scored = duoMatchSets(row.home_set1, row.away_set1, row.home_set2, row.away_set2, row.home_stb, row.away_stb);
      return scored.winner === 'home';
    }).length;
    const winnerName = nextOutcome === 'home' ? homeTeam.name : awayTeam.name;
    setWinnerText(`${winnerName} ganhou a jornada, ${Math.max(homeWon, payload.length - homeWon)}-${Math.min(homeWon, payload.length - homeWon)} em duplas.`);

    if (nextMatchdayId && confrontation.matchday_id) {
      const winnerId = nextOutcome === 'home' ? homeTeam.id : awayTeam.id;
      const { data: doubles } = await supabase
        .from('club_tournament_doubles')
        .select('duo_order, player1_id, player2_id')
        .eq('matchday_id', nextMatchdayId)
        .eq('team_id', winnerId)
        .order('duo_order');
      const roster = teams.find((team) => team.id === winnerId)?.club_league_players || [];
      const nameOf = (id: string) => roster.find((player) => player.id === id)?.name || 'Jogador';
      setWinnerDoubles(
        (doubles || []).map((row) => ({
          duo_order: row.duo_order,
          label: `Dupla ${row.duo_order}: ${nameOf(row.player1_id)} e ${nameOf(row.player2_id)}`,
        })),
      );
    }
  };

  const assignJoker = async () => {
    if (!confrontation.matchday_id || !chosenJoker) {
      setError('Escolhe uma dupla da equipa que ganhou. Essa dupla começa a jornada seguinte a ganhar 1-0.');
      return;
    }
    setSaving(true);
    const { error: rpcError } = await supabase.rpc('assign_club_tournament_joker', {
      p_from_matchday_id: confrontation.matchday_id,
      p_duo_order: Number(chosenJoker),
    });
    setSaving(false);
    if (rpcError) {
      const msg = rpcError.message || '';
      if (msg.includes('matchday_tie')) {
        setError('A jornada empatou. Não escolhas joker enquanto o desempate não estiver definido.');
      } else if (msg.includes('next_lineup_missing')) {
        setError('A equipa vencedora ainda não gravou as duplas da jornada seguinte. O capitão tem de as gravar antes de escolher o joker.');
      } else {
        setError(`${msg} Escolhe outra vez a dupla que recebe o joker.`);
      }
      return;
    }
    onSuccess();
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-3 sm:p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto overflow-x-hidden">
        <div className="flex items-center justify-between p-4 border-b">
          <div>
            <h2 className="text-xl font-semibold flex items-center gap-2">
              <Trophy className="w-5 h-5 text-amber-500" />
              Resultado da jornada
            </h2>
            <p className="text-base text-gray-700">
              {homeTeam?.name || 'Casa'} vs {awayTeam?.name || 'Fora'} · {needed} duplas
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 hover:bg-gray-100 rounded">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          {winnerText && <div className="bg-emerald-50 text-emerald-900 text-base px-3 py-3 rounded-lg leading-relaxed">{winnerText}</div>}
          {error && <div className="bg-red-50 text-red-800 text-base px-3 py-3 rounded-lg leading-relaxed">{error}</div>}
          {loading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
            </div>
          ) : (
            scores.map((row, index) => {
              const jokerHere =
                jokerOrder === index + 1 &&
                (jokerTeamId === homeTeam?.id || jokerTeamId === awayTeam?.id);
              const jokerName = jokerTeamId === homeTeam?.id ? homeTeam?.name : awayTeam?.name;
              return (
                <div key={index} className="border rounded-lg p-3 space-y-2">
                  <p className="text-lg font-semibold">Dupla {index + 1}</p>
                  {jokerHere && (
                    <p className="text-base text-emerald-800 bg-emerald-50 rounded-lg px-3 py-2">
                      Joker: a Dupla {index + 1} de {jokerName} começa este jogo a ganhar 1-0. O resultado do 1.º set já deve incluir esse jogo.
                    </p>
                  )}
                  {([
                    ['1.º set', 'homeSet1', 'awaySet1'],
                    ['2.º set', 'homeSet2', 'awaySet2'],
                  ] as const).map(([label, homeKey, awayKey]) => (
                    <div key={label} className="flex items-center gap-2 text-base">
                      <span className="w-20 text-gray-600">{label}</span>
                      <input
                        type="number"
                        min={0}
                        value={row[homeKey]}
                        onChange={(e) =>
                          setScores((prev) =>
                            prev.map((item, i) => (i === index ? { ...item, [homeKey]: e.target.value } : item)),
                          )
                        }
                        disabled={!canSaveResults}
                        className="w-16 border rounded px-2 py-2 text-center text-lg disabled:bg-gray-50"
                      />
                      <span>-</span>
                      <input
                        type="number"
                        min={0}
                        value={row[awayKey]}
                        onChange={(e) =>
                          setScores((prev) =>
                            prev.map((item, i) => (i === index ? { ...item, [awayKey]: e.target.value } : item)),
                          )
                        }
                        disabled={!canSaveResults}
                        className="w-16 border rounded px-2 py-2 text-center text-lg disabled:bg-gray-50"
                      />
                    </div>
                  ))}
                  {needsStb(row) && (
                    <div className="flex items-center gap-2 text-base">
                      <span className="w-20 text-amber-800">Super TB</span>
                      <input
                        type="number"
                        min={0}
                        value={row.homeStb}
                        onChange={(e) =>
                          setScores((prev) =>
                            prev.map((item, i) => (i === index ? { ...item, homeStb: e.target.value } : item)),
                          )
                        }
                        disabled={!canSaveResults}
                        className="w-16 border rounded px-2 py-2 text-center text-lg disabled:bg-gray-50"
                      />
                      <span>-</span>
                      <input
                        type="number"
                        min={0}
                        value={row.awayStb}
                        onChange={(e) =>
                          setScores((prev) =>
                            prev.map((item, i) => (i === index ? { ...item, awayStb: e.target.value } : item)),
                          )
                        }
                        disabled={!canSaveResults}
                        className="w-16 border rounded px-2 py-2 text-center text-lg disabled:bg-gray-50"
                      />
                    </div>
                  )}
                </div>
              );
            })
          )}

          {outcome === 'tie' && (
            <div className="bg-amber-50 text-amber-950 text-base px-3 py-3 rounded-lg leading-relaxed">
              Empate nesta jornada. Não há joker. O empate da jornada mantém-se; o vencedor do dérbi usa o total de jogos ganhos.
            </div>
          )}

          {outcome && outcome !== 'tie' && nextMatchdayId && canAssignJoker && (
            <div className="border rounded-lg p-3 space-y-2">
              <p className="text-lg font-semibold">Joker</p>
              <p className="text-base text-gray-700 leading-relaxed">
                A equipa que ganhou escolhe uma das suas duplas. Essa dupla começa o jogo da jornada seguinte a ganhar 1-0.
              </p>
              {winnerDoubles.length === 0 ? (
                <p className="text-base text-amber-900">
                  A equipa vencedora ainda não tem duplas gravadas na jornada seguinte. O capitão tem de as gravar primeiro.
                </p>
              ) : (
                <select
                  value={chosenJoker}
                  onChange={(e) => setChosenJoker(e.target.value)}
                  className="w-full border rounded-lg px-3 py-3 text-base"
                >
                  <option value="">Escolher dupla</option>
                  {winnerDoubles.map((duo) => (
                    <option key={duo.duo_order} value={duo.duo_order}>
                      {duo.label}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                disabled={saving || !chosenJoker}
                onClick={assignJoker}
                className="px-4 py-3 text-base bg-emerald-600 text-white rounded-lg disabled:opacity-50"
              >
                Dar joker a esta dupla
              </button>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 p-4 border-t">
          <button type="button" onClick={onClose} className="px-4 py-3 text-base border rounded-lg">
            Fechar
          </button>
          {canSaveResults && (
            <button
              type="button"
              disabled={saving || loading}
              onClick={save}
              className="px-4 py-3 text-base rounded-lg bg-emerald-600 text-white inline-flex items-center gap-2 disabled:opacity-50"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Guardar resultados
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
