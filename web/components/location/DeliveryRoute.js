'use client';

import dynamic from 'next/dynamic';
import { useState, useEffect, useRef } from 'react';
import { ArrowUpDown, ChevronRight, Route } from 'lucide-react';
import api from '@/services/api';

const TripMap = dynamic(() => import('./TripMap'), { ssr: false, loading: () => <div className="h-52 bg-[var(--bg-secondary)] sm:h-72" /> });

export default function DeliveryRoute({ form, edit, reverse, disabled, account, restore, estimate }) {
  const dialog = useRef(null);
  const [expanded, expand] = useState(false);
  const [height, resize] = useState(32);
  const [fare, setFare] = useState(null);
  const [saved, save] = useState([]);
  const storage = account && 'delivery.routes.' + account;
  useEffect(() => {
    try { save(storage ? JSON.parse(localStorage.getItem(storage) || '[]') : []); }
    catch { save([]); }
  }, [storage]);
  function remember(routes) {
    try { localStorage.setItem(storage, JSON.stringify(routes)); save(routes); }
    catch { window.alert('Device storage is unavailable.'); }
  }
  const a = form.pickup_location;
  const b = form.dropoff_location;
  const stops = form.extra_stops || [];
  const via = stops.map(s=>s.location).filter(Boolean);
  const key = JSON.stringify([a?.lat, a?.lng, b?.lat, b?.lng, via]);
  const [preview, setPreview] = useState(null);
  const route = preview?.key === key ? preview.route : null;
  useEffect(() => {
    if (!a || !b) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      let result;
      try {
        const response = await api.post('/locations/route', { via, pickup: {lat:a.lat, lng:a.lng}, dropoff: {lat:b.lat, lng:b.lng} }, { signal: controller.signal });
        result = response.data?.data?.route;
      } catch { /* Optional preview must never block a quote. */ }
      if (!controller.signal.aborted) setPreview({ key, route: result?.coordinates?.length > 1 ? result : null });
    }, 450);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, a, b]);

  const payload = JSON.stringify({ extra_stops:stops.map(({location,zone_id})=>({location,zone_id})), pickup_zone_id: form.pickup_zone_id, dropoff_zone_id: form.dropoff_zone_id,
    pickup_location: a || undefined, dropoff_location: b || undefined, weight_tier: form.weight_tier });
  const complete = !!a && !!b && stops.every(s=>s.zone_id && s.location) && !!(form.pickup_zone_id && form.dropoff_zone_id);
  useEffect(() => {
    if (!estimate || !complete) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await api.post('/p2p/quote', JSON.parse(payload), {signal:controller.signal});
        const prices = res.data?.data?.quotes?.map(q => q.price).filter(Number.isFinite);
        if (prices?.length && !controller.signal.aborted) setFare({payload, price:Math.min(...prices)});
      } catch { /* Final comparison provides errors and retries. */ }
    }, 550);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [payload, estimate, complete]);
  const price = estimate && fare?.payload === payload && <p className="px-5 py-2 text-fs-13 font-semibold text-[var(--accent)]">From {fare.price.toLocaleString()} XAF before payment fees</p>;
  return (
    <section aria-label="Your route" className="overflow-hidden rounded-3xl border border-[var(--glass-border)] bg-[var(--bg-primary)] shadow-sm">
      {(a || b) && <div className="relative">
        {!expanded && <TripMap via={via} key={key} pickup={a} dropoff={b} route={route} />}
        <button type="button" className="absolute bottom-6 right-3 rounded-full bg-black px-4 py-2 text-fs-13 text-white" onClick={() => { expand(true); dialog.current.showModal(); }}>Full map</button>
        <dialog ref={dialog} aria-label="Route overview" onClose={() => expand(false)} className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-[var(--bg-primary)] text-[var(--text-primary)]">
          {expanded && <div className="flex h-full flex-col">
            <div className="min-h-0 flex-1"><TripMap via={via} key={key} full pickup={a} dropoff={b} route={route} /></div>
            <div style={{height: height+'%'}} className="overflow-auto rounded-t-3xl pb-6">
              <button type="button" aria-label="Resize route panel" className="grid h-9 w-full touch-none place-items-center"
                onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
                onPointerMove={e => { if(e.currentTarget.hasPointerCapture(e.pointerId)) resize(Math.max(18,Math.min(65,100-100*e.clientY/window.innerHeight))); }}
                onClick={e => { if(!e.detail) resize(height > 35 ? 28 : 55); }}>
                <span className="h-1 w-12 rounded-full bg-gray-400" />
              </button>
              {price}
              {['pickup','dropoff'].map((p,i) => <button key={p} type="button" disabled={disabled} className="block w-full truncate px-5 py-3 text-left font-semibold"
                onClick={() => {dialog.current.close(); edit(i+1);}}>{i ? 'B' : 'A'} &middot; {form[p+'_street'] || form[p+'_quartier'] || 'Choose address'}</button>)}
              <button type="button" className="mx-5 rounded-full bg-emerald-700 px-5 py-3 text-white" onClick={() => dialog.current.close()}>Back to booking</button>
            </div>
          </div>}
        </dialog>
      </div>}
      {price}
      {stops.map((s,i)=><p key={i} className="px-5 py-1 text-fs-12">Stop {i+1} &middot; {s.place_name || s.quartier || "Choose a pin"}</p>)}
      {storage && !stops.length && estimate && <div className="flex flex-wrap gap-3 px-4 pt-2 text-fs-12">
        {complete && <button type="button" onClick={() => {
          const stops = Object.fromEntries(Object.entries(form).filter(([k]) => /^(pickup|dropoff)_(street|landmark|location|city|district|quartier|zone_id)$/.test(k)));
          remember([{stops,payload}, ...saved.filter(r => r.payload !== payload)].slice(0,5));
        }}>Save route on device</button>}
        {saved.map((r,i) => <span key={i} className="rounded-xl bg-[var(--bg-secondary)] px-3 py-2">
          <button type="button" disabled={disabled} onClick={() => restore(r.stops)}>{r.stops.pickup_street || r.stops.pickup_quartier} &rarr; {r.stops.dropoff_street || r.stops.dropoff_quartier}</button>
          <button type="button" aria-label="Forget route" className="ml-3" onClick={() => remember(saved.filter(x => x !== r))}>&times;</button>
        </span>)}
      </div>}
      <div className="relative flex items-center gap-2 p-3 sm:p-4">
        <div className="min-w-0 flex-1">
          {['pickup', 'dropoff'].map((prefix, i) => {
            const address = [...new Set(['street', 'quartier', 'city'].map(field => form[prefix+'_'+field]).filter(Boolean))].join(', ');
            return (
              <button type="button" key={prefix} disabled={disabled} onClick={() => edit(i+1)}
                className="relative flex min-h-14 w-full items-center gap-3 rounded-xl px-2 text-left hover:bg-[var(--bg-secondary)]">
                {!i && <span className="absolute left-[22px] top-1/2 h-full border-l-2 border-dotted border-[var(--text-secondary)]/50" />}
                <span className={'relative grid size-7 shrink-0 place-items-center rounded-full text-fs-12 font-bold text-white ' + (i ? 'bg-slate-800' : 'bg-[var(--accent)]')}>{i ? 'B' : 'A'}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-fs-11 text-[var(--text-secondary)]">{i ? 'Deliver to' : 'Pick up from'}{form[prefix+'_name'] ? ' · '+form[prefix+'_name'] : ''}</span>
                  <span className="block truncate text-fs-14 font-semibold">{address || (i ? 'Choose destination' : 'Choose pickup')}</span>
                </span>
                {!disabled && <ChevronRight className="size-4 text-[var(--text-secondary)]" />}
              </button>
            );
          })}
        </div>
        {!disabled && <button type="button" aria-label="Swap pickup and delivery" onClick={reverse} className="grid size-11 shrink-0 place-items-center rounded-full bg-[var(--bg-secondary)] text-[var(--accent)]"><ArrowUpDown className="size-5" /></button>}
      </div>
      {a && b && <p role="status" className="flex items-center gap-2 border-t border-[var(--glass-border)] px-5 py-3 text-fs-12 font-medium text-[var(--text-secondary)]">
        <Route className="size-4 text-[var(--accent)]" />
        {route ? (route.distance_m / 1000).toFixed(1) + ' km by road · about ' + Math.max(1,Math.round(route.duration_s / 60)) + ' min driving' : preview?.key === key ? 'Direct line only · road estimate unavailable' : 'Checking the road route…'}
      </p>}
    </section>
  );
}
