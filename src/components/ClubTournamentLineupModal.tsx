import { useEffect, useMemo, useState } from 'react';
import { Loader2, Save, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import type { ClubLeagueConfrontation, ClubLeaguePlayer, ClubLeagueTeam } from '../lib/supabase';
import { clubTournamentRosterMessage, repeatedPartnerMessage } from '../lib/clubTournamentRules';

type Props = {
  confrontation: ClubLeagueConfrontation;
  team: ClubLeagueTeam;
  courts: number;
  teams: Array<ClubLeagueTeam & { club_league_players?: ClubLeaguePlayer[] }>;
  matchdayLabel: string;
  isOrganizer?: boolean;
  onClose: () => void;
  onSuccess: () => void;
};

type Pair = { player1_id: string; player2_id: string };

function pairKey(a: string, b: string) {
  return [a, b].sort().join(':');
}

export default function ClubTournamentLineupModal({
  confrontation,
  team,
  courts,
  teams,
  matchdayLabel,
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
  const [started, setStarted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const rosterMessage = clubTournamentRosterMessage({
    courts,
    teams: teams.map((item) => ({
      name: item.name,
      players: item.club_league_players?.length || 0,
    })),
  });

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      setError('');
      const [{ data: neededData }, { data: startData }, { data: current }, { data: previous }] = await Promise.all([
        supabase.rpc('club_tournament_doubles_needed', { p_tournament_id: confrontation.tournament_id }),
        supabase.rpc('club_tournament_first_start', { p_tournament_id: confrontation.tournament_id }),
        supabase
          .from('club_tournament_doubles')
          .select('duo_order, player1_id, player2_id')
          .eq('matchday_id', confrontation.matchday_id)
          .eq('team_id', team.id)
          .order('duo_order'),
        supabase
          .from('club_tournament_doubles')
          .select('matchday_id, player1_id, player2_id')
          .eq('team_id', team.id),
      ]);

      const count = Number(neededData) || 0;
      setNeeded(count);
      setStarted(!!startData && new Date(String(startData)).getTime() <= Date.now());

      const used = new Set<string>();
      for (const row of previous || []) {
        if (row.matchday_id !== confrontation.matchday_id) {
          used.add(pairKey(row.player1_id, row.player2_id));
        }
      }
      setUsedPartners(used);

      const next = Array.from({ length: Math.max(count, 0) }, (_, index) => {
        const row = (current || []).find((item) => item.duo_order === index + 1);
        return {
          player1_id: row?.player1_id || '',
          player2_id: row?.player2_id || '',
        };
      });
      setPairs(next);
      setLoading(false);
    };
    void load();
  }, [confrontation.matchday_id, confrontation.tournament_id, team.id]);

  const usedIds = new Set(pairs.flatMap((pair) => [pair.player1_id, pair.player2_id]).filter(Boolean));
  const canEdit = !started;

  const levelOf = (id: string) => Number(players.find((player) => player.id === id)?.fpp_points) || 0;

  const save = async () => {
    setError('');
    if (rosterMessage) {
      setError(rosterMessage);
      return;
    }
    if (pairs.some((pair) => !pair.player1_id || !pair.player2_id)) {
      setError(`Escolhe os dois jogadores de cada uma das ${needed} duplas. Um jogador só pode estar numa dupla nesta jornada.`);
      return;
    }
    const ids = pairs.flatMap((pair) => [pair.player1_id, pair.player2_id]);
    if (new Set(ids).size !== ids.length) {
      setError('Há um jogador repetido nesta jornada. Tira-o de uma das duplas e escolhe outro jogador.');
      return;
    }
    for (const pair of pairs) {
      if (usedPartners.has(pairKey(pair.player1_id, pair.player2_id))) {
        const a = players.find((player) => player.id === pair.player1_id)?.name || 'Jogador';
        const b = players.find((player) => player.id === pair.player2_id)?.name || 'Jogador';
        setError(repeatedPartnerMessage(a, b));
        return;
      }
    }

    setSaving(true);
    const { error: rpcError } = await supabase.rpc('submit_club_tournament_doubles', {
      p_matchday_id: confrontation.matchday_id,
      p_team_id: team.id,
      p_pairs: pairs,
    });
    setSaving(false);
    if (rpcError) {
      const msg = rpcError.message || '';
      if (msg.includes('partner_already_used')) {
        setError('Duas pessoas desta lista já jogaram juntas noutra jornada. Troca o parceiro de uma delas.');
      } else if (msg.includes('tournament_started')) {
        setError('O torneio já começou. As duplas tinham de ficar definidas antes da primeira jornada.');
      } else if (msg.includes('not_enough_players_or_courts')) {
        setError(rosterMessage || 'Faltam jogadores ou campos. Inscreve mais jogadores ou aumenta os campos.');
      } else if (msg.includes('wrong_double_count')) {
        setError(`Tens de definir exactamente ${needed} duplas. O número depende dos jogadores inscritos e dos campos.`);
      } else if (msg.includes('not_authorized')) {
        setError('Só o capitão desta equipa, ou o organizador, pode gravar as duplas.');
      } else {
        setError(`${msg} Corrige as duplas e grava outra vez.`);
      }
      return;
    }
    onSuccess();
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b">
          <div>
            <h2 className="text-xl font-semibold">Duplas — {team.name}</h2>
            <p className="text-base font-semibold text-gray-900 mt-1">{matchdayLabel}</p>
            <p className="text-base text-gray-700 mt-1 leading-relaxed">
              Escolhe os pares. A app ordena: a Dupla 1 é a que tem maior soma de nível Padel1.
              Um jogador pode jogar várias jornadas, mas nunca duas vezes com o mesmo parceiro.
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 hover:bg-gray-100 rounded">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {rosterMessage && (
            <div className="bg-amber-50 text-amber-950 text-base px-3 py-3 rounded-lg leading-relaxed">{rosterMessage}</div>
          )}
          {started && (
            <div className="bg-amber-50 text-amber-950 text-base px-3 py-3 rounded-lg leading-relaxed">
              O torneio já começou. As duplas tinham de ficar definidas antes da primeira jornada.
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
                      disabled={!canEdit}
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
                      className="w-full border rounded-lg px-3 py-3 text-base disabled:bg-gray-50"
                    >
                      <option value="">Jogador</option>
                      {players
                        .filter((player) => player.id === pair[slot] || !usedIds.has(player.id))
                        .map((player) => (
                          <option key={player.id} value={player.id}>
                            {player.name} (nível {levelOf(player.id)})
                          </option>
                        ))}
                    </select>
                  ))}
                </div>
                {pair.player1_id && pair.player2_id && (
                  <p className="text-base text-gray-700">
                    Soma de nível: {levelOf(pair.player1_id) + levelOf(pair.player2_id)}
                  </p>
                )}
              </div>
            ))
          )}
          {isOrganizer && (
            <p className="text-base text-gray-600">O organizador pode gravar se o capitão ainda não o fez.</p>
          )}
        </div>

        <div className="flex justify-end gap-2 p-4 border-t">
          <button type="button" onClick={onClose} className="px-4 py-3 text-base border rounded-lg">
            Fechar
          </button>
          {canEdit && (
            <button
              type="button"
              disabled={saving || loading || !!rosterMessage}
              onClick={save}
              className="px-4 py-3 text-base rounded-lg bg-emerald-600 text-white inline-flex items-center gap-2 disabled:opacity-50"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Gravar e ordenar
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
