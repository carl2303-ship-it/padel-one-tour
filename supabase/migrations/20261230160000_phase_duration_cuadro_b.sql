-- Duração por fase das eliminatórias e Cuadro B opcional.
-- Campo de fase vazio = duração das fases finais, depois a duração normal.
-- Cuadro B desligado por omissão: torneios existentes não mudam.
-- Projecto: Padel1 rqiwnxcexsccguruiteq

ALTER TABLE public.tournaments
  ADD COLUMN IF NOT EXISTS knockout_round_durations jsonb;

ALTER TABLE public.tournament_categories
  ADD COLUMN IF NOT EXISTS knockout_round_durations jsonb;

ALTER TABLE public.tournaments
  ADD COLUMN IF NOT EXISTS has_cuadro_b boolean NOT NULL DEFAULT false;

ALTER TABLE public.tournament_categories
  ADD COLUMN IF NOT EXISTS has_cuadro_b boolean;

COMMENT ON COLUMN public.tournaments.knockout_round_durations IS
  'Duração em minutos por fase eliminatória (round_of_32, round_of_16, quarterfinal, semifinal, final). Chave em falta = usa knockout_match_duration_minutes ou a duração normal.';

COMMENT ON COLUMN public.tournament_categories.knockout_round_durations IS
  'Duração em minutos por fase eliminatória desta categoria. Chave em falta = usa a duração das fases finais da categoria ou do torneio.';

COMMENT ON COLUMN public.tournaments.has_cuadro_b IS
  'Se verdadeiro, os formatos a eliminar e grupos+eliminatórias criam Cuadro B com os derrotados da primeira ronda.';

COMMENT ON COLUMN public.tournament_categories.has_cuadro_b IS
  'Cuadro B desta categoria. NULL = usa o valor do torneio.';
