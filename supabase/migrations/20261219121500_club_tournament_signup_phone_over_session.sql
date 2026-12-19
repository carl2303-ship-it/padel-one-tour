-- Inscrição pública do Torneio Clubes: o telemóvel do formulário identifica a conta.
-- Uma sessão aberta (por exemplo a do organizador) não pode esconder uma conta Padel1
-- que existe com esse telemóvel. Sem telemóvel, mantém-se a conta da sessão.
-- Aplicar em Padel1 rqiwnxcexsccguruiteq.

CREATE OR REPLACE FUNCTION public.register_club_tournament_player(
  p_tournament_id uuid,
  p_team_id uuid,
  p_phone text DEFAULT NULL::text
)
RETURNS club_league_players
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_t tournaments%ROWTYPE;
  v_team club_league_teams%ROWTYPE;
  v_pa player_accounts%ROWTYPE;
  v_count INTEGER;
  v_order INTEGER;
  v_row club_league_players%ROWTYPE;
  v_max INTEGER;
  v_category UUID;
  v_phone TEXT;
BEGIN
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

  IF p_phone IS NOT NULL AND length(regexp_replace(p_phone, '\D', '', 'g')) >= 8 THEN
    v_phone := normalize_phone(p_phone);
    SELECT * INTO v_pa
    FROM player_accounts
    WHERE phone_number IS NOT NULL
      AND normalize_phone(phone_number) = v_phone
    LIMIT 1;
  ELSIF auth.uid() IS NOT NULL THEN
    SELECT * INTO v_pa
    FROM player_accounts
    WHERE user_id = auth.uid()
    LIMIT 1;
  ELSE
    RAISE EXCEPTION 'need_account';
  END IF;

  IF v_pa.id IS NULL THEN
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

  IF NOT EXISTS (
    SELECT 1
    FROM players pl
    WHERE pl.tournament_id = p_tournament_id
      AND (
        pl.player_account_id = v_pa.id
        OR (auth.uid() IS NOT NULL AND pl.user_id = auth.uid())
        OR (v_pa.user_id IS NOT NULL AND pl.user_id = v_pa.user_id)
        OR (
          v_pa.phone_number IS NOT NULL
          AND pl.phone_number IS NOT NULL
          AND normalize_phone(pl.phone_number) = normalize_phone(v_pa.phone_number)
        )
      )
  ) THEN
    SELECT c.id INTO v_category
    FROM tournament_categories c
    WHERE c.tournament_id = p_tournament_id
    ORDER BY c.created_at NULLS LAST, c.name
    LIMIT 1;

    INSERT INTO players (
      tournament_id, category_id, name, email, phone_number,
      user_id, player_account_id
    ) VALUES (
      p_tournament_id,
      v_category,
      COALESCE(NULLIF(trim(v_pa.name), ''), 'Jogador'),
      v_pa.email,
      v_pa.phone_number,
      COALESCE(v_pa.user_id, auth.uid()),
      v_pa.id
    );
  END IF;

  RETURN v_row;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_club_tournament_player(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_club_tournament_player(uuid, uuid, text) TO anon, authenticated;
