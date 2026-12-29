import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Save, Sparkles, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import type { ClubLeagueConfrontation, ClubLeaguePlayer, ClubLeagueTeam } from '../lib/supabase';
import {
  clubTournamentPairKey,
  clubTournamentRosterMessage,
  clubTournamentUniquePairLimit,
  repeatedPartnerMessage,
  suggestClubTournamentPairs,
} from '../lib/clubTournamentRules';

type Props = {
  confrontation: ClubLeagueConfrontation;
  team: ClubLeagueTeam;
  courts: number;
  teams: Array<ClubLeagueTeam & { club_league_players?: ClubLeaguePlayer[] }>;
  matchdayLabel: string;
  matchdayCount: number;
  isOrganizer?: boolean;
  onClose: () => void;
  onSuccess: () => void;
};

type Pair = { player1_id: string; player2_id: string };

export default function ClubTournamentLineupModal({
  confrontation,
  team,
  courts,
  teams,
  matchdayLabel,
  matchdayCount,
  isOrganizer = false,
  onClose,
  onSuccess,
}: Props) {
  const players = useMemo(
    () => [...(team.club_league_players || [])].sort((a, b) => a.player_order - b.player_order),
    [team.club_league_players],
  );
  const [needed, setNeeded] = useState(0);
  const [pairs, setPairs] = useState<Pair[]>([]);
  const [usedPartners, setUsedPartners] = useState<Set<string>>(new Set());
  const [levels, setLevels] = useState<Record<string, number>>({});
  const [locked, setLocked] = useState(false);
  const [closed, setClosed] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const playersRef = useRef(players);
  playersRef.current = players;

  const rosterMessage = clubTournamentRosterMessage({
    courts,
    teams: teams.map((item) => ({
      name: item.name,
      players: item.club_league_players?.length || 0,
    })),
  });

  const levelOf = (id: string) => {
    if (id in levels) return levels[id];
    return Number(players.find((player) => player.id === id)?.fpp_points) || 0;
  };
  const formatLevel = (value: number) => (Math.round(value * 100) / 100).toFixed(2).replace(/\.?0+$/, '');

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      setError('');
      const roster = playersRef.current;
      const accountIds = roster.map((player) => player.player_account_id).filter((id): id is string => !!id);
      const [{ data: neededData }, { data: closedData }, { data: startedData }, { data: current }, { data: previous }, accountsRes] = await Promise.all([
        supabase.rpc('club_tournament_doubles_needed', { p_tournament_id: confrontation.tournament_id }),
        confrontation.matchday_id
          ? supabase.rpc('club_tournament_matchday_closed', { p_matchday_id: confrontation.matchday_id })
          : Promise.resolve({ data: false }),
        confrontation.matchday_id
          ? supabase.rpc('club_tournament_matchday_started', { p_matchday_id: confrontation.matchday_id })
          : Promise.resolve({ data: false }),
        supabase
          .from('club_tournament_doubles')
          .select('duo_order, player1_id, player2_id, is_locked')
          .eq('matchday_id', confrontation.matchday_id)
          .eq('team_id', team.id)
          .order('duo_order'),
        supabase
          .from('club_tournament_doubles')
          .select('matchday_id, player1_id, player2_id')
          .eq('team_id', team.id),
        accountIds.length
          ? supabase.from('player_accounts').select('id, level').in('id', accountIds)
          : Promise.resolve({ data: [] as Array<{ id: string; level: number | null }> }),
      ]);

      const count = Number(neededData) || 0;
      setNeeded(count);
      setClosed(!!closedData);
      setSubmitted((current || []).some((row) => row.is_locked));
      const startMs = confrontation.scheduled_time ? new Date(confrontation.scheduled_time).getTime() : NaN;
      const clockStarted = !Number.isNaN(startMs) && Date.now() >= startMs;
      setLocked(!!startedData || clockStarted || confrontation.status === 'completed');

      const nextLevels: Record<string, number> = {};
      const levelByAccount = new Map((accountsRes.data || []).map((row) => [row.id, Number(row.level)]));
      for (const player of roster) {
        const accountLevel = player.player_account_id ? levelByAccount.get(player.player_account_id) : undefined;
        nextLevels[player.id] = accountLevel != null && Number.isFinite(accountLevel)
          ? accountLevel
          : Number(player.fpp_points) || 0;
      }
      setLevels(nextLevels);

      const used = new Set<string>();
      for (const row of previous || []) {
        if (row.matchday_id !== confrontation.matchday_id) {
          used.add(clubTournamentPairKey(row.player1_id, row.player2_id));
        }
      }
      setUsedPartners(used);

      setPairs(
        Array.from({ length: Math.max(count, 0) }, (_, index) => {
          const row = (current || []).find((item) => item.duo_order === index + 1);
          return {
            player1_id: row?.player1_id || '',
            player2_id: row?.player2_id || '',
          };
        }),
      );
      setLoading(false);
    };
    void load();
    // Não depender da referência de `players`: o poll do torneio recria o plantel
    // e apagava as duplas ainda por gravar.
  }, [confrontation.matchday_id, confrontation.tournament_id, confrontation.scheduled_time, confrontation.status, team.id]);

  const usedIds = new Set(pairs.flatMap((pair) => [pair.player1_id, pair.player2_id]).filter(Boolean));
  const canEdit = !locked;
  const canDraft = canEdit && !closed;
  const pairLimit = clubTournamentUniquePairLimit(players.length);
  const remainingPairs = Math.max(0, pairLimit - usedPartners.size);
  const remainingMatchdays = Math.max(1, matchdayCount);
  const nearLimit = remainingPairs <= needed * remainingMatchdays;

  const validate = () => {
    if (rosterMessage) return rosterMessage;
    if (pairs.some((pair) => !pair.player1_id || !pair.player2_id)) {
      return `Escolhe os dois jogadores de cada uma das ${needed} duplas. Um jogador só pode estar numa dupla nesta jornada.`;
    }
    const ids = pairs.flatMap((pair) => [pair.player1_id, pair.player2_id]);
    if (new Set(ids).size !== ids.length) {
      return 'Há um jogador repetido nesta jornada. Tira-o de uma das duplas e escolhe outro jogador.';
    }
    for (const pair of pairs) {
      if (usedPartners.has(clubTournamentPairKey(pair.player1_id, pair.player2_id))) {
        const a = players.find((player) => player.id === pair.player1_id)?.name || 'Jogador';
        const b = players.find((player) => player.id === pair.player2_id)?.name || 'Jogador';
        return repeatedPartnerMessage(a, b);
      }
    }
    return '';
  };

  const explain = (message: string) => {
    if (message.includes('partner_already_used')) {
      return 'Duas pessoas desta lista já jogaram juntas noutra jornada. Troca o parceiro de uma delas.';
    }
    if (message.includes('lineup_locked')) {
      return 'A hora desta jornada já chegou, ou o resultado já foi lançado. As duplas já não se alteram. Os resultados já jogados ficam guardados.';
    }
    if (message.includes('matchday_closed')) {
      return 'Esta jornada já está fechada. Para alterar, grava de novo as duplas submetidas até à hora do jogo.';
    }
    if (message.includes('player_repeated_in_matchday')) {
      return 'Há um jogador repetido nesta jornada. Um jogador só joga uma vez em cada jornada.';
    }
    if (message.includes('not_enough_players_or_courts')) {
      return rosterMessage || 'Faltam jogadores ou campos. Inscreve mais jogadores ou aumenta os campos.';
    }
    if (message.includes('wrong_double_count')) {
      return `Tens de definir exactamente ${needed} duplas. O número depende dos jogadores inscritos e dos campos.`;
    }
    if (message.includes('not_authorized')) {
      return 'Só o capitão desta equipa, ou o organizador, pode gravar as duplas.';
    }
    return `${message} Corrige as duplas e grava outra vez.`;
  };

  const persist = async (lock: boolean) => {
    if (saving) return;
    setError('');
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    const { error: rpcError } = await supabase.rpc(
      lock ? 'submit_club_tournament_doubles' : 'save_club_tournament_doubles_draft',
      {
        p_matchday_id: confrontation.matchday_id,
        p_team_id: team.id,
        p_pairs: pairs,
      },
    );
    setSaving(false);
    if (rpcError) {
      setError(explain(rpcError.message || ''));
      return;
    }
    onSuccess();
  };

  const suggest = () => {
    const suggested = suggestClubTournamentPairs({
      playerIds: players.map((player) => player.id),
      needed,
      usedPairKeys: usedPartners,
      levelOf,
    });
    if (suggested.length < needed) {
      setError('Não há pares livres suficientes para esta jornada. Um jogador pode voltar a jogar, mas não com o mesmo parceiro.');
      return;
    }
    setError('');
    setPairs(suggested);
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-3 sm:p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto overflow-x-hidden">
        <div className="flex items-start justify-between gap-2 p-4 border-b">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold break-words">Duplas — {team.name}</h2>
            <p className="text-base font-semibold text-gray-900 mt-1">{matchdayLabel}</p>
            <p className="text-base text-gray-700 mt-1 leading-relaxed">
              O capitão pode alterar as duplas submetidas até à hora deste jogo. Depois de um jogo, pode alterar outra vez a jornada seguinte.
              O capitão adversário não vê estas duplas até as duas equipas submeterem, ou até o organizador forçar o fecho.
              Depois disso a app ordena pela soma de nível: a Dupla 1 joga no campo 1 contra a Dupla 1 adversária.
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 hover:bg-gray-100 rounded shrink-0">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className={`text-base px-3 py-3 rounded-lg leading-relaxed ${nearLimit ? 'bg-amber-50 text-amber-950' : 'bg-gray-50 text-gray-800'}`}>
            Duplas únicas restantes: {remainingPairs} de {pairLimit}.
            {nearLimit ? ' Estás perto do limite de pares desta equipa. Escolhe parceiros que ainda não jogaram juntos.' : ' Um jogador pode voltar a jogar, mas nunca com o mesmo parceiro.'}
          </div>
          {rosterMessage && (
            <div className="bg-amber-50 text-amber-950 text-base px-3 py-3 rounded-lg leading-relaxed">{rosterMessage}</div>
          )}
          {locked && (
            <div className="bg-amber-50 text-amber-950 text-base px-3 py-3 rounded-lg leading-relaxed">
              A hora desta jornada já chegou, ou o resultado já foi lançado. As duplas já não se alteram. Os resultados já jogados ficam guardados.
            </div>
          )}
          {!locked && closed && (
            <div className="bg-amber-50 text-amber-950 text-base px-3 py-3 rounded-lg leading-relaxed">
              As duas equipas já estão fechadas nesta jornada. Ainda podes alterar as duplas até à hora do jogo. Depois de gravares, a app volta a ordenar pela soma de nível.
            </div>
          )}
          {!locked && !closed && submitted && (
            <div className="bg-amber-50 text-amber-950 text-base px-3 py-3 rounded-lg leading-relaxed">
              Esta equipa já submeteu. Ainda podes alterar estas duplas até à hora do jogo. O adversário continua sem as ver até também submeter, ou até o organizador forçar o fecho.
            </div>
          )}
          {error && <div className="bg-red-50 text-red-800 text-base px-3 py-3 rounded-lg leading-relaxed">{error}</div>}
          {loading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
            </div>
          ) : (
            pairs.map((pair, index) => (
              <div key={index} className="border rounded-lg p-3 space-y-2">
                <p className="text-lg font-semibold">Dupla {index + 1}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(['player1_id', 'player2_id'] as const).map((slot) => (
                    <select
                      key={slot}
                      disabled={!canEdit || saving}
                      value={pair[slot]}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        const taken = pairs.some((item, i) => {
                          if (i === index) {
                            const other = slot === 'player1_id' ? item.player2_id : item.player1_id;
                            return !!nextId && other === nextId;
                          }
                          return !!nextId && (item.player1_id === nextId || item.player2_id === nextId);
                        });
                        if (taken) {
                          const name = players.find((player) => player.id === nextId)?.name || 'Esse jogador';
                          setError(`${name} já está numa dupla desta jornada. Um jogador só joga uma vez em cada jornada. Escolhe outro jogador.`);
                          return;
                        }
                        setError('');
                        setPairs((prev) =>
                          prev.map((item, i) => (i === index ? { ...item, [slot]: nextId } : item)),
                        );
                      }}
                      className="w-full min-w-0 border rounded-lg px-3 py-3 text-base disabled:bg-gray-50"
                    >
                      <option value="">Jogador</option>
                      {players
                        .filter((player) => player.id === pair[slot] || !usedIds.has(player.id))
                        .map((player) => (
                          <option key={player.id} value={player.id}>
                            {player.name} (nível {formatLevel(levelOf(player.id))})
                          </option>
                        ))}
                    </select>
                  ))}
                </div>
                {pair.player1_id && pair.player2_id && (
                  <p className="text-base text-gray-700">
                    Soma de nível: {formatLevel(levelOf(pair.player1_id) + levelOf(pair.player2_id))}
                  </p>
                )}
              </div>
            ))
          )}
          {canEdit && !loading && (
            <button
              type="button"
              disabled={saving || !!rosterMessage || needed < 1}
              onClick={suggest}
              className="w-full px-4 py-3 text-base border rounded-lg inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              Sugerir duplas válidas
            </button>
          )}
          {isOrganizer && (
            <p className="text-base text-gray-600">O organizador pode gravar e alterar as duplas até à hora deste jogo. Os resultados já jogados não se apagam.</p>
          )}
        </div>

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 p-4 border-t">
          <button type="button" onClick={onClose} className="px-4 py-3 text-base border rounded-lg">
            Fechar
          </button>
          {canEdit && (
            <>
              {canDraft && (
                <button
                  type="button"
                  disabled={saving || loading || !!rosterMessage}
                  onClick={() => void persist(false)}
                  className="px-4 py-3 text-base border rounded-lg disabled:opacity-50"
                >
                  Guardar rascunho
                </button>
              )}
              <button
                type="button"
                disabled={saving || loading || !!rosterMessage}
                onClick={() => void persist(true)}
                className="px-4 py-3 text-base rounded-lg bg-emerald-600 text-white inline-flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                {submitted || closed ? 'Guardar alterações' : 'Submeter duplas'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
