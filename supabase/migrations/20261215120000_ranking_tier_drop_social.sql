-- HUB-189: remover tier Social do ranking 12m.
-- Escala restante: master | regular. Valores legados 'social' → regular.

ALTER TABLE public.tournaments
  DROP CONSTRAINT IF EXISTS tournaments_ranking_tier_check;

UPDATE public.tournaments
SET ranking_tier = 'regular'
WHERE ranking_tier = 'social';

ALTER TABLE public.tournaments
  ADD CONSTRAINT tournaments_ranking_tier_check
  CHECK (ranking_tier IS NULL OR ranking_tier IN ('master', 'regular'));

COMMENT ON COLUMN public.tournaments.ranking_tier IS
  'Pontos ranking 12m: master (longos/>2h/APC) ou regular (≤2h / semana). NULL = inferir por duração/nome. Social removido.';
