-- HUB-123: organizer/staff manual add may bypass category eligibility.
-- Self-signup / Stripe / partner-match still enforced (auth.uid() is not the tournament owner).

CREATE OR REPLACE FUNCTION public.enforce_player_category_eligibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  cat record;
  pa record;
  accepted_upper text[];
  player_cat_upper text;
  resolved_pa_id uuid;
BEGIN
  IF NEW.category_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT id, name, accepted_levels, min_level, max_level
  INTO cat
  FROM public.tournament_categories
  WHERE id = NEW.category_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF (cat.accepted_levels IS NULL OR cardinality(cat.accepted_levels) = 0)
     AND cat.min_level IS NULL
     AND cat.max_level IS NULL THEN
    RETURN NEW;
  END IF;

  -- Auto-link missing player_account_id from phone or auth user before failing.
  IF NEW.player_account_id IS NULL THEN
    IF NEW.phone_number IS NOT NULL AND btrim(NEW.phone_number) <> '' THEN
      SELECT id
      INTO resolved_pa_id
      FROM public.player_accounts
      WHERE phone_number = NEW.phone_number
      LIMIT 1;

      IF resolved_pa_id IS NULL THEN
        -- Fallback: match by national last-9 digits when exact E.164 differs
        SELECT id
        INTO resolved_pa_id
        FROM public.player_accounts
        WHERE right(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g'), 9)
            = right(regexp_replace(NEW.phone_number, '\D', '', 'g'), 9)
          AND length(regexp_replace(coalesce(phone_number, ''), '\D', '', 'g')) >= 9
        ORDER BY created_at DESC
        LIMIT 1;
      END IF;
    END IF;

    IF resolved_pa_id IS NULL AND NEW.user_id IS NOT NULL THEN
      SELECT id
      INTO resolved_pa_id
      FROM public.player_accounts
      WHERE user_id = NEW.user_id
      LIMIT 1;
    END IF;

    IF resolved_pa_id IS NOT NULL THEN
      NEW.player_account_id := resolved_pa_id;
      IF NEW.user_id IS NULL THEN
        SELECT user_id INTO NEW.user_id
        FROM public.player_accounts
        WHERE id = resolved_pa_id;
      END IF;
    END IF;
  END IF;

  -- Organizer (tournament owner) adding manually: full category override.
  IF NEW.tournament_id IS NOT NULL AND public.is_tournament_owner(NEW.tournament_id) THEN
    RETURN NEW;
  END IF;

  IF NEW.player_account_id IS NULL THEN
    RAISE EXCEPTION
      'Inscrição bloqueada: a categoria "%" exige nível/categoria e o jogador não tem conta Padel1 ligada.',
      cat.name;
  END IF;

  SELECT id, name, player_category, level
  INTO pa
  FROM public.player_accounts
  WHERE id = NEW.player_account_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inscrição bloqueada: conta de jogador inválida.';
  END IF;

  IF cat.accepted_levels IS NOT NULL AND cardinality(cat.accepted_levels) > 0 THEN
    SELECT array_agg(upper(trim(both FROM x)))
    INTO accepted_upper
    FROM unnest(cat.accepted_levels) AS x;

    player_cat_upper := upper(trim(both FROM coalesce(pa.player_category, '')));

    IF player_cat_upper = '' OR NOT (player_cat_upper = ANY (accepted_upper)) THEN
      RAISE EXCEPTION
        'Inscrição bloqueada: % (categoria %) não é elegível para "%".',
        coalesce(pa.name, 'jogador'),
        coalesce(pa.player_category, 'sem categoria'),
        cat.name;
    END IF;
  END IF;

  IF cat.min_level IS NOT NULL OR cat.max_level IS NOT NULL THEN
    IF pa.level IS NULL THEN
      RAISE EXCEPTION
        'Inscrição bloqueada: % não tem nível numérico definido para "%".',
        coalesce(pa.name, 'jogador'),
        cat.name;
    END IF;
    IF cat.min_level IS NOT NULL AND pa.level < cat.min_level THEN
      RAISE EXCEPTION
        'Inscrição bloqueada: nível de % (%) abaixo do mínimo (%) em "%".',
        coalesce(pa.name, 'jogador'),
        pa.level,
        cat.min_level,
        cat.name;
    END IF;
    IF cat.max_level IS NOT NULL AND pa.level > cat.max_level THEN
      RAISE EXCEPTION
        'Inscrição bloqueada: nível de % (%) acima do máximo (%) em "%".',
        coalesce(pa.name, 'jogador'),
        pa.level,
        cat.max_level,
        cat.name;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
