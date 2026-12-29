-- Duração opcional dos jogos das fases finais (quartos, meias, final).
-- NULL = usa a duração normal do torneio/categoria.
-- Projecto: Padel1 rqiwnxcexsccguruiteq

ALTER TABLE public.tournaments
  ADD COLUMN IF NOT EXISTS knockout_match_duration_minutes integer;

ALTER TABLE public.tournament_categories
  ADD COLUMN IF NOT EXISTS knockout_match_duration_minutes integer;

COMMENT ON COLUMN public.tournaments.knockout_match_duration_minutes IS
  'Duração em minutos dos jogos das fases finais (quartos, meias, final). NULL = igual à duração normal.';

COMMENT ON COLUMN public.tournament_categories.knockout_match_duration_minutes IS
  'Duração em minutos dos jogos das fases finais desta categoria. NULL = usa o valor do torneio ou a duração normal.';
