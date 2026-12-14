import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Screen } from '../components/Screen';
import { ConfirmSheet } from '../components/ConfirmSheet';
import { ErrorNotice, Loading } from '../components/States';
import { useToast } from '../components/Toast';
import { addTripExtra, deleteTrip, getSettings, getTrip, linkTripExtra, listSavedPlaces, listReadings, listTripExtras, listUnclaimedTolls, saveTrip, unlinkTripExtra } from '../api';
import { PlacePicker } from '../components/PlacePicker';
import { Icon } from '../components/Icon';
import { guessExtraKind, legKm, officeOf, placeAt, placeName, tripClaim, tripDestination, tripLeg, type Leg, type Pt } from '../lib/places';
import { parseAmount, rm } from '../lib/format';
import { klDate } from '../lib/geo';
import { tripKm } from '../lib/trips';
import { basisLine, fuelBasis, fuelFor } from '../lib/fuelcost';
import { unitLabel, useConsumptionUnit } from '../lib/units';
import { shortDate } from '../lib/format';
import { listCosts } from '../api';
import type { Cost } from '../types';
import { latestReading } from '../lib/stats';
import { errorMessage, useBump, useQuery } from '../lib/useQuery';
import { useVehicle } from '../lib/vehicle';
import { mapLinks } from '../lib/geo';
import { useGoBack } from '../lib/useGoBack';

/** ISO timestamp -> value for <input type="datetime-local">, in Malaysia time. */
function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(Date.parse(iso) + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 16);
}

function fromLocalInput(v: string): string | null {
  if (!v) return null;
  return new Date(Date.parse(`${v}:00+08:00`)).toISOString();
}

