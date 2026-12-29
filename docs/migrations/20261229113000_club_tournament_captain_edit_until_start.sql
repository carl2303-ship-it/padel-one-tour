-- Torneio Clubes: o capitão altera as duplas submetidas até à hora dessa jornada.
-- Depois de um jogo, volta a poder alterar a jornada seguinte até à hora dessa jornada.
-- Resultados já jogados não são apagados.
-- O plantel do organizador fica bloqueado só enquanto uma jornada já começou e ainda não tem resultado.

CREATE OR REPLACE FUNCTION public.club_tournament_matchday_start(p_matchday_id uuid)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_start timestamptz;
  v_date date;
BEGIN
  SELECT c.scheduled_time
    INTO v_start
  FROM club_league_confrontations c
  WHERE c.matchday_id = p_matchday_id
  ORDER BY c.scheduled_time NULLS LAST
  LIMIT 1;

  IF v_start IS NOT NULL THEN
    RETURN v_start;
  END IF;

  SELECT md.matchday_date
    INTO v_date
  FROM club_league_matchdays md
  WHERE md.id = p_matchday_id;

  IF v_date IS NULL THEN
    RETURN NULL;
  END IF;

  -- Sem hora marcada: a jornada conta como começada no fim desse dia, em Lisboa.
  RETURN (v_date::timestamp + time '23:59:59') AT TIME ZONE 'Europe/Lisbon';
END;
$$;

