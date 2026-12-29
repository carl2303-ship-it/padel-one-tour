-- Torneio Clubes: cada dupla joga um set. A Liga de Clubes continua com 2 sets + Super TB.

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
  v_home_set integer;
  v_away_set integer;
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

    IF NULLIF(v_item->>'home_set1', '') IS NULL OR NULLIF(v_item->>'away_set1', '') IS NULL THEN
      RAISE EXCEPTION 'result_incomplete';
    END IF;

    v_home_set := (v_item->>'home_set1')::integer;
    v_away_set := (v_item->>'away_set1')::integer;
    IF v_home_set < 0 OR v_away_set < 0 THEN
      RAISE EXCEPTION 'result_incomplete';
    END IF;

    v_home_sets := 0;
    v_away_sets := 0;
    v_winner := NULL;
    IF v_home_set > v_away_set THEN
      v_home_sets := 1;
      v_winner := v_c.home_team_id;
      v_home_won := v_home_won + 1;
    ELSIF v_away_set > v_home_set THEN
      v_away_sets := 1;
      v_winner := v_c.away_team_id;
      v_away_won := v_away_won + 1;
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
        v_home_set, v_away_set,
        NULL, NULL,
        NULL, NULL,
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
        team1_score_set1 = v_home_set,
        team2_score_set1 = v_away_set,
        team1_score_set2 = NULL,
        team2_score_set2 = NULL,
        team1_score_set3 = NULL,
        team2_score_set3 = NULL,
        updated_at = now()
      WHERE id = v_match;
    END IF;

    INSERT INTO club_tournament_results (
      tournament_id, matchday_id, confrontation_id, duo_order,
      home_set1, away_set1, home_set2, away_set2, home_stb, away_stb,
      winner_team_id, joker_team_id, status, match_id, updated_at
    ) VALUES (
      v_t.id, v_c.matchday_id, v_c.id, v_order,
      v_home_set,
      v_away_set,
      NULL,
      NULL,
      NULL,
      NULL,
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
      home_set2 = NULL,
      away_set2 = NULL,
      home_stb = NULL,
      away_stb = NULL,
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

REVOKE ALL ON FUNCTION public.save_club_tournament_results(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_club_tournament_results(uuid, jsonb) TO authenticated;

UPDATE public.tournament_categories tc
SET game_format = '1set'
FROM public.tournaments t
WHERE tc.tournament_id = t.id
  AND t.format = 'club_tournament'
  AND t.id = 'c81e7d4a-e32b-44b7-b08a-08ba36c5fa02';
