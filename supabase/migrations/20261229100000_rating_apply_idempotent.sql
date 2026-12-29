-- Idempotência da gravação de nível por jogo + jogador.
-- Não altera player_accounts.level. Só cria a chave única e passa a ignorar
-- uma segunda aplicação do mesmo source_id ao mesmo jogador.
-- O reprocessar continua a poder reaplicar depois de reverse_rating_for_source,
-- que apaga o histórico e a chave desse jogo.

CREATE TABLE IF NOT EXISTS public.player_rating_applications (
  player_account_id uuid NOT NULL REFERENCES public.player_accounts(id) ON DELETE CASCADE,
  source_id uuid NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (player_account_id, source_id)
);

ALTER TABLE public.player_rating_applications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.player_rating_applications FROM PUBLIC, anon, authenticated;

INSERT INTO public.player_rating_applications (player_account_id, source_id)
SELECT DISTINCT player_account_id, source_id
FROM public.player_level_history
WHERE source_id IS NOT NULL
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.update_player_rating(
  p_player_account_id uuid,
  p_new_level numeric,
  p_new_reliability numeric,
  p_match_won boolean DEFAULT NULL::boolean,
  p_source_id uuid DEFAULT NULL::uuid,
  p_match_type text DEFAULT 'tournament'::text
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_level_before NUMERIC;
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

  -- Mesmo jogo + mesmo jogador: a segunda chamada não mexe no nível,
  -- nem em rated_matches, nem no histórico.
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
      RETURN;
    END IF;

    INSERT INTO player_rating_applications (player_account_id, source_id)
    VALUES (p_player_account_id, p_source_id)
    ON CONFLICT DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted = 0 THEN
      RETURN;
    END IF;
  END IF;

  UPDATE player_accounts
  SET
    level = p_new_level,
    level_reliability_percent = GREATEST(
      p_new_reliability,
      COALESCE(level_reliability_percent, 0) - 2
    ),
    rated_matches = COALESCE(rated_matches, 0) + 1,
    wins = CASE
      WHEN p_match_won = TRUE THEN COALESCE(wins, 0) + 1
      ELSE COALESCE(wins, 0)
    END,
    losses = CASE
      WHEN p_match_won = FALSE THEN COALESCE(losses, 0) + 1
      ELSE COALESCE(losses, 0)
    END,
    updated_at = now()
  WHERE id = p_player_account_id;

  v_match_type := COALESCE(NULLIF(p_match_type, ''), 'tournament');
  IF v_match_type NOT IN ('tournament', 'open_game') THEN
    v_match_type := 'tournament';
  END IF;

  IF v_level_before IS NOT NULL THEN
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
      ROUND(p_new_level, 2),
      ROUND(p_new_level - v_level_before, 4),
      v_match_type,
      p_match_won,
      p_source_id
    );
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reverse_rating_for_source(p_source_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r RECORD;
  reversed_count INTEGER := 0;
BEGIN
  IF p_source_id IS NULL THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT id, player_account_id, delta, match_won
    FROM player_level_history
    WHERE source_id = p_source_id
    ORDER BY created_at DESC, id DESC
  LOOP
    PERFORM reverse_player_rating(r.player_account_id, r.delta, r.match_won);
    DELETE FROM player_level_history WHERE id = r.id;
    reversed_count := reversed_count + 1;
  END LOOP;

  DELETE FROM player_rating_applications WHERE source_id = p_source_id;

  RETURN reversed_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.update_player_rating(uuid, numeric, numeric, boolean, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_player_rating(uuid, numeric, numeric, boolean, uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reverse_rating_for_source(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reverse_rating_for_source(uuid) TO authenticated, service_role;
