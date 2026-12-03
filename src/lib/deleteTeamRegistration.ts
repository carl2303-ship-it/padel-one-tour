import { supabase } from './supabase';

/**
 * Após trocar jogadores numa equipa: apaga os `players` antigos que ficaram
 * sem ligação a nenhuma equipa do torneio (HUB-125 / HUB-126).
 *
 * Seguro: nunca apaga um id que ainda esteja em `teams.player1_id` /
 * `player2_id` (ON DELETE CASCADE apagaria a equipa).
 * Falhas de limpeza são logadas e não rebentam o update da equipa.
 */
export async function removeReplacedTeamPlayers(options: {
  tournamentId: string;
  replacedPlayerIds: Array<string | null | undefined>;
  keptPlayerIds: Array<string | null | undefined>;
}): Promise<void> {
  const kept = new Set(
    (options.keptPlayerIds || []).filter((id): id is string => Boolean(id)),
  );
  const candidates = [
    ...new Set(
      (options.replacedPlayerIds || []).filter(
        (id): id is string => Boolean(id) && !kept.has(id as string),
      ),
    ),
  ];
  if (candidates.length === 0) return;

  try {
    const { data: teams, error: teamsError } = await supabase
      .from('teams')
      .select('player1_id, player2_id')
      .eq('tournament_id', options.tournamentId);
    if (teamsError) throw teamsError;

    const linked = new Set<string>();
    for (const t of teams || []) {
      if (t.player1_id) linked.add(t.player1_id);
      if (t.player2_id) linked.add(t.player2_id);
    }

    const orphanIds = candidates.filter((id) => !linked.has(id));
    if (orphanIds.length === 0) return;

    const { data: playerRows, error: fetchError } = await supabase
      .from('players')
      .select('id, name, phone_number')
      .eq('tournament_id', options.tournamentId)
      .in('id', orphanIds);
    if (fetchError) throw fetchError;
    if (!playerRows || playerRows.length === 0) return;

    const { data: deleted, error: deleteError } = await supabase
      .from('players')
      .delete()
      .eq('tournament_id', options.tournamentId)
      .in(
        'id',
        playerRows.map((p) => p.id),
      )
      .select('id');
    if (deleteError) throw deleteError;
    if (!deleted || deleted.length === 0) {
      console.warn(
        '[removeReplacedTeamPlayers] delete returned 0 rows (RLS?)',
        orphanIds,
      );
      return;
    }

    const { data: tournament } = await supabase
      .from('tournaments')
      .select('user_id')
      .eq('id', options.tournamentId)
      .maybeSingle();
    const ownerId = tournament?.user_id;
    if (!ownerId) return;

    for (const player of playerRows) {
      if (!player.name) continue;
      const { error: txErr } = await supabase.rpc('delete_player_transaction', {
        p_club_owner_id: ownerId,
        p_reference_id: options.tournamentId,
        p_reference_type: 'tournament',
        p_player_name: player.name.trim(),
        p_player_phone: player.phone_number,
      });
      if (txErr) {
        console.warn('[removeReplacedTeamPlayers] transaction cleanup failed:', txErr);
      }
    }
  } catch (err) {
    console.warn('[removeReplacedTeamPlayers] cleanup failed:', err);
  }
}

/**
 * Remove uma equipa de torneio e os jogadores associados, para a lista de
 * inscrições e as métricas (contagem de jogadores) ficarem alinhadas.
 *
 * HUB-96: apaga jogadores de forma verificada (não deixa órfãos que a Manager
 * ainda mostra quando a Tour só lista equipas).
 */
export async function deleteTeamAndPlayers(teamId: string): Promise<void> {
  const { data: team, error: teamFetchError } = await supabase
    .from('teams')
    .select('id, tournament_id, name, player1_id, player2_id')
    .eq('id', teamId)
    .maybeSingle();

  if (teamFetchError) throw teamFetchError;
  if (!team) return;

  const playerIds = [team.player1_id, team.player2_id].filter(Boolean) as string[];

  const [m1, m2] = await Promise.all([
    supabase.from('matches').select('id').eq('team1_id', teamId),
    supabase.from('matches').select('id').eq('team2_id', teamId),
  ]);
  const matchIds = [...new Set([
    ...(m1.data || []).map(m => m.id),
    ...(m2.data || []).map(m => m.id),
  ])];

  if (matchIds.length > 0) {
    await supabase.from('court_bookings').delete().in('tournament_match_id', matchIds);
    const { error: matchErr } = await supabase.from('matches').delete().in('id', matchIds);
    if (matchErr) throw matchErr;
  }

  let playerRows: Array<{ id: string; name: string | null; phone_number: string | null }> = [];
  if (playerIds.length > 0) {
    const { data, error } = await supabase
      .from('players')
      .select('id, name, phone_number')
      .in('id', playerIds);
    if (error) throw error;
    playerRows = data || [];
  }

  // Delete players first (teams.player*_id ON DELETE CASCADE removes the team).
  // Verifies with RETURNING so silent RLS failures cannot leave Manager out of sync.
  if (playerIds.length > 0) {
    const { data: deletedPlayers, error: playersDeleteError } = await supabase
      .from('players')
      .delete()
      .in('id', playerIds)
      .select('id');
    if (playersDeleteError) throw playersDeleteError;
    if (!deletedPlayers || deletedPlayers.length === 0) {
      throw new Error(
        'Não foi possível eliminar os jogadores desta equipa (permissão RLS ou já removidos).',
      );
    }
  } else {
    const { error: teamDeleteError } = await supabase.from('teams').delete().eq('id', teamId).select('id');
    if (teamDeleteError) throw teamDeleteError;
  }

  // Defensive: if team somehow remains, remove it
  await supabase.from('teams').delete().eq('id', teamId);

  // HUB-96: purge any leftover orphans for this tournament (team formats only).
  if (team.tournament_id) {
    const { data: remainingTeams } = await supabase
      .from('teams')
      .select('player1_id, player2_id')
      .eq('tournament_id', team.tournament_id);
    const linked = new Set<string>();
    for (const t of remainingTeams || []) {
      if (t.player1_id) linked.add(t.player1_id);
      if (t.player2_id) linked.add(t.player2_id);
    }
    const { data: allPlayers } = await supabase
      .from('players')
      .select('id')
      .eq('tournament_id', team.tournament_id);
    const orphanIds = (allPlayers || [])
      .map(p => p.id)
      .filter(id => !linked.has(id));
    // Only purge when the tournament still has teams (team-format), to avoid
    // wiping legitimate individual-format rosters (0 teams).
    if ((remainingTeams || []).length > 0 && orphanIds.length > 0) {
      await supabase.from('players').delete().in('id', orphanIds);
    }
  }

  if (team.tournament_id && playerRows.length > 0) {
    const { data: tournament } = await supabase
      .from('tournaments')
      .select('user_id')
      .eq('id', team.tournament_id)
      .maybeSingle();

    const ownerId = tournament?.user_id;
    if (ownerId) {
      for (const player of playerRows) {
        if (!player.name) continue;
        const { error: txErr } = await supabase.rpc('delete_player_transaction', {
          p_club_owner_id: ownerId,
          p_reference_id: team.tournament_id,
          p_reference_type: 'tournament',
          p_player_name: player.name.trim(),
          p_player_phone: player.phone_number,
        });
        if (txErr) {
          console.warn('[deleteTeamAndPlayers] transaction cleanup failed:', txErr);
        }
      }
    }
  }
}
