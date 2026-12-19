-- Torneio Clubes: alinhamento cego, rascunho por jornada, fecho, ordem por nível,
-- desempate do dérbi e jogos que alimentam o motor de nível.
-- Não cria formato team_battle. Não altera funções exclusivas da Liga de Clubes.
-- Aplicar em Padel1 rqiwnxcexsccguruiteq.

ALTER TABLE public.club_tournament_doubles
  ADD COLUMN IF NOT EXISTS is_locked boolean NOT NULL DEFAULT false;

ALTER TABLE public.club_tournament_results
  ADD COLUMN IF NOT EXISTS match_id uuid REFERENCES public.matches(id) ON DELETE SET NULL;

-- Duplas já gravadas antes deste passo contam como submetidas.
UPDATE public.club_tournament_doubles
SET is_locked = true
WHERE is_locked = false;

CREATE OR REPLACE FUNCTION public.club_tournament_matchday_closed(p_matchday_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_tournament uuid;
  v_needed integer;
  v_home uuid;
  v_away uuid;
BEGIN
  SELECT tournament_id INTO v_tournament
  FROM club_league_matchdays
  WHERE id = p_matchday_id;
  IF v_tournament IS NULL THEN
    RETURN false;
  END IF;

  SELECT home_team_id, away_team_id
    INTO v_home, v_away
  FROM club_league_confrontations
  WHERE matchday_id = p_matchday_id
  ORDER BY scheduled_time NULLS LAST
  LIMIT 1;

  IF v_home IS NULL OR v_away IS NULL THEN
    RETURN false;
  END IF;

  v_needed := public.club_tournament_doubles_needed(v_tournament);
  IF v_needed < 1 THEN
    RETURN false;
  END IF;

  RETURN (
    SELECT COUNT(*) FROM club_tournament_doubles
    WHERE matchday_id = p_matchday_id AND team_id = v_home AND is_locked
  ) = v_needed
  AND (
    SELECT COUNT(*) FROM club_tournament_doubles
    WHERE matchday_id = p_matchday_id AND team_id = v_away AND is_locked
  ) = v_needed;
END;
$$;

CREATE OR REPLACE FUNCTION public.club_tournament_can_see_doubles(p_team_id uuid, p_matchday_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    public.is_club_league_tournament_owner(
      (SELECT tournament_id FROM club_league_teams WHERE id = p_team_id)
    )
    OR public.is_club_league_team_captain(p_team_id)
    OR public.club_tournament_matchday_closed(p_matchday_id);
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

  IF public.club_tournament_matchday_closed(p_matchday_id) THEN
    RAISE EXCEPTION 'matchday_closed';
  END IF;

  IF EXISTS (
    SELECT 1 FROM club_tournament_doubles
    WHERE matchday_id = p_matchday_id
      AND team_id = p_team_id
      AND is_locked
  ) THEN
    RAISE EXCEPTION 'lineup_locked';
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

CREATE OR REPLACE FUNCTION public.club_tournament_order_matchday(p_matchday_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_team uuid;
  v_row record;
  v_order integer;
  v_joker record;
  v_p1 uuid;
  v_p2 uuid;
  v_new_order integer;
  v_joker_map jsonb := '[]'::jsonb;
BEGIN
  FOR v_joker IN
    SELECT id, winning_team_id, beneficiary_duo_order
    FROM club_tournament_jokers
    WHERE applied_matchday_id = p_matchday_id
  LOOP
    SELECT player1_id, player2_id
      INTO v_p1, v_p2
    FROM club_tournament_doubles
    WHERE matchday_id = p_matchday_id
      AND team_id = v_joker.winning_team_id
      AND duo_order = v_joker.beneficiary_duo_order;
    IF v_p1 IS NOT NULL THEN
      v_joker_map := v_joker_map || jsonb_build_array(jsonb_build_object(
        'id', v_joker.id,
        'team_id', v_joker.winning_team_id,
        'p1', v_p1,
        'p2', v_p2
      ));
    END IF;
  END LOOP;

  FOR v_team IN
    SELECT DISTINCT team_id
    FROM club_tournament_doubles
    WHERE matchday_id = p_matchday_id
  LOOP
    UPDATE club_tournament_doubles
    SET duo_order = duo_order + 1000
    WHERE matchday_id = p_matchday_id
      AND team_id = v_team;

    v_order := 0;
    FOR v_row IN
      SELECT d.id
      FROM club_tournament_doubles d
      WHERE d.matchday_id = p_matchday_id
        AND d.team_id = v_team
      ORDER BY
        d.level_sum DESC,
        GREATEST(
          public.club_tournament_player_level(d.player1_id),
          public.club_tournament_player_level(d.player2_id)
        ) DESC,
        d.duo_order ASC
    LOOP
      v_order := v_order + 1;
      UPDATE club_tournament_doubles
      SET duo_order = v_order
      WHERE id = v_row.id;
    END LOOP;
  END LOOP;

  FOR v_joker IN
    SELECT value
    FROM jsonb_array_elements(v_joker_map)
  LOOP
    v_p1 := (v_joker.value->>'p1')::uuid;
    v_p2 := (v_joker.value->>'p2')::uuid;
    SELECT duo_order INTO v_new_order
    FROM club_tournament_doubles
    WHERE matchday_id = p_matchday_id
      AND team_id = (v_joker.value->>'team_id')::uuid
      AND (
        (player1_id = v_p1 AND player2_id = v_p2)
        OR (player1_id = v_p2 AND player2_id = v_p1)
      );
    IF v_new_order IS NOT NULL THEN
      UPDATE club_tournament_jokers
      SET beneficiary_duo_order = v_new_order
      WHERE id = (v_joker.value->>'id')::uuid;
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_club_tournament_doubles_draft(
  p_matchday_id uuid,
  p_team_id uuid,
  p_pairs jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  RETURN public.club_tournament_write_pairs(p_matchday_id, p_team_id, p_pairs, false);
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_club_tournament_doubles(
  p_matchday_id uuid,
  p_team_id uuid,
  p_pairs jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_count integer;
BEGIN
  v_count := public.club_tournament_write_pairs(p_matchday_id, p_team_id, p_pairs, true);
  IF public.club_tournament_matchday_closed(p_matchday_id) THEN
    PERFORM public.club_tournament_order_matchday(p_matchday_id);
  END IF;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.force_close_club_tournament_matchday(p_matchday_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_md club_league_matchdays%ROWTYPE;
  v_t tournaments%ROWTYPE;
  v_c club_league_confrontations%ROWTYPE;
  v_needed integer;
  v_team uuid;
  v_locked integer;
  v_draft integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT * INTO v_md FROM club_league_matchdays WHERE id = p_matchday_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'matchday_not_found';
  END IF;

  SELECT * INTO v_t FROM tournaments WHERE id = v_md.tournament_id;
  IF v_t.format IS DISTINCT FROM 'club_tournament' THEN
    RAISE EXCEPTION 'wrong_format';
  END IF;
  IF NOT public.is_club_league_tournament_owner(v_t.id) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  IF public.club_tournament_matchday_closed(p_matchday_id) THEN
    RETURN true;
  END IF;

  SELECT * INTO v_c
  FROM club_league_confrontations
  WHERE matchday_id = p_matchday_id
  ORDER BY scheduled_time NULLS LAST
  LIMIT 1;
  IF v_c.home_team_id IS NULL OR v_c.away_team_id IS NULL THEN
    RAISE EXCEPTION 'confrontation_incomplete';
  END IF;

  v_needed := public.club_tournament_doubles_needed(v_t.id);
  IF v_needed < 1 THEN
    RAISE EXCEPTION 'not_enough_players_or_courts';
  END IF;

  FOREACH v_team IN ARRAY ARRAY[v_c.home_team_id, v_c.away_team_id]
  LOOP
    SELECT COUNT(*) INTO v_locked
    FROM club_tournament_doubles
    WHERE matchday_id = p_matchday_id AND team_id = v_team AND is_locked;

    IF v_locked = v_needed THEN
      CONTINUE;
    END IF;

    SELECT COUNT(*) INTO v_draft
    FROM club_tournament_doubles
    WHERE matchday_id = p_matchday_id AND team_id = v_team AND NOT is_locked;

    IF v_draft <> v_needed THEN
      RAISE EXCEPTION 'draft_missing';
    END IF;

    IF EXISTS (
      SELECT player_id
      FROM (
        SELECT player1_id AS player_id FROM club_tournament_doubles
        WHERE matchday_id = p_matchday_id AND team_id = v_team
        UNION ALL
        SELECT player2_id FROM club_tournament_doubles
        WHERE matchday_id = p_matchday_id AND team_id = v_team
      ) s
      GROUP BY player_id
      HAVING COUNT(*) > 1
    ) THEN
      RAISE EXCEPTION 'player_repeated_in_matchday';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM club_tournament_doubles cur
      JOIN club_tournament_doubles prev
        ON prev.team_id = cur.team_id
       AND prev.matchday_id <> cur.matchday_id
       AND (
         (prev.player1_id = cur.player1_id AND prev.player2_id = cur.player2_id)
         OR (prev.player1_id = cur.player2_id AND prev.player2_id = cur.player1_id)
       )
      WHERE cur.matchday_id = p_matchday_id
        AND cur.team_id = v_team
    ) THEN
      RAISE EXCEPTION 'partner_already_used';
    END IF;

    UPDATE club_tournament_doubles
    SET is_locked = true
    WHERE matchday_id = p_matchday_id
      AND team_id = v_team;
  END LOOP;

  IF NOT public.club_tournament_matchday_closed(p_matchday_id) THEN
    RAISE EXCEPTION 'draft_missing';
  END IF;

  PERFORM public.club_tournament_order_matchday(p_matchday_id);
  RETURN true;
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
      'closed', public.club_tournament_matchday_closed(md.id)
    ) ORDER BY md.matchday_number, tm.name)
    FROM club_league_matchdays md
    JOIN club_league_teams tm ON tm.tournament_id = md.tournament_id
    WHERE md.tournament_id = p_tournament_id
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.club_tournament_ensure_player(
  p_tournament_id uuid,
  p_club_player_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_cp club_league_players%ROWTYPE;
  v_player uuid;
  v_category uuid;
  v_user uuid;
BEGIN
  SELECT * INTO v_cp FROM club_league_players WHERE id = p_club_player_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'player_not_on_team';
  END IF;

  SELECT pl.id INTO v_player
  FROM players pl
  WHERE pl.tournament_id = p_tournament_id
    AND (
      (v_cp.player_account_id IS NOT NULL AND pl.player_account_id = v_cp.player_account_id)
      OR (
        v_cp.phone_number IS NOT NULL
        AND pl.phone_number IS NOT NULL
        AND normalize_phone(pl.phone_number) = normalize_phone(v_cp.phone_number)
      )
    )
  LIMIT 1;

  IF v_player IS NOT NULL THEN
    RETURN v_player;
  END IF;

  SELECT c.id INTO v_category
  FROM tournament_categories c
  WHERE c.tournament_id = p_tournament_id
  ORDER BY c.created_at NULLS LAST, c.name
  LIMIT 1;

  IF v_cp.player_account_id IS NOT NULL THEN
    SELECT pa.user_id INTO v_user
    FROM player_accounts pa
    WHERE pa.id = v_cp.player_account_id;
  END IF;

  INSERT INTO players (
    tournament_id, category_id, name, email, phone_number, user_id, player_account_id
  ) VALUES (
    p_tournament_id,
    v_category,
    v_cp.name,
    v_cp.email,
    v_cp.phone_number,
    v_user,
    v_cp.player_account_id
  )
  RETURNING id INTO v_player;

  RETURN v_player;
END;
$$;

CREATE OR REPLACE FUNCTION public.club_tournament_sets_won(
  p_home integer,
  p_away integer
)
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE WHEN p_home > p_away THEN 1 ELSE 0 END;
$$;

CREATE OR REPLACE FUNCTION public.club_tournament_derby_result(p_tournament_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_t tournaments%ROWTYPE;
  v_home uuid;
  v_away uuid;
  v_home_name text;
  v_away_name text;
  v_total integer;
  v_done integer;
  v_home_games integer := 0;
  v_away_games integer := 0;
  v_home_sets integer := 0;
  v_away_sets integer := 0;
  v_home_points integer := 0;
  v_away_points integer := 0;
  v_last_home_won boolean;
  v_winner uuid;
  v_reason text;
  v_r record;
BEGIN
  SELECT * INTO v_t FROM tournaments WHERE id = p_tournament_id;
  IF NOT FOUND OR v_t.format IS DISTINCT FROM 'club_tournament' THEN
    RETURN NULL;
  END IF;

  SELECT c.home_team_id, c.away_team_id
    INTO v_home, v_away
  FROM club_league_confrontations c
  WHERE c.tournament_id = p_tournament_id
  ORDER BY c.scheduled_time NULLS LAST
  LIMIT 1;

  IF v_home IS NULL OR v_away IS NULL THEN
    RETURN jsonb_build_object('complete', false);
  END IF;

  SELECT name INTO v_home_name FROM club_league_teams WHERE id = v_home;
  SELECT name INTO v_away_name FROM club_league_teams WHERE id = v_away;

  SELECT COUNT(*), COUNT(*) FILTER (WHERE status = 'completed')
    INTO v_total, v_done
  FROM club_league_confrontations
  WHERE tournament_id = p_tournament_id;

  FOR v_r IN
    SELECT r.*, c.home_team_id, c.away_team_id
    FROM club_tournament_results r
    JOIN club_league_confrontations c ON c.id = r.confrontation_id
    WHERE r.tournament_id = p_tournament_id
      AND c.status = 'completed'
  LOOP
    IF v_r.winner_team_id = v_home THEN
      v_home_games := v_home_games + 1;
    ELSIF v_r.winner_team_id = v_away THEN
      v_away_games := v_away_games + 1;
    END IF;

    v_home_sets := v_home_sets
      + public.club_tournament_sets_won(v_r.home_set1, v_r.away_set1)
      + public.club_tournament_sets_won(v_r.home_set2, v_r.away_set2)
      + CASE
          WHEN v_r.home_stb IS NOT NULL AND v_r.away_stb IS NOT NULL
            THEN public.club_tournament_sets_won(v_r.home_stb, v_r.away_stb)
          ELSE 0
        END;
    v_away_sets := v_away_sets
      + public.club_tournament_sets_won(v_r.away_set1, v_r.home_set1)
      + public.club_tournament_sets_won(v_r.away_set2, v_r.home_set2)
      + CASE
          WHEN v_r.home_stb IS NOT NULL AND v_r.away_stb IS NOT NULL
            THEN public.club_tournament_sets_won(v_r.away_stb, v_r.home_stb)
          ELSE 0
        END;

    v_home_points := v_home_points
      + COALESCE(v_r.home_set1, 0) + COALESCE(v_r.home_set2, 0) + COALESCE(v_r.home_stb, 0);
    v_away_points := v_away_points
      + COALESCE(v_r.away_set1, 0) + COALESCE(v_r.away_set2, 0) + COALESCE(v_r.away_stb, 0);
  END LOOP;

  IF v_total > 0 AND v_done = v_total THEN
    IF v_home_games > v_away_games THEN
      v_winner := v_home;
      v_reason := 'games';
    ELSIF v_away_games > v_home_games THEN
      v_winner := v_away;
      v_reason := 'games';
    ELSIF v_home_sets > v_away_sets THEN
      v_winner := v_home;
      v_reason := 'sets';
    ELSIF v_away_sets > v_home_sets THEN
      v_winner := v_away;
      v_reason := 'sets';
    ELSIF v_home_points > v_away_points THEN
      v_winner := v_home;
      v_reason := 'games_sum';
    ELSIF v_away_points > v_home_points THEN
      v_winner := v_away;
      v_reason := 'games_sum';
    ELSE
      SELECT r.winner_team_id = c.home_team_id
        INTO v_last_home_won
      FROM club_league_confrontations c
      JOIN club_league_matchdays md ON md.id = c.matchday_id
      JOIN club_tournament_results r
        ON r.confrontation_id = c.id AND r.duo_order = 1
      WHERE c.tournament_id = p_tournament_id
        AND c.status = 'completed'
      ORDER BY md.matchday_number DESC
      LIMIT 1;

      IF v_last_home_won IS TRUE THEN
        v_winner := v_home;
        v_reason := 'court1';
      ELSIF v_last_home_won IS FALSE THEN
        -- winner of court 1 is away if home did not win and result exists
        SELECT r.winner_team_id INTO v_winner
        FROM club_league_confrontations c
        JOIN club_league_matchdays md ON md.id = c.matchday_id
        JOIN club_tournament_results r
          ON r.confrontation_id = c.id AND r.duo_order = 1
        WHERE c.tournament_id = p_tournament_id
          AND c.status = 'completed'
        ORDER BY md.matchday_number DESC
        LIMIT 1;
        v_reason := 'court1';
      ELSE
        v_reason := 'tie';
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'complete', v_total > 0 AND v_done = v_total,
    'home_team_id', v_home,
    'away_team_id', v_away,
    'home_name', v_home_name,
    'away_name', v_away_name,
    'home_games', v_home_games,
    'away_games', v_away_games,
    'home_sets', v_home_sets,
    'away_sets', v_away_sets,
    'home_points', v_home_points,
    'away_points', v_away_points,
    'winner_team_id', v_winner,
    'reason', v_reason
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.club_tournament_apply_derby_positions(p_tournament_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_result jsonb;
  v_winner uuid;
  v_home uuid;
  v_away uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF NOT public.is_club_league_tournament_owner(p_tournament_id) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  v_result := public.club_tournament_derby_result(p_tournament_id);
  IF COALESCE((v_result->>'complete')::boolean, false) IS NOT TRUE THEN
    RETURN v_result;
  END IF;

  v_winner := NULLIF(v_result->>'winner_team_id', '')::uuid;
  v_home := NULLIF(v_result->>'home_team_id', '')::uuid;
  v_away := NULLIF(v_result->>'away_team_id', '')::uuid;

  UPDATE players pl
  SET final_position = NULL
  WHERE pl.tournament_id = p_tournament_id;

  IF v_winner IS NULL THEN
    RETURN v_result;
  END IF;

  UPDATE players pl
  SET final_position = 1
  WHERE pl.tournament_id = p_tournament_id
    AND EXISTS (
      SELECT 1
      FROM club_league_players cp
      WHERE cp.team_id = v_winner
        AND (
          (cp.player_account_id IS NOT NULL AND cp.player_account_id = pl.player_account_id)
          OR (
            cp.phone_number IS NOT NULL
            AND pl.phone_number IS NOT NULL
            AND normalize_phone(cp.phone_number) = normalize_phone(pl.phone_number)
          )
        )
    );

  UPDATE players pl
  SET final_position = 2
  WHERE pl.tournament_id = p_tournament_id
    AND pl.final_position IS NULL
    AND EXISTS (
      SELECT 1
      FROM club_league_players cp
      WHERE cp.team_id = CASE WHEN v_winner = v_home THEN v_away ELSE v_home END
        AND (
          (cp.player_account_id IS NOT NULL AND cp.player_account_id = pl.player_account_id)
          OR (
            cp.phone_number IS NOT NULL
            AND pl.phone_number IS NOT NULL
            AND normalize_phone(cp.phone_number) = normalize_phone(pl.phone_number)
          )
        )
    );

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_club_tournament_results(
  p_confrontation_id uuid,
  p_results jsonb
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_c club_league_confrontations%ROWTYPE;
  v_t tournaments%ROWTYPE;
  v_md club_league_matchdays%ROWTYPE;
  v_needed integer;
  v_item jsonb;
  v_order integer;
  v_home_sets integer;
  v_away_sets integer;
  v_winner uuid;
  v_home_won integer := 0;
  v_away_won integer := 0;
  v_home_sets_total integer := 0;
  v_away_sets_total integer := 0;
  v_joker_team uuid;
  v_joker_order integer;
  v_outcome text;
  v_home_duo club_tournament_doubles%ROWTYPE;
  v_away_duo club_tournament_doubles%ROWTYPE;
  v_match uuid;
  v_p1 uuid;
  v_p2 uuid;
  v_p3 uuid;
  v_p4 uuid;
  v_seen integer[] := ARRAY[]::integer[];
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT * INTO v_c FROM club_league_confrontations WHERE id = p_confrontation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'confrontation_not_found';
  END IF;

  SELECT * INTO v_t FROM tournaments WHERE id = v_c.tournament_id;
  IF v_t.format IS DISTINCT FROM 'club_tournament' THEN
    RAISE EXCEPTION 'wrong_format';
  END IF;
  IF NOT public.is_club_league_tournament_owner(v_t.id) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  IF v_c.matchday_id IS NULL OR v_c.home_team_id IS NULL OR v_c.away_team_id IS NULL THEN
    RAISE EXCEPTION 'confrontation_incomplete';
  END IF;

  IF NOT public.club_tournament_matchday_closed(v_c.matchday_id) THEN
    RAISE EXCEPTION 'lineups_incomplete';
  END IF;

  SELECT * INTO v_md FROM club_league_matchdays WHERE id = v_c.matchday_id;

  v_needed := public.club_tournament_doubles_needed(v_t.id);
  IF p_results IS NULL OR jsonb_typeof(p_results) <> 'array' OR jsonb_array_length(p_results) <> v_needed THEN
    RAISE EXCEPTION 'wrong_double_count';
  END IF;

  SELECT j.winning_team_id, j.beneficiary_duo_order
    INTO v_joker_team, v_joker_order
  FROM club_tournament_jokers j
  WHERE j.applied_matchday_id = v_c.matchday_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_results)
  LOOP
    v_order := (v_item->>'duo_order')::integer;
    IF v_order IS NULL OR v_order < 1 OR v_order > v_needed OR v_order = ANY (v_seen) THEN
      RAISE EXCEPTION 'invalid_pair';
    END IF;
    v_seen := v_seen || v_order;

    v_home_sets := 0;
    v_away_sets := 0;
    IF (v_item->>'home_set1')::integer > (v_item->>'away_set1')::integer THEN
      v_home_sets := v_home_sets + 1;
    ELSIF (v_item->>'away_set1')::integer > (v_item->>'home_set1')::integer THEN
      v_away_sets := v_away_sets + 1;
    END IF;
    IF (v_item->>'home_set2')::integer > (v_item->>'away_set2')::integer THEN
      v_home_sets := v_home_sets + 1;
    ELSIF (v_item->>'away_set2')::integer > (v_item->>'home_set2')::integer THEN
      v_away_sets := v_away_sets + 1;
    END IF;
    IF v_home_sets = 1 AND v_away_sets = 1 THEN
      IF (v_item->>'home_stb') IS NULL OR (v_item->>'away_stb') IS NULL THEN
        RAISE EXCEPTION 'result_incomplete';
      END IF;
      IF (v_item->>'home_stb')::integer > (v_item->>'away_stb')::integer THEN
        v_home_sets := v_home_sets + 1;
      ELSIF (v_item->>'away_stb')::integer > (v_item->>'home_stb')::integer THEN
        v_away_sets := v_away_sets + 1;
      END IF;
    END IF;

    IF v_home_sets >= 2 THEN
      v_winner := v_c.home_team_id;
      v_home_won := v_home_won + 1;
    ELSIF v_away_sets >= 2 THEN
      v_winner := v_c.away_team_id;
      v_away_won := v_away_won + 1;
    ELSE
      RAISE EXCEPTION 'result_incomplete';
    END IF;

    v_home_sets_total := v_home_sets_total + v_home_sets;
    v_away_sets_total := v_away_sets_total + v_away_sets;

    SELECT * INTO v_home_duo
    FROM club_tournament_doubles
    WHERE matchday_id = v_c.matchday_id AND team_id = v_c.home_team_id AND duo_order = v_order;
    SELECT * INTO v_away_duo
    FROM club_tournament_doubles
    WHERE matchday_id = v_c.matchday_id AND team_id = v_c.away_team_id AND duo_order = v_order;
    IF v_home_duo.id IS NULL OR v_away_duo.id IS NULL THEN
      RAISE EXCEPTION 'lineups_incomplete';
    END IF;

    v_p1 := public.club_tournament_ensure_player(v_t.id, v_home_duo.player1_id);
    v_p2 := public.club_tournament_ensure_player(v_t.id, v_home_duo.player2_id);
    v_p3 := public.club_tournament_ensure_player(v_t.id, v_away_duo.player1_id);
    v_p4 := public.club_tournament_ensure_player(v_t.id, v_away_duo.player2_id);

    SELECT match_id INTO v_match
    FROM club_tournament_results
    WHERE confrontation_id = p_confrontation_id AND duo_order = v_order;

    IF v_match IS NULL THEN
      INSERT INTO matches (
        tournament_id, category_id, round, match_number, scheduled_time, court, status,
        player1_individual_id, player2_individual_id, player3_individual_id, player4_individual_id,
        team1_score_set1, team2_score_set1, team1_score_set2, team2_score_set2,
        team1_score_set3, team2_score_set3, rating_processed
      ) VALUES (
        v_t.id, v_c.category_id, 'club_tournament', v_order, v_c.scheduled_time, v_order::text, 'completed',
        v_p1, v_p2, v_p3, v_p4,
        (v_item->>'home_set1')::integer, (v_item->>'away_set1')::integer,
        (v_item->>'home_set2')::integer, (v_item->>'away_set2')::integer,
        NULLIF(v_item->>'home_stb', '')::integer, NULLIF(v_item->>'away_stb', '')::integer,
        false
      )
      RETURNING id INTO v_match;
    ELSE
      UPDATE matches
      SET
        status = 'completed',
        court = v_order::text,
        scheduled_time = v_c.scheduled_time,
        player1_individual_id = v_p1,
        player2_individual_id = v_p2,
        player3_individual_id = v_p3,
        player4_individual_id = v_p4,
        team1_score_set1 = (v_item->>'home_set1')::integer,
        team2_score_set1 = (v_item->>'away_set1')::integer,
        team1_score_set2 = (v_item->>'home_set2')::integer,
        team2_score_set2 = (v_item->>'away_set2')::integer,
        team1_score_set3 = NULLIF(v_item->>'home_stb', '')::integer,
        team2_score_set3 = NULLIF(v_item->>'away_stb', '')::integer,
        updated_at = now()
      WHERE id = v_match;
    END IF;

    INSERT INTO club_tournament_results (
      tournament_id, matchday_id, confrontation_id, duo_order,
      home_set1, away_set1, home_set2, away_set2, home_stb, away_stb,
      winner_team_id, joker_team_id, status, match_id, updated_at
    ) VALUES (
      v_t.id, v_c.matchday_id, v_c.id, v_order,
      (v_item->>'home_set1')::integer,
      (v_item->>'away_set1')::integer,
      (v_item->>'home_set2')::integer,
      (v_item->>'away_set2')::integer,
      NULLIF(v_item->>'home_stb', '')::integer,
      NULLIF(v_item->>'away_stb', '')::integer,
      v_winner,
      CASE WHEN v_joker_order = v_order THEN v_joker_team ELSE NULL END,
      'completed',
      v_match,
      now()
    )
    ON CONFLICT (matchday_id, duo_order) DO UPDATE
    SET
      confrontation_id = EXCLUDED.confrontation_id,
      home_set1 = EXCLUDED.home_set1,
      away_set1 = EXCLUDED.away_set1,
      home_set2 = EXCLUDED.home_set2,
      away_set2 = EXCLUDED.away_set2,
      home_stb = EXCLUDED.home_stb,
      away_stb = EXCLUDED.away_stb,
      winner_team_id = EXCLUDED.winner_team_id,
      joker_team_id = EXCLUDED.joker_team_id,
      status = 'completed',
      match_id = EXCLUDED.match_id,
      updated_at = now();
  END LOOP;

  IF (SELECT COUNT(*) FROM club_tournament_results WHERE confrontation_id = p_confrontation_id) <> v_needed THEN
    RAISE EXCEPTION 'wrong_double_count';
  END IF;

  IF v_home_won > v_away_won THEN
    v_outcome := 'home';
  ELSIF v_away_won > v_home_won THEN
    v_outcome := 'away';
  ELSE
    v_outcome := 'tie';
  END IF;

  UPDATE club_league_confrontations
  SET
    home_duos_won = v_home_won,
    away_duos_won = v_away_won,
    home_sets_won = v_home_sets_total,
    away_sets_won = v_away_sets_total,
    winner_team_id = CASE
      WHEN v_outcome = 'home' THEN v_c.home_team_id
      WHEN v_outcome = 'away' THEN v_c.away_team_id
      ELSE NULL
    END,
    status = 'completed',
    updated_at = now()
  WHERE id = v_c.id;

  DELETE FROM club_tournament_jokers WHERE from_matchday_id = v_c.matchday_id;

  RETURN v_outcome;
END;
$$;

REVOKE ALL ON FUNCTION public.club_tournament_matchday_closed(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.club_tournament_write_pairs(uuid, uuid, jsonb, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.club_tournament_order_matchday(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_club_tournament_doubles_draft(uuid, uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.force_close_club_tournament_matchday(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.club_tournament_lineup_status(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.club_tournament_ensure_player(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.club_tournament_derby_result(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.club_tournament_apply_derby_positions(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.club_tournament_can_see_doubles(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_club_tournament_doubles(uuid, uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_club_tournament_results(uuid, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.club_tournament_can_see_doubles(uuid, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.club_tournament_matchday_closed(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.club_tournament_lineup_status(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.club_tournament_derby_result(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_club_tournament_doubles_draft(uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_club_tournament_doubles(uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.force_close_club_tournament_matchday(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_club_tournament_results(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.club_tournament_apply_derby_positions(uuid) TO authenticated;