CREATE OR REPLACE FUNCTION public.club_tournament_matchday_started(p_matchday_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_start timestamptz;
BEGIN
  IF EXISTS (
    SELECT 1 FROM club_tournament_results r WHERE r.matchday_id = p_matchday_id
  ) OR EXISTS (
    SELECT 1 FROM club_league_confrontations c
    WHERE c.matchday_id = p_matchday_id AND c.status = 'completed'
  ) THEN
    RETURN true;
  END IF;

  v_start := public.club_tournament_matchday_start(p_matchday_id);
  IF v_start IS NULL THEN
    RETURN false;
  END IF;
  RETURN now() >= v_start;
END;
$$;

CREATE OR REPLACE FUNCTION public.club_tournament_write_pairs(
  p_matchday_id uuid,
  p_team_id uuid,
  p_pairs jsonb,
  p_lock boolean
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_team club_league_teams%ROWTYPE;
  v_md club_league_matchdays%ROWTYPE;
  v_t tournaments%ROWTYPE;
  v_needed integer;
  v_pair jsonb;
  v_p1 uuid;
  v_p2 uuid;
  v_ids uuid[] := ARRAY[]::uuid[];
  v_order integer := 0;
  v_level1 numeric;
  v_level2 numeric;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT * INTO v_team FROM club_league_teams WHERE id = p_team_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'team_not_found';
  END IF;

  SELECT * INTO v_md FROM club_league_matchdays WHERE id = p_matchday_id;
  IF NOT FOUND OR v_md.tournament_id IS DISTINCT FROM v_team.tournament_id THEN
    RAISE EXCEPTION 'matchday_not_found';
  END IF;

  SELECT * INTO v_t FROM tournaments WHERE id = v_team.tournament_id;
  IF v_t.format IS DISTINCT FROM 'club_tournament' THEN
    RAISE EXCEPTION 'wrong_format';
  END IF;

  IF NOT (
    public.is_club_league_tournament_owner(v_t.id)
    OR public.is_club_league_team_captain(p_team_id)
  ) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  IF public.club_tournament_matchday_started(p_matchday_id) THEN
    RAISE EXCEPTION 'lineup_locked';
  END IF;

  -- Depois do fecho ainda se pode resubmeter até à hora do jogo.
  -- Voltar a rascunho reabria a jornada e escondia outra vez as duplas.
  IF public.club_tournament_matchday_closed(p_matchday_id) AND NOT COALESCE(p_lock, false) THEN
    RAISE EXCEPTION 'matchday_closed';
  END IF;

  v_needed := public.club_tournament_doubles_needed(v_t.id);
  IF v_needed < 1 THEN
    RAISE EXCEPTION 'not_enough_players_or_courts';
  END IF;

  IF p_pairs IS NULL OR jsonb_typeof(p_pairs) <> 'array' THEN
    RAISE EXCEPTION 'pairs_required';
  END IF;

  IF jsonb_array_length(p_pairs) <> v_needed THEN
    RAISE EXCEPTION 'wrong_double_count';
  END IF;

  FOR v_pair IN SELECT value FROM jsonb_array_elements(p_pairs)
  LOOP
    v_p1 := NULLIF(v_pair->>'player1_id', '')::uuid;
    v_p2 := NULLIF(v_pair->>'player2_id', '')::uuid;
    IF v_p1 IS NULL OR v_p2 IS NULL OR v_p1 = v_p2 THEN
      RAISE EXCEPTION 'invalid_pair';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM club_league_players WHERE id = v_p1 AND team_id = p_team_id
    ) OR NOT EXISTS (
      SELECT 1 FROM club_league_players WHERE id = v_p2 AND team_id = p_team_id
    ) THEN
      RAISE EXCEPTION 'player_not_on_team';
    END IF;
    IF v_p1 = ANY (v_ids) OR v_p2 = ANY (v_ids) THEN
      RAISE EXCEPTION 'player_repeated_in_matchday';
    END IF;
    v_ids := v_ids || v_p1 || v_p2;

    IF EXISTS (
      SELECT 1
      FROM club_tournament_doubles d
      WHERE d.team_id = p_team_id
        AND d.matchday_id <> p_matchday_id
        AND (
          (d.player1_id = v_p1 AND d.player2_id = v_p2)
          OR (d.player1_id = v_p2 AND d.player2_id = v_p1)
        )
    ) THEN
      RAISE EXCEPTION 'partner_already_used';
    END IF;
  END LOOP;

  DELETE FROM club_tournament_doubles
  WHERE matchday_id = p_matchday_id
    AND team_id = p_team_id;

  FOR v_pair IN SELECT value FROM jsonb_array_elements(p_pairs)
  LOOP
    v_order := v_order + 1;
    v_level1 := public.club_tournament_player_level((v_pair->>'player1_id')::uuid);
    v_level2 := public.club_tournament_player_level((v_pair->>'player2_id')::uuid);
    INSERT INTO club_tournament_doubles (
      tournament_id, matchday_id, team_id, duo_order,
      player1_id, player2_id, level_sum, is_locked, submitted_at
    ) VALUES (
      v_t.id, p_matchday_id, p_team_id, v_order,
      (v_pair->>'player1_id')::uuid,
      (v_pair->>'player2_id')::uuid,
      v_level1 + v_level2,
      COALESCE(p_lock, false),
      now()
    );
  END LOOP;

  RETURN v_order;
END;
$$;

CREATE OR REPLACE FUNCTION public.club_tournament_lineup_status(p_tournament_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_t tournaments%ROWTYPE;
BEGIN
  SELECT * INTO v_t FROM tournaments WHERE id = p_tournament_id;
  IF NOT FOUND OR v_t.format IS DISTINCT FROM 'club_tournament' THEN
    RETURN '[]'::jsonb;
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'matchday_id', md.id,
      'team_id', tm.id,
      'locked', (
        SELECT COUNT(*) FROM club_tournament_doubles d
        WHERE d.matchday_id = md.id AND d.team_id = tm.id AND d.is_locked
      ) = public.club_tournament_doubles_needed(p_tournament_id)
        AND public.club_tournament_doubles_needed(p_tournament_id) > 0,
      'has_draft', EXISTS (
        SELECT 1 FROM club_tournament_doubles d
        WHERE d.matchday_id = md.id AND d.team_id = tm.id
      ),
      'closed', public.club_tournament_matchday_closed(md.id),
      'started', public.club_tournament_matchday_started(md.id)
    ) ORDER BY md.matchday_number, tm.name)
    FROM club_league_matchdays md
    JOIN club_league_teams tm ON tm.tournament_id = md.tournament_id
    WHERE md.tournament_id = p_tournament_id
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.club_tournament_clear_unstarted_doubles(p_tournament_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_deleted integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF NOT public.is_club_league_tournament_owner(p_tournament_id) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  DELETE FROM club_tournament_doubles d
  WHERE d.tournament_id = p_tournament_id
    AND NOT public.club_tournament_matchday_started(d.matchday_id)
    AND NOT EXISTS (
      SELECT 1 FROM club_tournament_results r WHERE r.matchday_id = d.matchday_id
    );
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

CREATE OR REPLACE FUNCTION public.club_tournament_roster_lock(p_tournament_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1
      FROM club_league_matchdays md
      WHERE md.tournament_id = p_tournament_id
        AND public.club_tournament_matchday_started(md.id)
        AND NOT EXISTS (
          SELECT 1 FROM club_tournament_results r WHERE r.matchday_id = md.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM club_league_confrontations c
          WHERE c.matchday_id = md.id AND c.status = 'completed'
        )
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
  PERFORM public.club_tournament_clear_unstarted_doubles(v_t.id);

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

  PERFORM public.club_tournament_clear_unstarted_doubles(v_t.id);

  RETURN jsonb_build_object('player_id', v_cp.id, 'team_id', v_team.id, 'registration_kept', v_kept);
END;
$$;

REVOKE ALL ON FUNCTION public.club_tournament_matchday_start(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.club_tournament_matchday_started(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.club_tournament_clear_unstarted_doubles(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.club_tournament_write_pairs(uuid, uuid, jsonb, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.club_tournament_lineup_status(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.club_tournament_roster_lock(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.organizer_add_club_tournament_player(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.organizer_remove_club_tournament_player(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.club_tournament_matchday_start(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.club_tournament_matchday_started(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.club_tournament_clear_unstarted_doubles(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.club_tournament_write_pairs(uuid, uuid, jsonb, boolean) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.club_tournament_lineup_status(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.club_tournament_roster_lock(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.organizer_add_club_tournament_player(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.organizer_remove_club_tournament_player(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
