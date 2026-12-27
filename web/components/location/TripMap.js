'use client';

import { useEffect, useRef, useState } from 'react';
import maplibregl, { createMap } from '@/lib/maplibre';
import { MAP_STYLE } from './PinMap';

export default function TripMap({ pickup, dropoff, route, full, via = [] }) {
  const container = useRef(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const map = useRef(null);
  const line = useRef(null);
  line.current = route?.coordinates;
  const fit = useRef(null);

  useEffect(() => {
    let m;
    let timer;
    try {
      const stops = [pickup, ...via, dropoff].map(p => p && [p.lng, p.lat]);
      m = createMap({
        container: container.current, style: MAP_STYLE, center: stops.find(Boolean) || [9.7043, 4.0511], // Douala until an address is chosen
        zoom: stops.some(Boolean) ? 15 : 11.5, attributionControl: { compact: true }, dragRotate: false,
        pitchWithRotate: false, scrollZoom: false,
      });
      map.current = m;
      m.touchZoomRotate.disableRotation();
      m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
      stops.forEach((point, index) => {
        if (!point) return;
        const el = document.createElement('div');
        el.textContent = index === stops.length-1 ? 'B' : index ? String(index) : 'A';
        el.title = index ? 'Delivery' : 'Pickup';
        el.style.cssText = 'display:grid;place-items:center;width:30px;height:30px;border:3px solid white;border-radius:50%;font:bold 15px sans-serif;color:white;box-shadow:0 2px 8px #0005;background:' + (index ? '#19231f' : '#15803d');
        new maplibregl.Marker({ element: el }).setLngLat(point).addTo(m);
      });
      fit.current = () => {
        if (!stops.some(Boolean)) return;
        const bounds = new maplibregl.LngLatBounds();
        for (const point of stops) if (point) bounds.extend(point);
        for (const point of line.current || []) bounds.extend(point);
        // Tall maps (desktop) sit under the floating nav and distance pill: leave room at the bottom.
        const tall = m.getContainer().clientHeight > 500;
        m.fitBounds(bounds, { padding: tall ? { top: 70, bottom: 130, left: 70, right: 70 } : 49, maxZoom: 16, duration: 0 });
      };
      fit.current();
      timer = setTimeout(() => setFailed(true), 12000);
      m.once('style.load', () => {
        clearTimeout(timer);
        setFailed(false);
        setReady(true);
      });
    } catch { setFailed(true); }
    return () => { clearTimeout(timer); m?.remove(); map.current = null; };
    // The parent remounts the map when either stop changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!ready || !m || !pickup || !dropoff) return;
    const coords = route?.coordinates || [[pickup.lng, pickup.lat], ...via.map(p=>[p.lng,p.lat]), [dropoff.lng, dropoff.lat]];
    const data = { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } };
    if (!m.getSource('trip')) {
      m.addSource('trip', { type: 'geojson', data });
      m.addLayer({ id: 'trip', type: 'line', source: 'trip', paint: { 'line-color': '#116b46', 'line-width': 5 } });
    } else m.getSource('trip').setData(data);
    m.setPaintProperty('trip', 'line-dasharray', route ? [1, 0] : [1, 2]);
    fit.current?.();
  }, [ready, pickup, dropoff, route]);

  return (
    <div className={"relative overflow-hidden bg-[var(--bg-secondary)] " + (full ? "h-full" : "h-52 sm:h-72")}>
      <div ref={container} className="h-full w-full" role="region" aria-label="Delivery map" />
      {!ready && <div role="status" className="absolute inset-0 grid place-items-center bg-[var(--bg-secondary)] px-5 text-center text-fs-13 text-[var(--text-secondary)]">{failed ? 'Map unavailable. You can still book using the addresses below.' : 'Loading map…'}</div>}
      {ready && <button type="button" onClick={() => fit.current?.()} className="absolute left-3 top-3 rounded-full bg-white px-3 py-2 text-fs-12 font-semibold text-black shadow-md">Recenter</button>}
    </div>
  );
}
