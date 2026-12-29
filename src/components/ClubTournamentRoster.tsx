import { useState } from 'react';
import { Loader2, UserMinus, UserPlus } from 'lucide-react';
import { supabase } from '../lib/supabase';
import type { ClubLeaguePlayer, ClubLeagueTeam } from '../lib/supabase';
import { formatPlayerLevel } from '../lib/organizerPlayerSearch';
import { rosterErrorMessage } from '../lib/clubTournamentRoster';

type Props = {
  team: ClubLeagueTeam;
  roster: ClubLeaguePlayer[];
  levels: Record<string, number>;
  maxPlayers: number;
  locked: boolean;
  hasDrafts: boolean;
  onAdd: () => void;
  onChanged: (message: string) => void;
};

export default function ClubTournamentRoster({
  team,
  roster,
  levels,
  maxPlayers,
  locked,
  hasDrafts,
  onAdd,
  onChanged,
}: Props) {
  const [removing, setRemoving] = useState<ClubLeaguePlayer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const full = roster.length >= maxPlayers;

  const levelOf = (player: ClubLeaguePlayer) => {
    const account = player.player_account_id ? levels[player.player_account_id] : undefined;
    return formatPlayerLevel(account ?? (Number(player.fpp_points) || null)) || 'Sem nível';
  };

  const confirmRemove = async () => {
    if (!removing || busy) return;
    setBusy(true);
    setError('');
    const { data, error: rpcError } = await supabase.rpc('organizer_remove_club_tournament_player', {
      p_player_id: removing.id,
    });
    setBusy(false);
    if (rpcError) {
      setError(rosterErrorMessage(rpcError, removing.name));
      return;
    }
    const kept = (data as { registration_kept?: boolean } | null)?.registration_kept;
    const name = removing.name;
    setRemoving(null);
    onChanged(
      `${name} saiu da equipa ${team.name}.${kept ? ' A inscrição paga ou com histórico ficou guardada no torneio.' : ''}`,
    );
  };

  return (
    <div className="mt-3 space-y-2">
      {roster.length === 0 && <p className="text-base text-gray-600">Ainda sem jogadores.</p>}
      {roster.length > 0 && (
        <ul className="divide-y border rounded-lg">
          {roster.map((player) => (
            <li key={player.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <p className="text-base font-medium text-gray-900 break-words">{player.name}</p>
                <p className="text-sm text-gray-600">
                  {levelOf(player)}
                  {player.is_captain && <span className="text-amber-800 font-medium"> · Capitão</span>}
                </p>
              </div>
              <button
                type="button"
                disabled={locked}
                onClick={() => {
                  setError('');
                  setRemoving(player);
                }}
                aria-label={`Retirar ${player.name}`}
                className="flex-shrink-0 inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-red-700 border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-40"
              >
                <UserMinus className="w-4 h-4" />
                Retirar
              </button>
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        disabled={locked || full}
        onClick={onAdd}
        className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 text-base font-medium text-emerald-800 border border-emerald-300 bg-emerald-50 rounded-lg hover:bg-emerald-100 disabled:opacity-50"
      >
        <UserPlus className="w-5 h-5" />
        Adicionar jogador
      </button>
      {full && !locked && (
        <p className="text-sm text-gray-700 leading-relaxed">
          Equipa cheia ({maxPlayers} jogadores). Retira um jogador ou aumenta o máximo nas definições do torneio.
        </p>
      )}

      {removing && (
        <div className="fixed inset-0 !mt-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={`club-remove-${removing.id}`}
            className="bg-white rounded-xl shadow-xl w-full max-w-md p-5 space-y-4"
          >
            <h2 id={`club-remove-${removing.id}`} className="text-lg font-semibold text-gray-900 break-words">
              Retirar {removing.name}?
            </h2>
            <p className="text-base text-gray-700 leading-relaxed">
              {removing.name} deixa de fazer parte da equipa {team.name}. Podes voltar a adicioná-lo mais tarde.
              {removing.is_captain ? ' É o capitão: a equipa fica sem capitão até escolheres outro.' : ''}
              {hasDrafts ? ' Há duplas guardadas em jornadas que ainda não começaram; o capitão tem de as nomear outra vez. Os resultados já jogados ficam guardados.' : ''}
            </p>
            {error && (
              <div role="alert" className="bg-red-50 text-red-800 text-base leading-relaxed px-3 py-2 rounded-lg">
                {error}
              </div>
            )}
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setRemoving(null)}
                className="px-4 py-2.5 text-base rounded-lg border"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void confirmRemove()}
                className="px-4 py-2.5 text-base rounded-lg bg-red-600 text-white inline-flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserMinus className="w-4 h-4" />}
                Retirar jogador
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
