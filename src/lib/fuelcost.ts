import type { Cost, Vehicle } from '../types';
import { fuelIntervals, per100 } from './stats';
import { fmtUse, type ConsumptionUnit } from './units';

/** How much fuel a car uses and what it costs per litre, with where each figure came from. */
export interface FuelBasis {
  l100: number | null;
  l100Source: 'measured' | 'manual' | null;
  /** Full-tank stretches and km behind the measured figure. */
  measured: { l100: number; fills: number; km: number } | null;
  price: number | null;
  priceSource: 'last' | 'manual' | null;
  /** The fill-up the price came from. */
  lastFill: { on: string; grade: string | null } | null;
}

/** Below this many km of full-tank data, a measured figure is too rough to rely on. */
const MIN_MEASURED_KM = 300;

export function fuelBasis(vehicle: Vehicle | null | undefined, costs: Cost[] | null | undefined): FuelBasis {
  const mine = (costs ?? []).filter((c) => !vehicle || c.vehicle_id === vehicle.id);

  // Consumption: the last few full-to-full stretches, so it follows how the car is driven now.
  const recent = fuelIntervals(mine).slice(-6);
  const km = recent.reduce((s, i) => s + i.km, 0);
  const m = per100(recent);
  const measured = m !== null && km >= MIN_MEASURED_KM ? { l100: m, fills: recent.length, km } : null;
  const manualL100 = vehicle?.consumption_l100 ?? null;
  let l100: number | null = null;
  let l100Source: FuelBasis['l100Source'] = null;
  if (vehicle?.consumption_mode === 'manual' && manualL100 !== null) {
    l100 = manualL100;
    l100Source = 'manual';
  } else if (measured) {
    l100 = measured.l100;
    l100Source = 'measured';
  } else if (manualL100 !== null) {
    l100 = manualL100;
    l100Source = 'manual';
  }

  // Price: what was paid per litre at the latest fill-up with litres.
  const last = mine
    .filter((c) => c.kind === 'fuel' && c.litres && c.litres > 0 && c.amount && c.amount > 0)
    .sort((a, b) => b.occurred_on.localeCompare(a.occurred_on))[0];
  let price: number | null = null;
  let priceSource: FuelBasis['priceSource'] = null;
  if (last) {
    price = Math.round((last.amount! / last.litres!) * 100) / 100;
    priceSource = 'last';
  } else if (vehicle?.fuel_price) {
    price = vehicle.fuel_price;
    priceSource = 'manual';
  }

  return {
    l100,
    l100Source,
    measured,
    price,
    priceSource,
    lastFill: last ? { on: last.occurred_on, grade: last.fuel_grade } : null,
  };
}

export interface FuelEstimate {
  litres: number;
  cost: number | null;
}

/** Fuel for a distance, or null without a consumption figure. */
export function fuelFor(km: number | null, b: FuelBasis): FuelEstimate | null {
  if (km === null || km <= 0 || b.l100 === null) return null;
  const litres = (km * b.l100) / 100;
  return { litres, cost: b.price !== null ? Math.round(litres * b.price * 100) / 100 : null };
}

/** "8.4 L/100 km measured over 1,200 km · RM3.47/L RON97, paid 28 Oct" */
export function basisLine(b: FuelBasis, shortDate: (d: string) => string, unit: ConsumptionUnit = 'l100'): string {
  const use =
    b.l100Source === 'measured' && b.measured
      ? `${fmtUse(b.l100, unit)} measured over ${Math.round(b.measured.km).toLocaleString('en-MY')} km`
      : b.l100Source === 'manual'
        ? `${fmtUse(b.l100, unit)} (your figure)`
        : 'no consumption figure yet';
  const price =
    b.priceSource === 'last' && b.lastFill
      ? `RM${b.price!.toFixed(2)}/L${b.lastFill.grade ? ` ${b.lastFill.grade}` : ''}, paid ${shortDate(b.lastFill.on)}`
      : b.priceSource === 'manual'
        ? `RM${b.price!.toFixed(2)}/L (your figure)`
        : 'no fuel price yet';
  return `${use} · ${price}`;
}
