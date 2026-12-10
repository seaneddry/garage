-- "Trip done, enter the odometer" push when a trip ends without an end odometer ----------
-- Fires for trips ended by the CarPlay shortcut (or anything outside the app). Trips ended
-- in the app set ended_via = 'app' and skip it: the app opens the trip straight away.

alter table public.garage_trips
  add column ended_via text check (ended_via in ('app', 'shortcut'));

create or replace function public.garage_trips_end_push()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.ended_at is null or new.end_odo is not null or new.ended_via = 'app' then return new; end if;
  if tg_op = 'UPDATE' and old.ended_at is not null then return new; end if;
  if not exists (select 1 from public.garage_push_subscriptions s where s.user_id = new.user_id) then return new; end if;
  -- Same call as the daily alerts job: the anon key passes the gateway, x-cron-secret authorises.
  perform net.http_post(
    url     := 'https://sqtfdpxhtnspdnthabwj.supabase.co/functions/v1/garage-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNxdGZkcHhodG5zcGRudGhhYndqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE0NDQyMDksImV4cCI6MjEwNzAyMDIwOX0._Zv9tc36cUmLc_RInmJjke_Q3s0MW6E-xq49L3qd7JI',
      'x-cron-secret', (select cron_secret from public.push_config where id = 1)),
    body    := jsonb_build_object('action', 'trip-ended', 'trip_id', new.id));
  return new;
end $$;
revoke execute on function public.garage_trips_end_push() from public, anon, authenticated;

-- AFTER, so the auto Work tagging (a BEFORE trigger) has already filled in the client.
create trigger garage_trips_end_push after insert or update of ended_at on public.garage_trips
  for each row execute function public.garage_trips_end_push();
