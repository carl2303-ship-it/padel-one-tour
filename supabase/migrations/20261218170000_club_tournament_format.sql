-- Torneio Clubes (club_tournament): same engine as Liga de Clubes, without changing club_league.
-- Public self-registration onto one team; organizer sets max players per team.

-- ---------------------------------------------------------------------------
-- Format check constraints (keep every existing format)
-- ---------------------------------------------------------------------------
ALTER TABLE tournaments
  DROP CONSTRAINT IF EXISTS tournaments_format_check;

ALTER TABLE tournaments
  ADD CONSTRAINT tournaments_format_check
  CHECK (format IN (
    'single_elimination',
    'round_robin',
    'groups_knockout',
    'individual_groups_knockout',
    'super_teams',
    'crossed_playoffs',
    'crossed_playoffs_teams',
    'mixed_gender',
    'mixed_american',
    'ladder',
    'swiss_teams',
    'club_league',
    'club_tournament'
  ));

ALTER TABLE tournament_categories
  DROP CONSTRAINT IF EXISTS tournament_categories_format_check;

ALTER TABLE tournament_categories
  ADD CONSTRAINT tournament_categories_format_check
  CHECK (format IN (
    'single_elimination',
    'round_robin',
    'groups_knockout',
    'individual_groups_knockout',
    'super_teams',
    'crossed_playoffs',
    'crossed_playoffs_teams',
    'mixed_gender',
    'mixed_american',
    'ladder',
    'swiss_teams',
    'club_league',
    'club_tournament'
  ));

ALTER TABLE tournaments
  ADD COLUMN IF NOT EXISTS club_max_players_per_team INTEGER;

COMMENT ON COLUMN tournaments.club_max_players_per_team IS
  'Torneio Clubes: máximo de jogadores por equipa. NULL nos outros formatos.';

ALTER TABLE tournaments
  DROP CONSTRAINT IF EXISTS tournaments_club_max_players_per_team_check;

ALTER TABLE tournaments
  ADD CONSTRAINT tournaments_club_max_players_per_team_check
  CHECK (
    club_max_players_per_team IS NULL
    OR (club_max_players_per_team >= 6 AND club_max_players_per_team <= 99)
  );

-- ---------------------------------------------------------------------------
-- Roster rules for club_tournament only
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_club_tournament_roster()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tournament_id UUID;
  v_format TEXT;
  v_max INTEGER;
  v_count INTEGER;
  v_already UUID;
BEGIN
  SELECT t.tournament_id, tn.format, tn.club_max_players_per_team
    INTO v_tournament_id, v_format, v_max
  FROM club_league_teams t
  JOIN tournaments tn ON tn.id = t.tournament_id
  WHERE t.id = NEW.team_id;

  IF v_format IS DISTINCT FROM 'club_tournament' THEN
    RETURN NEW;
  END IF;

  -- One player (account or phone) may belong to only one team in this tournament
  IF NEW.player_account_id IS NOT NULL THEN
    SELECT p.id INTO v_already
    FROM club_league_players p
    JOIN club_league_teams tm ON tm.id = p.team_id
    WHERE tm.tournament_id = v_tournament_id
      AND p.player_account_id = NEW.player_account_id
      AND p.id IS DISTINCT FROM NEW.id
    LIMIT 1;
    IF v_already IS NOT NULL THEN
      RAISE EXCEPTION 'already_registered';
    END IF;
  END IF;

  IF NEW.phone_number IS NOT NULL AND length(regexp_replace(NEW.phone_number, '\D', '', 'g')) >= 8 THEN
    SELECT p.id INTO v_already
    FROM club_league_players p
    JOIN club_league_teams tm ON tm.id = p.team_id
    WHERE tm.tournament_id = v_tournament_id
      AND p.phone_number IS NOT NULL
      AND normalize_phone(p.phone_number) = normalize_phone(NEW.phone_number)
      AND p.id IS DISTINCT FROM NEW.id
    LIMIT 1;
    IF v_already IS NOT NULL THEN
      RAISE EXCEPTION 'already_registered';
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM club_league_players
  WHERE team_id = NEW.team_id
    AND id IS DISTINCT FROM NEW.id;

  IF v_max IS NOT NULL AND v_count >= v_max THEN
    RAISE EXCEPTION 'team_full';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_club_tournament_roster ON club_league_players;
CREATE TRIGGER trg_enforce_club_tournament_roster
  BEFORE INSERT OR UPDATE OF team_id, player_account_id, phone_number
  ON club_league_players
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_club_tournament_roster();

