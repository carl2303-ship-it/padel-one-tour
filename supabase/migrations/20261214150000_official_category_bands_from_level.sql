-- HUB-181: Align get_category_number_for_level to official Player bands
-- (same as levelToPlayerCategory since bafd296):
--   0–2.99 → 6 | 3–3.99 → 5 | 4–4.99 → 4 | 5–5.99 → 3 | 6–6.99 → 2 | ≥7 → 1
-- Then one-shot re-backfill player_accounts.player_category from level (+ M/F).
-- Does NOT touch player_accounts.level (categoria ≠ ELO).
--
-- Backfill runs via EXECUTE so the planner sees the new IMMUTABLE body
-- (CREATE OR REPLACE + plain UPDATE in the same transaction can keep stale inlining).

CREATE OR REPLACE FUNCTION public.get_category_number_for_level(p_level numeric)
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS $function$
  SELECT CASE
    WHEN p_level >= 7 THEN 1
    WHEN p_level >= 6 THEN 2
    WHEN p_level >= 5 THEN 3
    WHEN p_level >= 4 THEN 4
    WHEN p_level >= 3 THEN 5
    ELSE 6
  END;
$function$;

DO $migration$
BEGIN
  -- Re-backfill: gender column wins for M/F when known; else existing category prefix.
  EXECUTE $u$
    UPDATE player_accounts pa
    SET
      player_category = d.prefix || get_category_number_for_level(pa.level::numeric)::text,
      updated_at = now()
    FROM (
      SELECT
        id,
        CASE
          WHEN lower(coalesce(gender, '')) IN ('male', 'm', 'masculino') THEN 'M'
          WHEN lower(coalesce(gender, '')) IN ('female', 'f', 'feminino') THEN 'F'
          WHEN player_category ~* '^[MF][1-6]$' THEN upper(left(player_category, 1))
          ELSE NULL
        END AS prefix
      FROM player_accounts
      WHERE level IS NOT NULL
    ) d
    WHERE pa.id = d.id
      AND d.prefix IS NOT NULL
      AND pa.player_category IS DISTINCT FROM (d.prefix || get_category_number_for_level(pa.level::numeric)::text)
  $u$;

  -- Enrich prefix from organizer_players when still missing, then align
  EXECUTE $u$
    WITH hints AS (
      SELECT DISTINCT ON (pa.id)
        pa.id,
        CASE
          WHEN op.player_category ~* '^[MF]' THEN upper(left(op.player_category, 1))
          ELSE NULL
        END AS prefix
      FROM player_accounts pa
      JOIN organizer_players op
        ON regexp_replace(coalesce(op.phone_number,''), '[^0-9]', '', 'g')
         = regexp_replace(coalesce(pa.phone_number,''), '[^0-9]', '', 'g')
      WHERE pa.level IS NOT NULL
        AND (pa.player_category IS NULL OR pa.player_category !~* '^[MF][1-6]$')
        AND op.player_category ~* '^[MF]'
      ORDER BY pa.id, op.updated_at DESC NULLS LAST
    )
    UPDATE player_accounts pa
    SET
      player_category = h.prefix || get_category_number_for_level(pa.level::numeric)::text,
      updated_at = now()
    FROM hints h
    WHERE pa.id = h.id
      AND h.prefix IS NOT NULL
      AND pa.player_category IS DISTINCT FROM (h.prefix || get_category_number_for_level(pa.level::numeric)::text)
  $u$;
END;
$migration$;
