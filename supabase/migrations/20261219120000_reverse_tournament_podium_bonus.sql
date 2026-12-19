-- Reverte o bónus ELO de pódio de um torneio (source_id = tournament id).
-- Não mexe em rated_matches / wins / losses: apply_player_level_delta nunca os incrementou.
-- Não usar reverse_rating_for_source no id do torneio — reverse_player_rating decrementaria jogos rated.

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

  RETURN reversed_count;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.reverse_tournament_podium_bonus(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.reverse_tournament_podium_bonus(uuid) FROM anon;
GRANT  EXECUTE ON FUNCTION public.reverse_tournament_podium_bonus(uuid) TO authenticated;