-- ---------------------------------------------------------------------------
-- Public team list (names, occupancy, captain) — no roster phones
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_club_tournament_teams(p_tournament_id UUID)
RETURNS TABLE (
  team_id UUID,
  team_name TEXT,
  player_count INTEGER,
  max_players INTEGER,
  captain_name TEXT,
  spots_left INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_format TEXT;
  v_max INTEGER;
  v_status TEXT;
  v_public BOOLEAN;
BEGIN
  SELECT t.format, t.club_max_players_per_team, t.status, t.allow_public_registration
    INTO v_format, v_max, v_status, v_public
  FROM tournaments t
  WHERE t.id = p_tournament_id;

  IF v_format IS DISTINCT FROM 'club_tournament' THEN
    RETURN;
  END IF;

  -- Visible for active/completed public tournaments, or to the organizer (auth)
  IF NOT (
    (v_status IN ('active', 'completed', 'in_progress') AND COALESCE(v_public, false))
    OR EXISTS (
      SELECT 1 FROM tournaments tn
      WHERE tn.id = p_tournament_id AND tn.user_id = auth.uid()
    )
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    tm.id,
    tm.name,
    COALESCE((
      SELECT COUNT(*)::INTEGER FROM club_league_players p WHERE p.team_id = tm.id
    ), 0),
    COALESCE(v_max, 12),
    (
      SELECT p.name FROM club_league_players p
      WHERE p.team_id = tm.id AND p.is_captain = TRUE
      ORDER BY p.player_order
      LIMIT 1
    ),
    GREATEST(
      COALESCE(v_max, 12) - COALESCE((
        SELECT COUNT(*)::INTEGER FROM club_league_players p WHERE p.team_id = tm.id
      ), 0),
      0
    )
  FROM club_league_teams tm
  WHERE tm.tournament_id = p_tournament_id
  ORDER BY tm.registration_order, tm.name;
END;
$$;

GRANT EXECUTE ON FUNCTION public.list_club_tournament_teams(UUID) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- Self-registration: any level, choose a team, requires logged-in player account
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_club_tournament_player(
  p_tournament_id UUID,
  p_team_id UUID
)
RETURNS club_league_players
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t tournaments%ROWTYPE;
  v_team club_league_teams%ROWTYPE;
  v_pa player_accounts%ROWTYPE;
  v_count INTEGER;
  v_order INTEGER;
  v_row club_league_players%ROWTYPE;
  v_max INTEGER;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  SELECT * INTO v_t FROM tournaments WHERE id = p_tournament_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament_not_found';
  END IF;
  IF v_t.format IS DISTINCT FROM 'club_tournament' THEN
    RAISE EXCEPTION 'wrong_format';
  END IF;
  IF v_t.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'registration_closed';
  END IF;
  IF COALESCE(v_t.allow_public_registration, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'registration_closed';
  END IF;
  IF v_t.registration_deadline IS NOT NULL AND now() > v_t.registration_deadline THEN
    RAISE EXCEPTION 'registration_closed';
  END IF;

  SELECT * INTO v_team FROM club_league_teams WHERE id = p_team_id;
  IF NOT FOUND OR v_team.tournament_id IS DISTINCT FROM p_tournament_id THEN
    RAISE EXCEPTION 'team_not_found';
  END IF;

  SELECT * INTO v_pa
  FROM player_accounts
  WHERE user_id = auth.uid()
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'need_account';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM club_league_players p
    JOIN club_league_teams tm ON tm.id = p.team_id
    WHERE tm.tournament_id = p_tournament_id
      AND (
        p.player_account_id = v_pa.id
        OR (
          v_pa.phone_number IS NOT NULL
          AND p.phone_number IS NOT NULL
          AND normalize_phone(p.phone_number) = normalize_phone(v_pa.phone_number)
        )
      )
  ) THEN
    RAISE EXCEPTION 'already_registered';
  END IF;

  -- Lock the team row so two signups cannot exceed the cap
  PERFORM 1 FROM club_league_teams WHERE id = p_team_id FOR UPDATE;

  v_max := COALESCE(v_t.club_max_players_per_team, 12);
  SELECT COUNT(*) INTO v_count FROM club_league_players WHERE team_id = p_team_id;
  IF v_count >= v_max THEN
    RAISE EXCEPTION 'team_full';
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
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

GRANT EXECUTE ON FUNCTION public.register_club_tournament_player(UUID, UUID) TO authenticated;

-- Include the new cap on the public tournament payload
CREATE OR REPLACE FUNCTION public.get_public_tournament(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_row jsonb;
BEGIN
  SELECT row_to_json(t)::jsonb INTO v_row
  FROM (
    SELECT id, name, description, start_date, end_date, status, format,
           image_url, number_of_courts, match_duration_minutes,
           daily_start_time, daily_end_time, club_id, round_robin_type,
           allow_public_registration, registration_fee, member_price,
           non_member_price, has_dinner_option, visibility,
           club_max_players_per_team, registration_deadline
    FROM tournaments
    WHERE id = p_tournament_id
      AND (
        status IN ('active', 'completed')
        OR (allow_public_registration = true AND status = 'active')
      )
  ) t;

  RETURN v_row;
END;
$function$;
