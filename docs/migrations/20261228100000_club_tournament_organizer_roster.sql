-- Torneio Clubes: o organizador adiciona e retira jogadores das equipas.
-- SECURITY INVOKER: corre com as permissões do utilizador autenticado e exige ser o dono do torneio.

CREATE OR REPLACE FUNCTION public.club_tournament_roster_lock(p_tournament_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM club_tournament_results r WHERE r.tournament_id = p_tournament_id
    ) OR EXISTS (
      SELECT 1 FROM club_league_confrontations c
      WHERE c.tournament_id = p_tournament_id AND c.status = 'completed'
    ) THEN 'results'
    WHEN EXISTS (
      SELECT 1 FROM club_tournament_doubles d
      WHERE d.tournament_id = p_tournament_id AND d.is_locked
    ) THEN 'doubles'
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION public.organizer_add_club_tournament_player(
  p_team_id uuid,
  p_player_account_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public'
AS $$
DECLARE
  v_team club_league_teams%ROWTYPE;
  v_t tournaments%ROWTYPE;
  v_pa player_accounts%ROWTYPE;
  v_lock text;
  v_existing_team text;
  v_max integer;
  v_count integer;
  v_order integer;
  v_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT * INTO v_team FROM club_league_teams WHERE id = p_team_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'team_not_found';
  END IF;

  SELECT * INTO v_t FROM tournaments WHERE id = v_team.tournament_id;
  IF NOT FOUND OR v_t.format IS DISTINCT FROM 'club_tournament' THEN
    RAISE EXCEPTION 'wrong_format';
  END IF;
  IF v_t.user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('club_tournament_roster:' || v_t.id::text, 0));
  PERFORM 1 FROM club_league_teams WHERE tournament_id = v_t.id ORDER BY id FOR UPDATE;

  v_lock := public.club_tournament_roster_lock(v_t.id);
  IF v_lock IS NOT NULL THEN
    RAISE EXCEPTION 'roster_locked' USING DETAIL = v_lock;
  END IF;

  SELECT * INTO v_pa FROM player_accounts WHERE id = p_player_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'need_account';
  END IF;

  SELECT tm.name INTO v_existing_team
  FROM club_league_players p
  JOIN club_league_teams tm ON tm.id = p.team_id
  WHERE tm.tournament_id = v_t.id
    AND (
      p.player_account_id = v_pa.id
      OR (
        v_pa.phone_number IS NOT NULL
        AND p.phone_number IS NOT NULL
        AND normalize_phone(p.phone_number) = normalize_phone(v_pa.phone_number)
      )
    )
  LIMIT 1;
  IF v_existing_team IS NOT NULL THEN
    RAISE EXCEPTION 'already_registered' USING DETAIL = v_existing_team;
  END IF;

  v_max := COALESCE(v_t.club_max_players_per_team, 12);
  SELECT COUNT(*) INTO v_count FROM club_league_players WHERE team_id = p_team_id;
  IF v_count >= v_max THEN
    RAISE EXCEPTION 'team_full' USING DETAIL = v_max::text;
  END IF;

  SELECT COALESCE(MAX(player_order), 0) + 1 INTO v_order
  FROM club_league_players WHERE team_id = p_team_id;

  INSERT INTO club_league_players (
    team_id, player_account_id, name, email, phone_number,
    fpp_points, is_captain, player_order
  ) VALUES (
    p_team_id,
    v_pa.id,
    COALESCE(NULLIF(trim(v_pa.name), ''), 'Jogador'),
    v_pa.email,
    v_pa.phone_number,
    COALESCE(v_pa.level, 0),
    FALSE,
    v_order
  )
  RETURNING id INTO v_id;

  PERFORM public.club_tournament_ensure_player(v_t.id, v_id);

  RETURN jsonb_build_object('player_id', v_id, 'team_id', p_team_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.organizer_remove_club_tournament_player(p_player_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public'
AS $$
DECLARE
  v_cp club_league_players%ROWTYPE;
  v_team club_league_teams%ROWTYPE;
  v_t tournaments%ROWTYPE;
  v_lock text;
  v_pl players%ROWTYPE;
  v_kept boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT * INTO v_cp FROM club_league_players WHERE id = p_player_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'player_not_found';
  END IF;

  SELECT * INTO v_team FROM club_league_teams WHERE id = v_cp.team_id;
  SELECT * INTO v_t FROM tournaments WHERE id = v_team.tournament_id;
  IF NOT FOUND OR v_t.format IS DISTINCT FROM 'club_tournament' THEN
    RAISE EXCEPTION 'wrong_format';
  END IF;
  IF v_t.user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('club_tournament_roster:' || v_t.id::text, 0));
  PERFORM 1 FROM club_league_teams WHERE tournament_id = v_t.id ORDER BY id FOR UPDATE;

  v_lock := public.club_tournament_roster_lock(v_t.id);
  IF v_lock IS NOT NULL THEN
    RAISE EXCEPTION 'roster_locked' USING DETAIL = v_lock;
  END IF;

  UPDATE club_league_teams
  SET captain_player_id = NULL, updated_at = now()
  WHERE id = v_team.id AND captain_player_id = v_cp.id;

  DELETE FROM club_league_players WHERE id = v_cp.id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'player_not_found';
  END IF;

  FOR v_pl IN
    SELECT pl.*
    FROM players pl
    WHERE pl.tournament_id = v_t.id
      AND (
        (v_cp.player_account_id IS NOT NULL AND pl.player_account_id = v_cp.player_account_id)
        OR (
          v_cp.phone_number IS NOT NULL
          AND pl.phone_number IS NOT NULL
          AND normalize_phone(pl.phone_number) = normalize_phone(v_cp.phone_number)
        )
      )
  LOOP
    -- Mantém a inscrição paga ou já ligada a jogos, para não perder esse histórico.
    IF v_pl.payment_status = 'paid'
       OR v_pl.payment_transaction_id IS NOT NULL
       OR EXISTS (SELECT 1 FROM payment_transactions pt WHERE pt.player_id = v_pl.id)
       OR EXISTS (
         SELECT 1 FROM matches m
         WHERE m.tournament_id = v_t.id
           AND v_pl.id IN (m.player1_individual_id, m.player2_individual_id, m.player3_individual_id, m.player4_individual_id)
       )
       OR EXISTS (SELECT 1 FROM teams tt WHERE tt.player1_id = v_pl.id OR tt.player2_id = v_pl.id)
    THEN
      v_kept := true;
    ELSE
      DELETE FROM players WHERE id = v_pl.id;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('player_id', v_cp.id, 'team_id', v_team.id, 'registration_kept', v_kept);
END;
$$;

REVOKE ALL ON FUNCTION public.club_tournament_roster_lock(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.organizer_add_club_tournament_player(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.organizer_remove_club_tournament_player(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.club_tournament_roster_lock(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.organizer_add_club_tournament_player(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.organizer_remove_club_tournament_player(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