function int(v: string): number | null {
  const n = Number(v.replace(/[,\s]/g, ''));
  return v.trim() !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export function TripForm() {
  const { id } = useParams();
  // From the "Trip done, enter the odometer reading" notification.
  const [params] = useSearchParams();
  const askOdo = params.get('odo') === '1';
  const endOdoRef = useRef<HTMLInputElement>(null);
  const isNew = !id || id === 'new';
  const navigate = useNavigate();
  const goBack = useGoBack();
  const toast = useToast();
  const bump = useBump();
  const { vehicle } = useVehicle();
  const costs = useQuery(() => (vehicle ? listCosts(vehicle.id) : Promise.resolve([] as Cost[])), [vehicle?.id]);
  const unit = useConsumptionUnit();
  const existing = useQuery(() => (isNew ? Promise.resolve(null) : getTrip(id!)), [id]);
  const readings = useQuery(() => (isNew && vehicle ? listReadings(vehicle.id) : Promise.resolve([])), [isNew, vehicle?.id]);

  const [started, setStarted] = useState(toLocalInput(new Date().toISOString()));
  const [ended, setEnded] = useState('');
  const [purpose, setPurpose] = useState<'private' | 'work'>('private');
  const [client, setClient] = useState('');
  const [distance, setDistance] = useState('');
  const [startOdo, setStartOdo] = useState('');
  const [endOdo, setEndOdo] = useState('');
  const [notes, setNotes] = useState('');
  // Work claim: office <-> destination
  const settings = useQuery(getSettings, []);
  const places = useQuery(listSavedPlaces, []);
  const office = officeOf(places.data);
  const clients = (places.data ?? []).filter((p) => p.kind === 'client');
  // Tolls & parking (saved straight away, on existing trips)
  const extras = useQuery(() => (isNew ? Promise.resolve([]) : listTripExtras([id!])), [id]);
  const tripDay = existing.data ? klDate(existing.data.started_at) : null;
  const unclaimed = useQuery(() => (tripDay ? listUnclaimedTolls(tripDay, tripDay) : Promise.resolve([])), [tripDay]);
  const [extraKind, setExtraKind] = useState<'toll' | 'parking'>('toll');
  const [extraAmount, setExtraAmount] = useState('');
  const [extraLabel, setExtraLabel] = useState('');
  const [extraBusy, setExtraBusy] = useState(false);
  const [dest, setDest] = useState<(Pt & { label: string | null }) | null>(null);
  // Road km each way between the office and the destination, filled in as needed.
  const [outKm, setOutKm] = useState<number | null>(null);
  const [backKm, setBackKm] = useState<number | null>(null);
  const [leg, setLeg] = useState<Leg>('out');
  const [roundTrip, setRoundTrip] = useState(false);
  const [claimText, setClaimText] = useState('');
  const [picking, setPicking] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const autoMeasured = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const loaded = useRef(false);

  useEffect(() => {
    const t = existing.data;
    if (!t || loaded.current) return;
    loaded.current = true;
    setStarted(toLocalInput(t.started_at));
    setEnded(toLocalInput(t.ended_at));
    setPurpose(t.purpose);
    setClient(t.client ?? '');
    setDistance(t.distance_km !== null ? String(t.distance_km) : '');
    setStartOdo(t.start_odo !== null ? String(t.start_odo) : '');
    setEndOdo(t.end_odo !== null ? String(t.end_odo) : '');
    setNotes(t.notes ?? '');
    const d = t.dest_lat !== null && t.dest_lng !== null ? { lat: t.dest_lat, lng: t.dest_lng, label: t.dest_label } : null;
    if (d) setDest(d);
    const l = tripLeg(t, d);
    setLeg(l);
    // Older trips measured every claim office → destination, whichever way they went.
    if (t.claim_source === 'office' && t.office_km !== null) {
      if (t.claim_leg === 'back') setBackKm(t.office_km);
      else setOutKm(t.office_km); // 'out', or an older trip (measured office → destination)
    }
    setRoundTrip(t.claim_return);
    setClaimText(t.claim_source === 'manual' && t.claim_km !== null ? String(t.claim_km) : '');
  }, [existing.data]);

  /** A new destination: forget distances measured for the old one. */
  function pickDest(to: Pt & { label: string | null }) {
    setDest(to);
    setPicking(false);
    setClaimError(null);
    setOutKm(null);
    setBackKm(null);
  }

  // Measure whichever direction(s) the claim needs and we don't have yet.
  useEffect(() => {
    if (purpose !== 'work' || !office || !dest || measuring) return;
    const need: Leg[] = [];
    if ((leg === 'out' || roundTrip) && outKm === null) need.push('out');
    if ((leg === 'back' || roundTrip) && backKm === null) need.push('back');
    if (!need.length) return;
    const saved = placeAt(clients, dest, ['client']);
    let live = true;
    setMeasuring(true);
    setClaimError(null);
    void (async () => {
      try {
        for (const l of need) {
          // A saved client already knows both distances.
          const known = l === 'out' ? saved?.office_km : saved?.back_km;
          const km = known ?? (await legKm(office, dest, l));
          if (!live) return;
          if (l === 'out') setOutKm(km);
          else setBackKm(km);
        }
      } catch (err) {
        if (live) setClaimError(errorMessage(err));
      } finally {
        if (live) setMeasuring(false);
      }
    })();
    return () => {
      live = false;
      setMeasuring(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purpose, office?.lat, office?.lng, dest, leg, roundTrip, outKm, backKm, places.data]);

  // A work trip with GPS: the destination is whichever end is further from the office.
  useEffect(() => {
    const t = existing.data;
    if (purpose !== 'work' || !office || !t || dest || autoMeasured.current) return;
    const far = tripDestination(t, office);
    if (!far) return;
    autoMeasured.current = true;
    setLeg(tripLeg(t, far));
    void (async () => {
      const label = await placeName(far).catch(() => null);
      pickDest({ ...far, label });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purpose, office?.lat, office?.lng, existing.data, dest]);

  // A new trip starts from the latest odometer Garage knows, like trips started by CarPlay.
  const prefilled = useRef(false);
  useEffect(() => {
    if (!isNew || prefilled.current || !readings.data) return;
    prefilled.current = true;
    const latest = latestReading(readings.data);
    if (latest) setStartOdo((v) => v || String(latest.km));
  }, [isNew, readings.data]);

  const s = int(startOdo);
  const e = int(endOdo);
  const fromOdo = s !== null && e !== null && e > s ? e - s : null;
  const distN = distance.trim() === '' ? null : Number(distance);
  const claimTyped = claimText.trim() === '' ? null : Number(claimText);
  const oneWay = leg === 'out' ? outKm : backKm;
  const fromOffice = roundTrip
    ? outKm !== null && backKm !== null
      ? Math.round((outKm + backKm) * 10) / 10
      : null
    : oneWay;
  const valid = (claimTyped === null || (Number.isFinite(claimTyped) && claimTyped >= 0)) && Boolean(started) && (distN === null || (Number.isFinite(distN) && distN >= 0)) && Boolean(vehicle);

  async function save() {
    if (!valid || !vehicle) return;
    setBusy(true);
    setError(null);
    try {
      const t = existing.data;
      // A distance typed by hand wins; otherwise the odometer difference; otherwise keep GPS.
      const typed = distN !== null && (!t || distN !== t.distance_km);
      const distance_km = typed ? distN : fromOdo ?? t?.distance_km ?? null;
      const distance_source = typed ? 'manual' : fromOdo !== null && !t?.distance_km ? 'odometer' : t?.distance_source ?? null;
      await saveTrip(isNew ? null : id!, {
        vehicle_id: t?.vehicle_id ?? vehicle.id,
        started_at: fromLocalInput(started)!,
        ended_at: fromLocalInput(ended),
        purpose,
        client: client.trim() || null,
        distance_km,
        distance_source,
        start_odo: s,
        end_odo: e,
        notes: notes.trim() || null,
        dest_label: dest?.label ?? null,
        dest_lat: dest?.lat ?? null,
        dest_lng: dest?.lng ?? null,
        office_km: dest ? oneWay : null,
        claim_leg: dest ? leg : null,
        claim_return: roundTrip,
        claim_km: claimTyped ?? (dest ? fromOffice : null),
        claim_source: claimTyped !== null ? 'manual' : dest && fromOffice !== null ? 'office' : null,
        place_id: dest ? placeAt(clients, dest, ['client'])?.id ?? null : null,
      });
      bump();
      toast('Saved');
      goBack();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  async function remove() {
    if (isNew) return;
    setBusy(true);
    try {
      await deleteTrip(id!);
      bump();
      toast('Trip deleted');
      navigate('/trips', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      setConfirm(false);
    }
  }

  async function extraAction(fn: () => Promise<void>, msg: string) {
    setExtraBusy(true);
    try {
      await fn();
      extras.reload();
      unclaimed.reload();
      bump();
      toast(msg);
    } catch (err) {
      toast(errorMessage(err));
    } finally {
      setExtraBusy(false);
    }
  }

  function addExtra() {
    const amt = parseAmount(extraAmount);
    if (amt === null || amt <= 0 || isNew) return;
    void extraAction(async () => {
      await addTripExtra(id!, extraKind, amt, extraLabel.trim() || null);
      setExtraAmount('');
      setExtraLabel('');
    }, extraKind === 'toll' ? 'Toll added' : 'Parking added');
  }

  const t = existing.data;
  const waiting = !isNew && !t && !existing.error;

  // Opened from the notification: bring the end odometer box into view, ready to type.
  const odoShown = useRef(false);
  useEffect(() => {
    if (!askOdo || !t || odoShown.current) return;
    odoShown.current = true;
    window.setTimeout(() => {
      endOdoRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      endOdoRef.current?.focus({ preventScroll: true });
    }, 350);
  }, [askOdo, t]);
  const rate = settings.data?.claim_rate ?? null;
  const claimNowKm = claimTyped ?? (dest ? fromOffice : null) ?? (t ? tripKm(t) : fromOdo) ?? 0;
  const drivenKm = distN ?? fromOdo ?? t?.distance_km ?? null;
  const basis = fuelBasis(vehicle, costs.data);
  const fuel = fuelFor(drivenKm, basis);
  const claim = t ? tripClaim({ ...t, purpose: 'work', claim_km: claimNowKm }, extras.data ?? [], rate) : null;

  return (
    <Screen
      title={isNew ? 'New trip' : 'Trip'}
      compact
      className="screen-form"
      left={
        <button className="nav-button" onClick={() => goBack()}>
          Cancel
        </button>
      }
      right={
        <button className="nav-button nav-button-strong" disabled={!valid || busy} onClick={save}>
          Save
        </button>
      }
    >
      <main className="page stack">
        {existing.error ? <ErrorNotice message={existing.error} onRetry={existing.reload} /> : null}
        {waiting ? <Loading /> : null}
        {!waiting ? (
          <>
            {askOdo && t && t.end_odo === null ? (
              <div className="notice notice-ask">
                <Icon name="gauge" size={20} />
                <span>
                  <strong>Trip done.</strong> Enter the end odometer below
                  {t.start_odo !== null ? ` (it started at ${t.start_odo.toLocaleString('en-MY')} km)` : ''}, then Save.
                </span>
              </div>
            ) : null}
            {t?.auto_tagged && t.purpose === 'work' && purpose === 'work' ? (
              <div className="notice notice-auto">
                <Icon name="check" size={20} />
                <span>
                  Tagged <strong>Work</strong> automatically: this trip started or ended at <strong>{t.client ?? t.dest_label ?? 'a saved client'}</strong>.
                  <button className="link-button" onClick={() => setPurpose('private')}>
                    Not a work trip
                  </button>
                </span>
              </div>
            ) : null}
            <div className="segmented segmented-2" role="group" aria-label="Purpose">
              <button aria-pressed={purpose === 'private'} onClick={() => setPurpose('private')}>
                Private
              </button>
              <button aria-pressed={purpose === 'work'} onClick={() => setPurpose('work')}>
                Work
              </button>
            </div>

            <div className="group">
              <div className="group-body">
                {purpose === 'work' ? (
                  <label className="row-input">
                    <span className="row-label">Client / category</span>
                    <input placeholder="e.g. Client meeting" value={client} onChange={(ev) => setClient(ev.target.value)} />
                  </label>
                ) : null}
                <label className="row-input">
                  <span className="row-label">Started</span>
                  <input type="datetime-local" value={started} onChange={(ev) => setStarted(ev.target.value)} />
                </label>
                <label className="row-input">
                  <span className="row-label">Ended</span>
                  <input type="datetime-local" value={ended} onChange={(ev) => setEnded(ev.target.value)} />
                </label>
              </div>
            </div>

            {purpose === 'work' ? (
              <div className="group">
                <div className="group-header">Claim</div>
                <div className="group-body">
                  <button className="row" onClick={() => setPicking((v) => !v)}>
                    <span className="row-label">
                      Destination
                      <span className="row-sub">{dest ? dest.label ?? `${dest.lat.toFixed(5)}, ${dest.lng.toFixed(5)}` : 'Where the work was'}</span>
                    </span>
                    <span className="row-value">{measuring ? 'Measuring…' : oneWay !== null && dest ? `${oneWay.toFixed(1)} km` : picking ? 'Close' : dest ? '' : 'Pick'}</span>
                    <Icon name="chevron-right" size={18} />
                  </button>
                  {dest && !roundTrip ? (
                    <div className="row row-leg">
                      <span className="row-label">Direction</span>
                      <div className="segmented segmented-2 segmented-small" role="group" aria-label="Direction">
                        <button aria-pressed={leg === 'out'} onClick={() => setLeg('out')}>
                          To client
                        </button>
                        <button aria-pressed={leg === 'back'} onClick={() => setLeg('back')}>
                          Back to office
                        </button>
                      </div>
                    </div>
                  ) : null}
                  <label className="row">
                    <span className="row-label">
                      Return to office too
                      <span className="row-sub">A there-and-back trip logged as one: both directions added</span>
                    </span>
                    <span className="switch">
                      <input type="checkbox" checked={roundTrip} onChange={(ev) => setRoundTrip(ev.target.checked)} />
                      <span className="switch-track" />
                    </span>
                  </label>
                  <label className="row-input">
                    <span className="row-label">Claim (km)</span>
                    <input
                      inputMode="decimal"
                      placeholder={fromOffice !== null ? fromOffice.toFixed(1) : (() => { const d = t ? tripKm(t) : fromOdo; return d !== null && d !== undefined ? String(d) : 'km'; })()}
                      value={claimText}
                      onChange={(ev) => setClaimText(ev.target.value)}
                    />
                  </label>
                </div>
                {picking ? (
                  <PlacePicker
                    near={office}
                    placeholder="Search the client's building or area"
                    shortcuts={[
                      ...clients.map((c) => ({
                        label: c.name,
                        sub: c.office_km !== null ? `Saved client · ${c.office_km.toFixed(1)} km there${c.back_km !== null ? `, ${c.back_km.toFixed(1)} km back` : ''}` : 'Saved client',
                        place: { lat: c.lat, lng: c.lng },
                        named: true,
                      })),
                      ...(t && t.end_lat !== null && t.end_lng !== null ? [{ label: 'Where this trip ended', place: { lat: t.end_lat, lng: t.end_lng } }] : []),
                      ...(t && t.start_lat !== null && t.start_lng !== null ? [{ label: 'Where this trip started', place: { lat: t.start_lat, lng: t.start_lng } }] : []),
                    ]}
                    onPick={(p) => pickDest(p)}
                  />
                ) : null}
                {claimError ? (
                  <div className="notice notice-error" role="alert">
                    {claimError}
                  </div>
                ) : null}
                <div className="group-footer">
                  {office ? (
                    <>
                      {roundTrip
                        ? `Measured by road ${office.label} → destination${outKm !== null ? ` (${outKm.toFixed(1)} km)` : ''} plus destination → ${office.label}${backKm !== null ? ` (${backKm.toFixed(1)} km)` : ''}.`
                        : leg === 'out'
                          ? `Measured by road from ${office.label} to the destination, wherever you actually set off.`
                          : `Measured by road from the destination back to ${office.label}, wherever you actually end up.`}
                      {claimTyped !== null ? ' Your typed km is used instead.' : ''}
                      {!dest ? ' Without a destination, the km you drove is claimed.' : ''}
                    </>
                  ) : (
                    <>
                      The km you drove is claimed. <Link to="/settings/office">Set your office</Link> to claim office ↔ destination instead.
                    </>
                  )}
                </div>
              </div>
            ) : null}

            {purpose === 'work' ? (
              <div className="group">
                <div className="group-header">Tolls &amp; parking</div>
                {isNew ? (
                  <div className="group-footer">Save the trip first, then add its tolls and parking.</div>
                ) : (
                  <>
                    <div className="group-body">
                      {(extras.data ?? []).map((x) => (
                        <div className="row" key={x.id}>
                          <span className="row-icon extra-icon">{x.kind === 'toll' ? 'T' : 'P'}</span>
                          <span className="row-label">
                            {x.description}
                            <span className="row-sub">{x.kind === 'toll' ? 'Toll' : 'Parking'}</span>
                          </span>
                          <span className="row-value row-value-strong num">{rm(x.amount)}</span>
                          <button
                            className="icon-button"
                            aria-label={`Remove ${x.description} from this trip`}
                            disabled={extraBusy}
                            onClick={() => void extraAction(() => unlinkTripExtra(x.id), 'Removed from this trip')}
                          >
                            <Icon name="x" size={16} />
                          </button>
                        </div>
                      ))}
                      {(unclaimed.data ?? []).map((u) => (
                        <div className="row row-suggest" key={u.transaction_id}>
                          <span className="row-icon extra-icon">+</span>
                          <span className="row-label">
                            {u.description}
                            <span className="row-sub">From your expenses that day</span>
                          </span>
                          <span className="row-value num">{rm(u.amount)}</span>
                          <button
                            className="button button-secondary button-small"
                            disabled={extraBusy}
                            onClick={() => void extraAction(() => linkTripExtra(id!, u.transaction_id, guessExtraKind(u.description)), 'Added to this trip')}
                          >
                            Add
                          </button>
                        </div>
                      ))}
                      <div className="extra-add">
                        <div className="segmented segmented-2 segmented-small" role="group" aria-label="Toll or parking">
                          <button aria-pressed={extraKind === 'toll'} onClick={() => setExtraKind('toll')}>
                            Toll
                          </button>
                          <button aria-pressed={extraKind === 'parking'} onClick={() => setExtraKind('parking')}>
                            Parking
                          </button>
                        </div>
                        <input
                          className="extra-input"
                          placeholder={extraKind === 'toll' ? 'e.g. PLUS Sg Buloh' : 'e.g. Mall parking'}
                          value={extraLabel}
                          onChange={(ev) => setExtraLabel(ev.target.value)}
                        />
                        <input className="extra-input extra-amount" inputMode="decimal" placeholder="RM" value={extraAmount} onChange={(ev) => setExtraAmount(ev.target.value)} />
                        <button className="button button-primary button-small" disabled={extraBusy || !(parseAmount(extraAmount) ?? 0)} onClick={addExtra}>
                          Add
                        </button>
                      </div>
                    </div>
                    <div className="group-footer">Each one is an expense under "Parking &amp; Tolls" in your Expense Tracker. Removing it here keeps the expense.</div>
                  </>
                )}
              </div>
            ) : null}

            {purpose === 'work' && claim && rate !== null ? (
              <div className="claim-card">
                <span className="claim-card-label">This trip claims</span>
                <span className="claim-card-total num">{rm(claim.total)}</span>
                <span className="claim-card-line">
                  <span>
                    Mileage {claim.km.toFixed(1)} km × {rm(rate)}
                  </span>
                  <span className="num">{rm(claim.mileage)}</span>
                </span>
                {claim.tolls + claim.parking > 0 ? (
                  <span className="claim-card-line">
                    <span>Tolls &amp; parking</span>
                    <span className="num">{rm(claim.tolls + claim.parking)}</span>
                  </span>
                ) : null}
              </div>
            ) : null}

            <div className="group">
              <div className="group-header">Distance</div>
              <div className="group-body">
                <label className="row-input">
                  <span className="row-label">Distance driven (km)</span>
                  <input inputMode="decimal" placeholder={fromOdo !== null ? String(fromOdo) : '0.0'} value={distance} onChange={(ev) => setDistance(ev.target.value)} />
                </label>
                <label className="row-input">
                  <span className="row-label">Start odometer</span>
                  <input inputMode="numeric" placeholder="km" value={startOdo} onChange={(ev) => setStartOdo(ev.target.value)} />
                </label>
                <label className={`row-input ${askOdo && !endOdo ? 'row-ask' : ''}`}>
                  <span className="row-label">End odometer</span>
                  <input ref={endOdoRef} inputMode="numeric" placeholder="km" value={endOdo} onChange={(ev) => setEndOdo(ev.target.value)} />
                </label>
              </div>
              <div className="group-footer">
                {t?.distance_source === 'gps' ? 'Measured by GPS while Garage was open. ' : ''}
                {t?.source === 'shortcut' && t.distance_km === null ? 'CarPlay trips record the time and place; add the km or both odometer readings. ' : ''}
                Fill in either the distance or both odometer readings. The end odometer also updates the odometer on your Garage card.
                {s !== null && e !== null && e < s ? <strong className="is-bad-text"> The end odometer is lower than the start.</strong> : null}
              </div>
            </div>

            <div className="group">
              <div className="group-header">Fuel estimate</div>
              <div className="fuel-est">
                {fuel ? (
                  <>
                    <span className="fuel-est-main num">
                      ≈ {fuel.litres.toFixed(1)} L{fuel.cost !== null ? ` · ≈ ${rm(fuel.cost)}` : ''}
                    </span>
                    <span className="fuel-est-sub">for {drivenKm!.toFixed(1)} km driven</span>
                    {purpose === 'work' && claim && rate !== null && fuel.cost !== null ? (
                      <span className={`fuel-est-vs ${claim.mileage >= fuel.cost ? 'is-good-text' : 'is-bad-text'}`}>
                        Mileage claim {rm(claim.mileage)} vs fuel ≈ {rm(fuel.cost)}:{' '}
                        {claim.mileage >= fuel.cost ? `${rm(claim.mileage - fuel.cost)} ahead` : `${rm(fuel.cost - claim.mileage)} short`}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <span className="fuel-est-sub">
                    {drivenKm === null
                      ? 'Add the distance to see the fuel it used.'
                      : basis.l100 === null
                        ? `Needs a consumption figure: log full-tank fill-ups with the odometer, or set a typical ${unitLabel(unit)} on the car.`
                        : 'Add a distance to estimate.'}
                  </span>
                )}
              </div>
              <div className="group-footer">
                {basisLine(basis, shortDate, unit)}.
                {vehicle ? (
                  <>
                    {' '}
                    <Link to={`/settings/car/${vehicle.id}`}>Change</Link>
                  </>
                ) : null}
              </div>
            </div>

            {t && (t.start_lat !== null || t.end_lat !== null) ? (
              <div className="group">
                <div className="group-header">Places</div>
                <div className="workshop-actions">
                  {t.start_lat !== null && t.start_lng !== null ? (
                    <a className="action-chip" href={mapLinks(t.start_lat, t.start_lng, 'Trip start').google} target="_blank" rel="noreferrer">
                      Start on map
                    </a>
                  ) : null}
                  {t.end_lat !== null && t.end_lng !== null ? (
                    <a className="action-chip" href={mapLinks(t.end_lat, t.end_lng, 'Trip end').google} target="_blank" rel="noreferrer">
                      End on map
                    </a>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="group">
              <div className="group-body">
                <label className="row-input row-input-multiline">
                  <span className="row-label">Notes</span>
                  <textarea rows={2} value={notes} onChange={(ev) => setNotes(ev.target.value)} />
                </label>
              </div>
            </div>

            {error ? (
              <div className="notice notice-error" role="alert">
                {error}
              </div>
            ) : null}
            <div className="sticky-save">
              <button className="button button-primary button-block" disabled={!valid || busy} onClick={save}>
                {busy ? 'Saving…' : 'Save trip'}
              </button>
            </div>
            {!isNew ? (
              <button className="button button-danger button-block" disabled={busy} onClick={() => setConfirm(true)}>
                Delete trip
              </button>
            ) : null}
          </>
        ) : null}
      </main>
      {confirm ? <ConfirmSheet title="Delete this trip?" confirmLabel="Delete trip" danger onConfirm={remove} onCancel={() => setConfirm(false)} /> : null}
    </Screen>
  );
}
