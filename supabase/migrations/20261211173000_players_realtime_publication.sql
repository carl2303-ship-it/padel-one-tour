-- Enable realtime so Tour receives payment_status / payment_method updates
-- on players without a full page refresh (e.g. when Manager marks paid).
ALTER PUBLICATION supabase_realtime ADD TABLE public.players;
