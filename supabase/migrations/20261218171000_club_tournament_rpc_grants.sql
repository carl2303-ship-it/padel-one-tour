-- Tighten EXECUTE grants for Torneio Clubes RPCs.
REVOKE ALL ON FUNCTION public.list_club_tournament_teams(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_club_tournament_teams(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.list_club_tournament_teams(UUID) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.register_club_tournament_player(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.register_club_tournament_player(UUID, UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.register_club_tournament_player(UUID, UUID) TO authenticated;
