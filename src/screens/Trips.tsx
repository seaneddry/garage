import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Screen } from '../components/Screen';
import { Icon } from '../components/Icon';
import { Empty, ErrorNotice, Loading } from '../components/States';
import { useToast } from '../components/Toast';
import { getSettings, listCosts, listSavedPlaces, listReadings, listTripExtras, listTrips, saveTrip } from '../api';
import { fuelBasis, fuelFor } from '../lib/fuelcost';
import type { Cost } from '../types';
import { errorMessage, useBump, useQuery } from '../lib/useQuery';
import { useVehicle } from '../lib/vehicle';
import { addMonths, monthLabel, monthStart, rm, todayKL } from '../lib/format';
import { latestReading, monthPeriod } from '../lib/stats';
import { currentFix, klDate, minutesBetween, timeLabel, watchDistance } from '../lib/geo';
import { shareOrDownload, toCsv } from '../lib/csv';
import { tripKm } from '../lib/trips';
import { claimKm, needsRemeasure, officeClaim, officeOf, tripClaim, tripDestination, tripLeg } from '../lib/places';
import type { Trip } from '../types';

const LIVE_KEY = 'garage.liveTrip';

interface Live {
  id: string;
  startedAt: string;
  km: number;
}

function readLive(): Live | null {
  try {
    const raw = localStorage.getItem(LIVE_KEY);
    return raw ? (JSON.parse(raw) as Live) : null;
  } catch {
    return null;
  }
}

function writeLive(v: Live | null) {
  try {
    if (v) localStorage.setItem(LIVE_KEY, JSON.stringify(v));
    else localStorage.removeItem(LIVE_KEY);
  } catch {
    /* private mode: the trip still saves when stopped */
  }
}


