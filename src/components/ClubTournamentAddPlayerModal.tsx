import { useEffect, useMemo, useState } from 'react';
import { Loader2, Search, UserPlus, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import type { ClubLeaguePlayer, ClubLeagueTeam } from '../lib/supabase';
import { useAuth } from '../lib/authContext';
import {
  fetchAllOrganizerPlayers,
  formatPlayerLevel,
  getOrganizerTournamentIds,
  type OrganizerPickerPlayer,
} from '../lib/organizerPlayerSearch';
import { isSameRosterPlayer, rosterErrorMessage } from '../lib/clubTournamentRoster';

type TeamWithPlayers = ClubLeagueTeam & { club_league_players: ClubLeaguePlayer[] };

type Props = {
  tournamentId: string;
  team: TeamWithPlayers;
  teams: TeamWithPlayers[];
  maxPlayers: number;
  hasDrafts: boolean;
  onClose: () => void;
  onAdded: (message: string) => void;
};

const VISIBLE_LIMIT = 100;

function fold(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt');
}

export default function ClubTournamentAddPlayerModal({
  tournamentId,
  team,
  teams,
  maxPlayers,
  hasDrafts,
  onClose,
  onAdded,
}: Props) {
  const { user } = useAuth();
  const [players, setPlayers] = useState<OrganizerPickerPlayer[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    (async () => {
      try {
        const ids = await getOrganizerTournamentIds(user.id);
        const all = await fetchAllOrganizerPlayers(ids, tournamentId, user.id);
        if (!cancelled) setPlayers(all);
      } catch (err) {
        console.error('[ClubTournamentAddPlayer] fetch players:', err);
        if (!cancelled) setError('Não foi possível carregar a lista de jogadores.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id, tournamentId]);

  const teamOf = (candidate: OrganizerPickerPlayer): TeamWithPlayers | undefined =>
    teams.find((item) => (item.club_league_players || []).some((p) => isSameRosterPlayer(candidate, p)));

  const filtered = useMemo(() => {
    const term = fold(search.trim());
    if (!term) return players;
    return players.filter((player) => {
      if (fold(player.name).includes(term)) return true;
      const label = formatPlayerLevel(player.level);
      if (label && fold(label).includes(term)) return true;
      const bare = term.replace(/^nv\s*/, '').trim();
      return !!bare && player.level != null && String(player.level).startsWith(bare);
    });
  }, [players, search]);

  const selected = players.find((player) => player.id === selectedId) || null;
  const count = team.club_league_players?.length || 0;

  const choose = (player: OrganizerPickerPlayer) => {
    setError('');
    const existing = teamOf(player);
    if (existing) {
      setSelectedId(null);
      setError(
        existing.id === team.id
          ? `${player.name} já está nesta equipa.`
          : `${player.name} já está na equipa ${existing.name}. Retira-o primeiro dessa equipa se o quiseres mudar.`,
      );
      return;
    }
    if (!player.player_account_id) {
      setSelectedId(null);
      setError(`${player.name} não tem conta Padel1. O jogador precisa de conta para entrar numa equipa.`);
      return;
    }
    setSelectedId(player.id);
  };

  const submit = async () => {
    if (!selected?.player_account_id || saving) return;
    setSaving(true);
    setError('');
    const { error: rpcError } = await supabase.rpc('organizer_add_club_tournament_player', {
      p_team_id: team.id,
      p_player_account_id: selected.player_account_id,
    });
    setSaving(false);
    if (rpcError) {
      setError(rosterErrorMessage(rpcError, selected.name));
      return;
    }
    onAdded(`${selected.name} entrou na equipa ${team.name}.`);
  };

  return (
    <div className="fixed inset-0 !mt-0 bg-black/50 flex items-center justify-center z-50 p-3 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="club-add-player-title"
        className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[92vh] flex flex-col"
      >
        <div className="flex items-start justify-between gap-2 p-4 border-b">
          <div className="min-w-0">
            <h2 id="club-add-player-title" className="text-lg font-semibold text-gray-900 break-words">
              Adicionar jogador a {team.name}
            </h2>
            <p className="text-sm text-gray-600">
              {count}/{maxPlayers} jogadores
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Fechar" className="p-2 hover:bg-gray-100 rounded-lg">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-3 flex flex-col min-h-0 flex-1">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Pesquisar por nome..."
              aria-label="Pesquisar jogador por nome"
              autoComplete="off"
              className="w-full pl-10 pr-3 py-2.5 text-base border border-gray-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none"
            />
          </div>

          {error && (
            <div role="alert" className="bg-red-50 text-red-800 text-base leading-relaxed px-3 py-2 rounded-lg">
              {error}
            </div>
          )}

          {hasDrafts && (
            <p className="text-sm text-amber-900 bg-amber-50 rounded-lg px-3 py-2 leading-relaxed">
              Há duplas guardadas em jornadas que ainda não começaram. Depois de mudares o plantel, o capitão tem de as nomear outra vez. Os resultados já jogados ficam guardados.
            </p>
          )}

          {loading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
            </div>
          ) : (
            <>
              <p className="text-sm text-gray-600">
                {filtered.length} jogador{filtered.length === 1 ? '' : 'es'}
                {filtered.length > VISIBLE_LIMIT ? ` · a mostrar os primeiros ${VISIBLE_LIMIT}` : ''}
              </p>
              <div className="overflow-y-auto min-h-0 flex-1 space-y-2 pr-1" style={{ minHeight: '8rem' }}>
                {filtered.length === 0 && (
                  <p className="text-base text-gray-600 py-4 text-center">
                    {players.length === 0
                      ? 'Ainda não tens jogadores na tua lista.'
                      : 'Nenhum jogador encontrado com esse nome.'}
                  </p>
                )}
                {filtered.slice(0, VISIBLE_LIMIT).map((player) => {
                  const existing = teamOf(player);
                  const isSelected = player.id === selectedId;
                  return (
                    <button
                      key={player.id}
                      type="button"
                      onClick={() => choose(player)}
                      aria-pressed={isSelected}
                      className={`w-full text-left border rounded-lg px-3 py-2.5 flex items-center justify-between gap-3 ${
                        isSelected
                          ? 'border-emerald-500 bg-emerald-50'
                          : existing
                            ? 'border-gray-200 bg-gray-50'
                            : 'border-gray-200 hover:bg-gray-50'
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block text-base font-medium text-gray-900 break-words">{player.name}</span>
                        <span className="block text-sm text-gray-600 break-words">
                          {existing
                            ? `Já está em ${existing.name}`
                            : !player.player_account_id
                              ? 'Sem conta Padel1'
                              : player.phone_number || ''}
                        </span>
                      </span>
                      <span className="flex-shrink-0 text-sm font-semibold text-gray-800 bg-gray-100 rounded-full px-2.5 py-1">
                        {formatPlayerLevel(player.level) || 'Sem nível'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 p-4 border-t">
          <button type="button" onClick={onClose} className="px-4 py-2.5 text-base rounded-lg border">
            Cancelar
          </button>
          <button
            type="button"
            disabled={!selected || saving}
            onClick={() => void submit()}
            className="px-4 py-2.5 text-base rounded-lg bg-emerald-600 text-white inline-flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
            {selected ? `Adicionar ${selected.name}` : 'Adicionar'}
          </button>
        </div>
      </div>
    </div>
  );
}
