-- Work trip claims in the right direction ---------------------------------------------------
-- Office -> client and client -> office are often different road distances (one-way streets,
-- exits, U-turns). Trips record which way they went; clients keep both distances.

alter table public.garage_places
  add column back_km numeric(8,1) check (back_km >= 0);       -- client -> office by road

alter table public.garage_trips
  add column claim_leg text check (claim_leg in ('out', 'back')); -- out: office -> dest, back: dest -> office

-- Fills a trip in from a client place, for the direction it went.
create or replace function public.garage_apply_place(t public.garage_trips, p public.garage_places, p_leg text)
returns public.garage_trips language plpgsql set search_path = '' as $$
declare
  v_one numeric := case when p_leg = 'back' then p.back_km else p.office_km end;
begin
  t.purpose := 'work';
  t.client := coalesce(nullif(trim(t.client), ''), p.name);
  t.place_id := p.id;
  t.auto_tagged := true;
  if t.dest_lat is null then
    t.dest_lat := p.lat; t.dest_lng := p.lng; t.dest_label := p.name;
  end if;
  if t.claim_km is null then
    t.claim_leg := p_leg;
    if t.claim_return then
      if p.office_km is not null and p.back_km is not null then
        t.office_km := v_one;
        t.claim_km := p.office_km + p.back_km;
        t.claim_source := 'office';
      end if;
    elsif v_one is not null then
      t.office_km := v_one;
      t.claim_km := v_one;
      t.claim_source := 'office';
    end if;
  end if;
  return t;
end $$;

-- Ends at a client: heading out. Starts at a client: heading back.
create or replace function public.garage_trips_auto_tag()
returns trigger language plpgsql security definer set search_path = '' as $$
declare p public.garage_places;
begin
  if new.purpose <> 'private' or new.auto_tagged or new.end_lat is null then return new; end if;
  if tg_op = 'UPDATE' and old.end_lat is not null then return new; end if;
  p := public.garage_client_at(new.user_id, new.end_lat, new.end_lng);
  if p.id is not null then return public.garage_apply_place(new, p, 'out'); end if;
  p := public.garage_client_at(new.user_id, new.start_lat, new.start_lng);
  if p.id is not null then return public.garage_apply_place(new, p, 'back'); end if;
  return new;
end $$;

create or replace function public.garage_tag_trips_at_place(p_place uuid, p_apply boolean default false, p_days int default 120)
returns int language plpgsql set search_path = '' as $$
declare
  p public.garage_places;
  t public.garage_trips;
  v_out boolean;
  n int := 0;
begin
  select * into p from public.garage_places where id = p_place and user_id = auth.uid() and kind = 'client';
  if p.id is null then return 0; end if;
  for t in
    select * from public.garage_trips
     where user_id = auth.uid() and purpose = 'private' and started_at > now() - make_interval(days => p_days)
       and ((end_lat is not null and public.garage_km(p.lat, p.lng, end_lat, end_lng) * 1000 <= p.radius_m)
         or (start_lat is not null and public.garage_km(p.lat, p.lng, start_lat, start_lng) * 1000 <= p.radius_m))
  loop
    n := n + 1;
    if p_apply then
      v_out := t.end_lat is not null and public.garage_km(p.lat, p.lng, t.end_lat, t.end_lng) * 1000 <= p.radius_m;
      t := public.garage_apply_place(t, p, case when v_out then 'out' else 'back' end);
      update public.garage_trips
         set purpose = t.purpose, client = t.client, place_id = t.place_id, auto_tagged = true,
             dest_lat = t.dest_lat, dest_lng = t.dest_lng, dest_label = t.dest_label,
             office_km = t.office_km, claim_km = t.claim_km, claim_source = t.claim_source, claim_leg = t.claim_leg
       where id = t.id;
    end if;
  end loop;
  return n;
end $$;
