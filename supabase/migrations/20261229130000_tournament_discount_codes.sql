-- Códigos de desconto da inscrição de torneio (não é a loja / TORNEIO20).
-- Projecto: Padel1 rqiwnxcexsccguruiteq

BEGIN;

CREATE TABLE IF NOT EXISTS public.tournament_discount_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_user_id uuid NOT NULL,
  tournament_id uuid REFERENCES public.tournaments(id) ON DELETE CASCADE,
  code text NOT NULL,
  discount_percent numeric(5,2) NOT NULL,
  max_uses integer,
  used_count integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tournament_discount_codes_percent_chk
    CHECK (discount_percent > 0 AND discount_percent <= 100),
  CONSTRAINT tournament_discount_codes_max_uses_chk
    CHECK (max_uses IS NULL OR max_uses > 0),
  CONSTRAINT tournament_discount_codes_used_count_chk
    CHECK (used_count >= 0),
  CONSTRAINT tournament_discount_codes_code_format_chk
    CHECK (code = upper(code) AND code ~ '^[A-Z0-9_-]{3,32}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS tournament_discount_codes_org_code_uidx
  ON public.tournament_discount_codes (organizer_user_id, code);

CREATE INDEX IF NOT EXISTS tournament_discount_codes_tournament_idx
  ON public.tournament_discount_codes (tournament_id);

CREATE INDEX IF NOT EXISTS tournament_discount_codes_org_active_idx
  ON public.tournament_discount_codes (organizer_user_id, active);

COMMENT ON TABLE public.tournament_discount_codes IS
  'Códigos de desconto da inscrição de torneio. tournament_id NULL = todos os torneios do organizador.';

CREATE TABLE IF NOT EXISTS public.tournament_discount_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_id uuid NOT NULL REFERENCES public.tournament_discount_codes(id) ON DELETE CASCADE,
  tournament_id uuid NOT NULL REFERENCES public.tournaments(id) ON DELETE CASCADE,
  stripe_checkout_session_id text,
  player_phone text,
  status text NOT NULL DEFAULT 'pending',
  original_amount numeric(10,2) NOT NULL,
  discounted_amount numeric(10,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  redeemed_at timestamptz,
  CONSTRAINT tournament_discount_redemptions_status_chk
    CHECK (status IN ('pending', 'redeemed', 'cancelled'))
);

CREATE UNIQUE INDEX IF NOT EXISTS tournament_discount_redemptions_session_uidx
  ON public.tournament_discount_redemptions (stripe_checkout_session_id)
  WHERE stripe_checkout_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS tournament_discount_redemptions_code_status_idx
  ON public.tournament_discount_redemptions (code_id, status);

COMMENT ON TABLE public.tournament_discount_redemptions IS
  'Uso de código de desconto na inscrição. pending até o pagamento Stripe; redeemed após pagamento ou inscrição a 100%.';

CREATE OR REPLACE FUNCTION public.redeem_tournament_discount_code(p_code_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  updated integer;
BEGIN
  UPDATE public.tournament_discount_codes
  SET used_count = used_count + 1,
      updated_at = now()
  WHERE id = p_code_id
    AND active = true
    AND (max_uses IS NULL OR used_count < max_uses)
    AND (expires_at IS NULL OR expires_at > now());
  GET DIAGNOSTICS updated = ROW_COUNT;
  RETURN updated = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_tournament_discount_code(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_tournament_discount_code(uuid) TO service_role;

ALTER TABLE public.tournament_discount_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tournament_discount_redemptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tournament_discount_codes_organizer_all ON public.tournament_discount_codes;
CREATE POLICY tournament_discount_codes_organizer_all
  ON public.tournament_discount_codes
  FOR ALL
  TO authenticated
  USING (
    organizer_user_id = (SELECT auth.uid())
    OR public.is_super_admin()
    OR (
      tournament_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.tournaments t
        WHERE t.id = tournament_discount_codes.tournament_id
          AND t.user_id = (SELECT auth.uid())
      )
    )
    OR (
      tournament_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.tournaments t
        JOIN public.clubs c ON c.id = t.club_id
        WHERE t.id = tournament_discount_codes.tournament_id
          AND c.owner_id = (SELECT auth.uid())
      )
    )
  )
  WITH CHECK (
    organizer_user_id = (SELECT auth.uid())
    OR public.is_super_admin()
    OR (
      tournament_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.tournaments t
        WHERE t.id = tournament_discount_codes.tournament_id
          AND t.user_id = (SELECT auth.uid())
      )
    )
    OR (
      tournament_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.tournaments t
        JOIN public.clubs c ON c.id = t.club_id
        WHERE t.id = tournament_discount_codes.tournament_id
          AND c.owner_id = (SELECT auth.uid())
      )
    )
  );

DROP POLICY IF EXISTS tournament_discount_redemptions_organizer_select ON public.tournament_discount_redemptions;
CREATE POLICY tournament_discount_redemptions_organizer_select
  ON public.tournament_discount_redemptions
  FOR SELECT
  TO authenticated
  USING (
    public.is_super_admin()
    OR EXISTS (
      SELECT 1
      FROM public.tournament_discount_codes c
      WHERE c.id = tournament_discount_redemptions.code_id
        AND (
          c.organizer_user_id = (SELECT auth.uid())
          OR EXISTS (
            SELECT 1
            FROM public.tournaments t
            WHERE t.id = tournament_discount_redemptions.tournament_id
              AND t.user_id = (SELECT auth.uid())
          )
        )
    )
  );

REVOKE ALL ON TABLE public.tournament_discount_codes FROM anon, authenticated;
REVOKE ALL ON TABLE public.tournament_discount_redemptions FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tournament_discount_codes TO authenticated;
GRANT SELECT ON TABLE public.tournament_discount_redemptions TO authenticated;
GRANT ALL ON TABLE public.tournament_discount_codes TO service_role;
GRANT ALL ON TABLE public.tournament_discount_redemptions TO service_role;

COMMIT;
