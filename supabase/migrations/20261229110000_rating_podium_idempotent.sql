-- Idempotência do bónus de pódio e do reverso.
-- Não altera player_accounts.level. A chave continua a ser jogador + source_id.
-- O reprocessar de um torneio continua a poder reaplicar o pódio uma vez,
-- porque reverse_tournament_podium_bonus apaga a chave desse torneio.

CREATE INDEX IF NOT EXISTS player_rating_applications_source_id_idx
  ON public.player_rating_applications (source_id);

CREATE OR REPLACE FUNCTION public.apply_player_level_delta(
  p_player_account_id uuid,
  p_delta numeric,
  p_source_id uuid DEFAULT NULL::uuid,
  p_match_type text DEFAULT 'tournament'::text,
  p_match_won boolean DEFAULT NULL::boolean
)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_level_before NUMERIC;
  v_level_after NUMERIC;
  v_match_type TEXT;
  v_inserted INTEGER;
BEGIN
  SELECT level INTO v_level_before
  FROM player_accounts
  WHERE id = p_player_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'player_account % not found', p_player_account_id;
  END IF;

  -- Mesmo torneio/jogo + mesmo jogador: a segunda chamada devolve o nível actual
  -- e não volta a somar o delta, mesmo que o delta pedido seja diferente.
  IF p_source_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
      FROM player_rating_applications
      WHERE player_account_id = p_player_account_id
        AND source_id = p_source_id
    ) OR EXISTS (
      SELECT 1
      FROM player_level_history
      WHERE player_account_id = p_player_account_id
        AND source_id = p_source_id
    ) THEN
      INSERT INTO player_rating_applications (player_account_id, source_id)
      VALUES (p_player_account_id, p_source_id)
      ON CONFLICT DO NOTHING;
      RETURN v_level_before;
    END IF;

    INSERT INTO player_rating_applications (player_account_id, source_id)
    VALUES (p_player_account_id, p_source_id)
    ON CONFLICT DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted = 0 THEN
      RETURN v_level_before;
    END IF;
  END IF;

  v_level_after := GREATEST(0.5, LEAST(7.0, ROUND(v_level_before + p_delta, 2)));

  UPDATE player_accounts
  SET level = v_level_after,
      updated_at = now()
  WHERE id = p_player_account_id;

  v_match_type := COALESCE(NULLIF(p_match_type, ''), 'tournament');
  IF v_match_type NOT IN ('tournament', 'open_game') THEN
    v_match_type := 'tournament';
  END IF;

  INSERT INTO player_level_history (
    player_account_id,
    level_before,
    level_after,
    delta,
    match_type,
    match_won,
    source_id
  ) VALUES (
    p_player_account_id,
    ROUND(v_level_before, 2),
    ROUND(v_level_after, 2),
    ROUND(p_delta, 4),
    v_match_type,
    p_match_won,
    p_source_id
  );

  RETURN v_level_after;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reverse_tournament_podium_bonus(p_tournament_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r RECORD;
  reversed_count INTEGER := 0;
  v_level NUMERIC;
BEGIN
  IF p_tournament_id IS NULL THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT id, player_account_id, delta
    FROM player_level_history
    WHERE source_id = p_tournament_id
    ORDER BY created_at DESC, id DESC
  LOOP
    SELECT level INTO v_level
    FROM player_accounts
    WHERE id = r.player_account_id
    FOR UPDATE;

    IF v_level IS NOT NULL THEN
      UPDATE player_accounts
      SET
        level = GREATEST(0.5, LEAST(7.0, ROUND(v_level - COALESCE(r.delta, 0), 2))),
        updated_at = now()
      WHERE id = r.player_account_id;
    END IF;

    DELETE FROM player_level_history WHERE id = r.id;
    reversed_count := reversed_count + 1;
  END LOOP;

  DELETE FROM player_rating_applications WHERE source_id = p_tournament_id;

  RETURN reversed_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.apply_player_level_delta(uuid, numeric, uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_player_level_delta(uuid, numeric, uuid, text, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reverse_tournament_podium_bonus(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reverse_tournament_podium_bonus(uuid) TO authenticated, service_role;