export function Trips() {
  const navigate = useNavigate();
  const toast = useToast();
  const bump = useBump();
  const { vehicle } = useVehicle();
  const vid = vehicle?.id ?? '';
  const trips = useQuery(() => (vid ? listTrips(vid) : Promise.resolve([] as Trip[])), [vid]);
  const settings = useQuery(getSettings, []);
  const places = useQuery(listSavedPlaces, []);
  const readings = useQuery(() => (vid ? listReadings(vid) : Promise.resolve([])), [vid]);
  const [month, setMonth] = useState(monthStart(todayKL()));

  // ----- live GPS trip (only while the app is open)
  const [live, setLive] = useState<Live | null>(readLive);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const stopWatch = useRef<(() => void) | null>(null);
  const lastFix = useRef<{ lat: number; lng: number } | null>(null);
  const lastSaved = useRef(0);

  useEffect(() => {
    if (!live) return;
    const base = live.km;
    stopWatch.current = watchDistance(
      (kmSoFar, fix) => {
        lastFix.current = fix;
        const next = { ...live, km: base + kmSoFar };
        setLive(next);
        writeLive(next);
        // Save progress now and then, so a closed app doesn't lose the whole distance.
        if (Date.now() - lastSaved.current > 60000) {
          lastSaved.current = Date.now();
          void saveTrip(live.id, { distance_km: Math.round(next.km * 10) / 10, distance_source: 'gps' }).catch(() => {});
        }
      },
      (e) => setGpsError(e.message),
    );
    return () => stopWatch.current?.();
    // Restart the watch only when a different trip starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.id]);

  async function start() {
    if (!vehicle) return;
    setBusy(true);
    setGpsError(null);
    try {
      const fix = await currentFix();
      const startOdo = latestReading(readings.data ?? [])?.km ?? null;
      const id = await saveTrip(null, {
        vehicle_id: vehicle.id,
        started_at: new Date().toISOString(),
        start_lat: fix.lat,
        start_lng: fix.lng,
        start_odo: startOdo,
        distance_km: 0,
        distance_source: 'gps',
        purpose: 'private',
      });
      const next = { id, startedAt: new Date().toISOString(), km: 0 };
      writeLive(next);
      setLive(next);
      bump();
    } catch (e) {
      setGpsError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (!live) return;
    setBusy(true);
    stopWatch.current?.();
    try {
      const end = lastFix.current ?? (await currentFix().catch(() => null));
      await saveTrip(live.id, {
        ended_at: new Date().toISOString(),
        distance_km: Math.round(live.km * 10) / 10,
        distance_source: 'gps',
        end_lat: end?.lat ?? null,
        end_lng: end?.lng ?? null,
      });
      const id = live.id;
      writeLive(null);
      setLive(null);
      bump();
      toast(`Trip saved · ${live.km.toFixed(1)} km`);
      navigate(`/trips/${id}`);
    } catch (e) {
      setGpsError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  // ----- month view
  const period = monthPeriod(month);
  const inMonth = useMemo(
    () => (trips.data ?? []).filter((t) => klDate(t.started_at) >= period.from && klDate(t.started_at) < period.to),
    [trips.data, period.from, period.to],
  );
  const totalKm = inMonth.reduce((s, t) => s + (tripKm(t) ?? 0), 0);
  const work = inMonth.filter((t) => t.purpose === 'work');
  const costs = useQuery(() => (vehicle ? listCosts(vehicle.id) : Promise.resolve([] as Cost[])), [vehicle?.id]);
  const basis = fuelBasis(vehicle, costs.data);
  const fuelOf = (t: Trip) => fuelFor(tripKm(t), basis);
  const fuelSum = (list: Trip[]) => list.reduce((sum, t) => sum + (fuelOf(t)?.cost ?? 0), 0);
  const fuelWork = fuelSum(work);
  const fuelPrivate = fuelSum(inMonth.filter((t) => t.purpose !== 'work'));
  const workKm = work.reduce((s, t) => s + (claimKm(t) ?? 0), 0);
  const rate = settings.data?.claim_rate ?? null;
  const missingKm = work.filter((t) => claimKm(t) === null).length;
  const office = officeOf(places.data);
  // Work trips (any month) whose claim can be measured from the office but hasn't been,
  // or was measured the wrong way round before trips recorded their direction.
  const toMeasure = office
    ? (trips.data ?? []).filter(
        (t) => t.purpose === 'work' && tripDestination(t, office) && ((t.claim_km === null && t.claim_source !== 'manual') || needsRemeasure(t, office)),
      )
    : [];
  const [measuring, setMeasuring] = useState(false);

  async function measureAll() {
    if (!office) return;
    setMeasuring(true);
    let done = 0;
    try {
      for (const t of toMeasure) {
        const dest = tripDestination(t, office)!;
        await saveTrip(t.id, await officeClaim(office, dest, t.dest_label, t.claim_return, tripLeg(t, dest)));
        done++;
      }
      toast(`Updated ${done} work-trip claim${done === 1 ? '' : 's'}`);
    } catch (e) {
      toast(done ? `Measured ${done}, then: ${errorMessage(e)}` : errorMessage(e));
    } finally {
      setMeasuring(false);
      bump();
      trips.reload();
    }
  }
  const atEnd = month >= monthStart(todayKL());
  const workIds = work.map((t) => t.id).join(',');
  const extras = useQuery(() => listTripExtras(workIds ? workIds.split(',') : []), [workIds]);
  const claims = work.map((t) => tripClaim(t, extras.data ?? [], rate));
  const sum = (k: 'mileage' | 'tolls' | 'parking' | 'total') => claims.reduce((s, c) => s + c[k], 0);
  const extrasOf = (id: string) => (extras.data ?? []).filter((x) => x.trip_id === id);

  async function exportMonth() {
    const rows: (string | number | null)[][] = [
      ['Date', 'Start', 'End', 'Minutes', 'Distance driven (km)', 'Distance from', 'Purpose', 'Client / category', 'Destination', 'Claim (km)', 'Claim measured', 'Start odometer', 'End odometer', `Mileage (RM${rate !== null ? ` @ ${rate}/km` : ''})`, 'Tolls (RM)', 'Parking (RM)', 'Claim total (RM)', 'Notes'],
    ];
    for (const t of [...inMonth].reverse()) {
      const d = tripKm(t);
      const c = claimKm(t);
      const cl = t.purpose === 'work' ? tripClaim(t, extras.data ?? [], rate) : null;
      rows.push([
        klDate(t.started_at),
        timeLabel(t.started_at),
        t.ended_at ? timeLabel(t.ended_at) : '',
        minutesBetween(t.started_at, t.ended_at),
        d !== null ? d.toFixed(1) : '',
        t.distance_source ?? (t.start_odo !== null && t.end_odo !== null ? 'odometer' : ''),
        t.purpose,
        t.client,
        t.dest_label,
        c !== null ? c.toFixed(1) : '',
        t.purpose !== 'work' ? '' : t.claim_source === 'office' ? `from ${office?.label ?? 'office'}${t.claim_return ? ', return' : ', one way'}` : t.claim_source === 'manual' ? 'by hand' : 'distance driven',
        t.start_odo,
        t.end_odo,
        cl && rate !== null ? cl.mileage.toFixed(2) : '',
        cl && cl.tolls ? cl.tolls.toFixed(2) : '',
        cl && cl.parking ? cl.parking.toFixed(2) : '',
        cl ? cl.total.toFixed(2) : '',
        t.notes,
      ]);
    }
    rows.push([]);
    rows.push(['Work total', '', '', '', '', '', '', '', '', workKm.toFixed(1), '', '', '', sum('mileage').toFixed(2), sum('tolls').toFixed(2), sum('parking').toFixed(2), sum('total').toFixed(2), '']);
    await shareOrDownload(`trips-${month.slice(0, 7)}.csv`, toCsv(rows));
  }

  return (
    <Screen
      title="Trips"
      compact
      left={
        <button className="nav-button" onClick={() => navigate(-1)}>
          <Icon name="chevron-left" size={22} />
          Back
        </button>
      }
      right={
        <Link to="/trips/new" className="nav-button" aria-label="Add a trip by hand">
          <Icon name="plus" size={22} />
        </Link>
      }
    >
      <main className="page stack">
        <section className={`live-trip ${live ? 'is-live' : ''}`}>
          {live ? (
            <>
              <div className="live-top">
                <span className="live-dot" aria-hidden="true" />
                <span>Trip in progress · since {timeLabel(live.startedAt).split(', ')[1]}</span>
              </div>
              <div className="live-km num">{live.km.toFixed(1)} km</div>
              <div className="live-note">GPS counts only while Garage is open on screen. For hands-free trips, use the CarPlay Shortcut.</div>
              <button className="button button-primary button-block" disabled={busy} onClick={stop}>
                {busy ? 'Saving…' : 'End trip'}
              </button>
            </>
          ) : (
            <>
              <div className="live-top">
                <Icon name="gauge" size={18} />
                <span>Measure a drive with GPS</span>
              </div>
              <button className="button button-primary button-block" disabled={busy || !vehicle} onClick={start}>
                {busy ? 'Getting location…' : 'Start trip'}
              </button>
              <Link to="/settings/shortcuts" className="live-note link-clean">
                Or start and end trips automatically when your phone connects to CarPlay ›
              </Link>
            </>
          )}
          {gpsError ? (
            <div className="notice notice-error" role="alert">
              {gpsError}
            </div>
          ) : null}
        </section>

        <div className="stats-switch">
          <button className="round-button" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}>
            <Icon name="chevron-left" size={20} />
          </button>
          <strong>{monthLabel(month)}</strong>
          <button className="round-button" aria-label="Next month" disabled={atEnd} onClick={() => setMonth(addMonths(month, 1))}>
            <Icon name="chevron-right" size={20} />
          </button>
        </div>

        <div className="kpi-grid">
          <div className="kpi">
            <div className="kpi-label">Trips</div>
            <div className="kpi-value num">{inMonth.length}</div>
            <div className="kpi-note">{totalKm > 0 ? `${totalKm.toFixed(0)} km` : 'no distance yet'}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Work</div>
            <div className="kpi-value num">{workKm.toFixed(0)} km</div>
            <div className="kpi-note">
              {work.length} trip{work.length === 1 ? '' : 's'}
            </div>
          </div>
        </div>
        {work.length > 0 ? (
          <section className="claim-card">
            <span className="claim-card-label">{monthLabel(month)} claim</span>
            <span className="claim-card-total num">{rm(sum('total'))}</span>
            <span className="claim-card-line">
              <span>{rate !== null ? `Mileage · ${workKm.toFixed(1)} km × ${rm(rate)}` : <Link to="/settings">Set your claim rate</Link>}</span>
              <span className="num">{rm(sum('mileage'))}</span>
            </span>
            <span className="claim-card-line">
              <span>Tolls</span>
              <span className="num">{rm(sum('tolls'))}</span>
            </span>
            <span className="claim-card-line">
              <span>Parking</span>
              <span className="num">{rm(sum('parking'))}</span>
            </span>
          </section>
        ) : null}
        {inMonth.length > 0 && basis.l100 !== null && basis.price !== null ? (
          <section className="group">
            <div className="group-header">Fuel used (estimate)</div>
            <div className="group-body">
              <div className="row">
                <span className="row-label">Work trips</span>
                <span className="row-value num">≈ {rm(fuelWork)}</span>
              </div>
              <div className="row">
                <span className="row-label">Private trips</span>
                <span className="row-value num">≈ {rm(fuelPrivate)}</span>
              </div>
              {work.length > 0 && rate !== null ? (
                <div className="row">
                  <span className="row-label">Mileage claim vs work fuel</span>
                  <span className={`row-value num ${sum('mileage') >= fuelWork ? 'is-good-text' : 'is-bad-text'}`}>
                    {sum('mileage') >= fuelWork ? '+' : '−'}
                    {rm(Math.abs(sum('mileage') - fuelWork))}
                  </span>
                </div>
              ) : null}
            </div>
            <div className="group-footer">
              From the km driven at {basis.l100.toFixed(1)} L/100 km and RM{basis.price.toFixed(2)}/L. Trips without a distance aren't counted.
            </div>
          </section>
        ) : null}
        {work.length > 0 && !office ? (
          <div className="notice">
            Work trips claim the km you drove. <Link to="/settings/places">Set your office</Link> to claim office ↔ destination instead.
          </div>
        ) : null}
        {toMeasure.length > 0 ? (
          <button className="button button-secondary button-block" disabled={measuring} onClick={() => void measureAll()}>
            {measuring ? 'Measuring…' : `Update ${toMeasure.length} work-trip claim${toMeasure.length === 1 ? '' : 's'}`}
          </button>
        ) : null}
        {missingKm > 0 ? (
          <div className="notice notice-warn">
            {missingKm} work trip{missingKm === 1 ? ' has' : 's have'} no claim distance. Open {missingKm === 1 ? 'it' : 'them'} and pick the destination or add the km.
          </div>
        ) : null}

        {trips.error ? <ErrorNotice message={trips.error} onRetry={trips.reload} /> : null}
        {!trips.data && !trips.error ? <Loading /> : null}
        {trips.data && inMonth.length === 0 ? (
          <Empty icon="car" title="No trips this month" text="Start one above, set up the CarPlay Shortcut, or add one by hand." />
        ) : null}

        {inMonth.length > 0 ? (
          <section className="group">
            <div className="group-body">
              {inMonth.map((t) => {
                const d = t.purpose === 'work' ? claimKm(t) : tripKm(t);
                const ex = t.purpose === 'work' ? extrasOf(t.id).length : 0;
                const mins = minutesBetween(t.started_at, t.ended_at);
                return (
                  <Link to={`/trips/${t.id}`} className="tx-row" key={t.id}>
                    <span className="tx-main">
                      <span className="tx-title">
                        {timeLabel(t.started_at)}
                        {t.purpose === 'work' ? <span className="badge">Work{t.client ? ` · ${t.client}` : ''}</span> : null}
                      </span>
                      <span className="tx-sub">
                        {[
                          t.purpose === 'work' && t.dest_label ? `→ ${t.dest_label}` : null,
                          t.ended_at ? (mins !== null ? `${mins} min` : null) : 'in progress',
                          ex ? `${ex} toll${ex === 1 ? '' : 's'}/parking` : null,
                          fuelOf(t)?.cost ? `fuel ≈ ${rm(fuelOf(t)!.cost)}` : null,
                          t.source === 'shortcut' ? 'CarPlay' : t.distance_source === 'gps' ? 'GPS' : null]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    <span className="tx-amount num">
                      {d !== null ? `${d.toFixed(1)} km` : <span className="tx-removed">add km</span>}
                      {t.purpose === 'work' && t.claim_km !== null ? <span className="tx-sub">claim</span> : null}
                    </span>
                  </Link>
                );
              })}
            </div>
          </section>
        ) : null}
        {inMonth.length > 0 && basis.l100 !== null && basis.price !== null ? (
          <section className="group">
            <div className="group-header">Fuel used (estimate)</div>
            <div className="group-body">
              <div className="row">
                <span className="row-label">Work trips</span>
                <span className="row-value num">≈ {rm(fuelWork)}</span>
              </div>
              <div className="row">
                <span className="row-label">Private trips</span>
                <span className="row-value num">≈ {rm(fuelPrivate)}</span>
              </div>
              {work.length > 0 && rate !== null ? (
                <div className="row">
                  <span className="row-label">Mileage claim vs work fuel</span>
                  <span className={`row-value num ${sum('mileage') >= fuelWork ? 'is-good-text' : 'is-bad-text'}`}>
                    {sum('mileage') >= fuelWork ? '+' : '−'}
                    {rm(Math.abs(sum('mileage') - fuelWork))}
                  </span>
                </div>
              ) : null}
            </div>
            <div className="group-footer">
              From the km driven at {basis.l100.toFixed(1)} L/100 km and RM{basis.price.toFixed(2)}/L. Trips without a distance aren't counted.
            </div>
          </section>
        ) : null}

        {work.length > 0 ? (
          <Link to={`/trips/claim/${month.slice(0, 7)}`} className="button button-primary button-block">
            {monthLabel(month)} claim form (PDF)
          </Link>
        ) : null}
        {inMonth.length > 0 ? (
          <button className="button button-secondary button-block" onClick={() => void exportMonth()}>
            Export {monthLabel(month)} trips (CSV)
          </button>
        ) : null}
      </main>
    </Screen>
  );
}
