import { useEffect, useState } from 'react';
import { getSettings } from '../api';

/**
 * How fuel consumption is shown. Everything is stored and calculated as L/100 km; this only
 * changes what people see and type. km/L = 100 ÷ L/100 km.
 */
export type ConsumptionUnit = 'l100' | 'kmpl';

const KEY = 'garage.consumption-unit';

function cached(): ConsumptionUnit {
  try {
    return localStorage.getItem(KEY) === 'kmpl' ? 'kmpl' : 'l100';
  } catch {
    return 'l100';
  }
}

export function rememberUnit(u: ConsumptionUnit) {
  try {
    localStorage.setItem(KEY, u);
  } catch {
    /* private mode: the account setting still applies on next load */
  }
}

/** The signed-in person's unit: instant from this device, then confirmed from their settings. */
export function useConsumptionUnit(): ConsumptionUnit {
  const [unit, setUnit] = useState<ConsumptionUnit>(cached);
  useEffect(() => {
    let live = true;
    getSettings()
      .then((s) => {
        const u: ConsumptionUnit = s?.consumption_unit === 'kmpl' ? 'kmpl' : 'l100';
        rememberUnit(u);
        if (live) setUnit(u);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return unit;
}

/** An L/100 km figure in the chosen unit. */
export function inUnit(l100: number, u: ConsumptionUnit): number {
  return u === 'kmpl' ? 100 / l100 : l100;
}

/** A figure typed in the chosen unit, back to L/100 km. */
export function fromUnit(v: number, u: ConsumptionUnit): number {
  return u === 'kmpl' ? 100 / v : v;
}

export function unitLabel(u: ConsumptionUnit, short = false): string {
  return u === 'kmpl' ? 'km/L' : short ? 'L/100' : 'L/100 km';
}

/** "8.4 L/100 km" or "11.9 km/L" */
export function fmtUse(l100: number | null | undefined, u: ConsumptionUnit, short = false): string {
  if (l100 === null || l100 === undefined || !(l100 > 0)) return '—';
  return `${inUnit(l100, u).toFixed(1)} ${unitLabel(u, short)}`;
}
