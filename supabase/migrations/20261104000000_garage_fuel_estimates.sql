-- Fuel estimates for trips: typical consumption and a fallback price per car -------------
-- Consumption is measured from full-tank fill-ups when there's enough data (auto), or the
-- figure typed here (manual). Price is what was last paid; fuel_price covers new cars.
alter table public.garage_vehicles
  add column consumption_l100 numeric(4,1) check (consumption_l100 > 0 and consumption_l100 < 50),
  add column consumption_mode text not null default 'auto' check (consumption_mode in ('auto', 'manual')),
  add column fuel_price numeric(5,2) check (fuel_price > 0 and fuel_price < 20);
