-- How each person sees fuel consumption. Figures are still stored as L/100 km.
alter table public.garage_settings
  add column consumption_unit text not null default 'l100' check (consumption_unit in ('l100', 'kmpl'));

-- A typed km/L figure is stored as L/100 km: two decimals so it converts back without drift.
alter table public.garage_vehicles alter column consumption_l100 type numeric(5,2);
