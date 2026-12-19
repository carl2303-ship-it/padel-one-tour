import { supabase } from './supabase';
import {
  finalizeTournamentRatings,
  processMatchRating,
  reprocessTournamentRatings,
} from './ratingEngine';

/**
 * Os resultados do Torneio Clubes já estão em `matches`.
 * Reprocessar o mesmo jogo reverte o histórico antes de voltar a aplicar o nível.
 */
export async function syncClubTournamentRatings(
  tournamentId: string,
  confrontationId: string,
): Promise<void> {
  void confrontationId;

  const { data: tournamentMatches, error: matchesError } = await supabase
    .from('matches')
    .select('id, rating_processed')
    .eq('tournament_id', tournamentId)
    .eq('round', 'club_tournament');
  if (matchesError) throw matchesError;

  const matchIds = (tournamentMatches || []).map((row) => row.id);
  const alreadyRated = (tournamentMatches || []).some((row) => row.rating_processed);

  const { data: derby, error: derbyError } = await supabase.rpc('club_tournament_apply_derby_positions', {
    p_tournament_id: tournamentId,
  });
  if (derbyError) throw derbyError;

  if (alreadyRated) {
    const replay = await reprocessTournamentRatings(tournamentId);
    if (replay.errors > 0 || replay.blocked > 0) {
      throw new Error(replay.details[0] || 'Não foi possível reprocessar o nível sem duplicar.');
    }
  } else {
    for (const matchId of matchIds) {
      const result = await processMatchRating(matchId);
      if (!result || result.error) {
        throw new Error(result?.message || 'Não foi possível actualizar o nível deste jogo.');
      }
    }
  }

  const { data: after, error: afterError } = await supabase
    .from('matches')
    .select('id, rating_processed')
    .eq('tournament_id', tournamentId)
    .eq('round', 'club_tournament');
  if (afterError) throw afterError;
  const pending = (after || []).filter((row) => !row.rating_processed);
  if (pending.length > 0) {
    throw new Error('O nível de um jogo ficou por actualizar. Grava os resultados outra vez.');
  }

  const complete = !!derby && typeof derby === 'object' && (derby as { complete?: boolean }).complete;
  const winner = !!derby && typeof derby === 'object' && (derby as { winner_team_id?: string | null }).winner_team_id;
  if (complete && winner) {
    await finalizeTournamentRatings(tournamentId);
  }
}
