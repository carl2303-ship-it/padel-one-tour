-- UI already offers knockout_stage = 'none' ("Só grupos"), but the CHECK
-- constraint rejected it → PostgREST 400 / "Error updating category".
-- Seen on Torneio de Natal APC when editing groups after the draw.

ALTER TABLE public.tournament_categories
  DROP CONSTRAINT IF EXISTS tournament_categories_knockout_stage_check;

ALTER TABLE public.tournament_categories
  ADD CONSTRAINT tournament_categories_knockout_stage_check
  CHECK (
    knockout_stage IS NULL
    OR knockout_stage = ANY (
      ARRAY[
        'none'::text,
        'final'::text,
        'round_of_16'::text,
        'quarterfinals'::text,
        'semifinals'::text
      ]
    )
  );

ALTER TABLE public.tournaments
  DROP CONSTRAINT IF EXISTS tournaments_knockout_stage_check;

ALTER TABLE public.tournaments
  ADD CONSTRAINT tournaments_knockout_stage_check
  CHECK (
    knockout_stage IS NULL
    OR knockout_stage = ANY (
      ARRAY[
        'none'::text,
        'final'::text,
        'round_of_16'::text,
        'quarterfinals'::text,
        'semifinals'::text
      ]
    )
  );

COMMENT ON COLUMN public.tournament_categories.knockout_stage IS
  'Knockout stage for this category: none (groups only), final, semifinals, quarterfinals, round_of_16';
