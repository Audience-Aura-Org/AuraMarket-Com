'use client';
/**
 * Customer tracking page: the rider's live position while the delivery is under
 * way (feature flag `live_tracking`). Polls only while the tab is visible.
 * Pass `token` for secure tracking links, or `code` for a signed-in sender/recipient.
 */
import { useEffect, useRef, useState } from 'react';
import withMapFallback from '@/components/location/withMapFallback';
import { Bike, Loader2, Phone } from 'lucide-react';
import api from '@/services/api';

// Google Maps when a key is configured, else the free MapLibre map.
// Google Maps when its key works, else the free map.
const LiveMap = withMapFallback(() => import('@/components/location/google/GoogleLiveMap'), () => import('@/components/location/LiveMap'),
  () => <div className="flex h-56 items-center justify-center rounded-2xl bg-[var(--bg-secondary)] sm:h-64"><Loader2 className="size-5 animate-spin text-[var(--text-secondary)]" /></div>);

const POLL_MS = 5000;
const VEHICLE = { motorcycle: 'Motorcycle', bicycle: 'Bicycle', car: 'Car', van: 'Van', on_foot: 'On foot' };
const ago = (iso) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
};

export default function LiveRiderCard({ token, code, destination, onArrival }) {
  const [snapshot, setSnapshot] = useState(null);
  const url = token ? `/track/${encodeURIComponent(token)}/live` : `/p2p/track/${encodeURIComponent(code)}/live`;
  const live = snapshot?.url === url ? snapshot.data : null;
  const [, tick] = useState(0);
  const onArrivalRef = useRef(onArrival);
  onArrivalRef.current = onArrival;

  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    let next = 0;
    const load = async () => {
      if (busy || document.visibilityState === 'hidden' || Date.now() < next) return;
      busy = true;
      try {
        const res = await api.get(url, { skipClientCache: true, signal: controller.signal });
        if (controller.signal.aborted) return;
        const data = res.data?.data;
        setSnapshot({ url, data });
        if (data?.arrival) onArrivalRef.current?.(data.arrival);
        if (!data?.live) next = Date.now() + 10000;
      } catch (error) {
        if ([401,403,404].includes(error.response?.status)) setSnapshot(null);
        next = Date.now() + 10000;
      } finally { busy = false; }
    };
    load();
    const poll = setInterval(() => { if (document.visibilityState === 'visible') load(); }, POLL_MS);
    const clock = setInterval(() => tick((n) => n + 1), 5000);
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { controller.abort(); clearInterval(poll); clearInterval(clock); document.removeEventListener('visibilitychange', onVisible); };
  }, [url]);

  if (!live || live.reason === 'disabled' || live.reason === 'not_under_way' || live.reason === 'no_rider') return null;

  const who = live.rider_info;
  const stale = live.live && Date.now() - Date.parse(live.rider.at) > 45000;
  const route = live.live && !stale ? live.route : null;
  // Arrival at the drop-off is on the page's arrival card; here only the way to the pickup.
  const eta = route?.heading_to === 'pickup' ? route.pickup_eta_min : null;
  return (
    <div className="space-y-3">
      {/* Who is coming, like ride-hailing apps: name, vehicle, plate, call. */}
      {who && (
        <div className="flex items-center gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[var(--bg-secondary)] text-fs-14 font-semibold text-[var(--text-primary)]">{(who.name || 'R')[0].toUpperCase()}</div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-fs-14 font-medium text-[var(--text-primary)]">{who.name} is delivering</p>
            <p className="truncate text-fs-12 text-[var(--text-secondary)]">{VEHICLE[who.vehicle_type] || 'Rider'}{who.vehicle_plate ? ` · ${who.vehicle_plate}` : ''}</p>
          </div>
          {who.phone && (
            <a href={`tel:${who.phone}`} aria-label={`Call ${who.name}`} className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--text-primary)] text-[var(--bg-primary)]"><Phone className="size-4" /></a>
          )}
        </div>
      )}

      {eta != null && (
        <div className="flex items-baseline justify-between gap-2 border-t border-[var(--glass-border)] pt-3">
          <p className="text-fs-13 text-[var(--text-primary)]">{route.heading_to === 'pickup' ? 'Going to pick up your package' : 'On the way to you'}</p>
          <p className="shrink-0 text-fs-12 tabular-nums text-[var(--text-secondary)]">
            <span className="text-fs-17 font-semibold text-[var(--text-primary)]">{eta}</span> min{route.heading_to === 'dropoff' ? ` · ${route.distance_km} km` : ''}
          </p>
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-fs-13 font-medium text-[var(--text-primary)]">
          <span className="relative flex size-2">
            {live.live && !stale && <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60" />}
            <span className={`relative inline-flex size-2 rounded-full ${live.live && !stale ? 'bg-emerald-600' : 'bg-[var(--text-secondary)]/40'}`} />
          </span>
          <Bike className="size-4" /> {stale ? 'Last known position' : live.live ? 'Rider location' : 'Waiting for the rider’s location'}
        </p>
        {live.live && <span className="text-fs-11 tabular-nums text-[var(--text-secondary)]">Updated {ago(live.rider.at)}</span>}
      </div>
      {live.live && <LiveMap key={url} rider={live.rider} destination={destination || route?.dropoff} route={route} />}
      {eta != null && <p className="text-fs-11 text-[var(--text-secondary)]">Times are estimates from the road network and do not include traffic.</p>}
    </div>
  );
}
