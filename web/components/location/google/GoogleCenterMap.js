'use client';
/**
 * Google Maps version of CenterMap (same props): the screen draws the pin at the
 * centre and the map moves under it, like Yango or Uber.
 */
import { useEffect, useRef } from 'react';
import { loadGoogleMaps, baseMapOptions, guardGoogleMap } from '@/lib/googleMaps';

export default function GoogleCenterMap({ view, onMoveStart, onMoveEnd, className = '' }) {
  const container = useRef(null);
  const map = useRef(null);
  const handlers = useRef({});
  handlers.current = { onMoveStart, onMoveEnd };
  const first = useRef(view);
  const latest = useRef(view);
  latest.current = view;

  useEffect(() => {
    let cancelled = false;
    const listeners = [];
    const el = container.current;
    // Google has no "by hand" flag on idle: a drag, pinch or wheel since the last idle is.
    let byHand = false;
    const startByHand = () => { if (map.current && !byHand) { byHand = true; handlers.current.onMoveStart?.(); } };
    el.addEventListener('wheel', startByHand, { passive: true });
    el.addEventListener('touchmove', startByHand, { passive: true });
    loadGoogleMaps().then(({ Map }) => {
      if (cancelled || !container.current) return;
      const start = latest.current;
      const m = new Map(container.current, baseMapOptions({ center: { lat: start.lat, lng: start.lng }, zoom: start.zoom ?? 15 }));
      guardGoogleMap(container.current); // billing/key errors → free map
      listeners.push(m.addListener('dragstart', startByHand));
      listeners.push(m.addListener('idle', () => {
        if (!byHand) return;
        byHand = false;
        const c = m.getCenter();
        handlers.current.onMoveEnd?.({ lat: c.lat(), lng: c.lng() });
      }));
      map.current = m;
      // A view set while the script loaded.
      if (latest.current !== start) { m.panTo(latest.current); if (latest.current.zoom) m.setZoom(latest.current.zoom); }
    }).catch(() => {});
    return () => {
      cancelled = true;
      el.removeEventListener('wheel', startByHand);
      el.removeEventListener('touchmove', startByHand);
      listeners.forEach((l) => l.remove());
      map.current = null;
      if (el) el.replaceChildren();
    };
  }, []);

  useEffect(() => {
    if (!map.current || !view || view === first.current) return;
    map.current.panTo({ lat: view.lat, lng: view.lng });
    if (view.zoom) map.current.setZoom(view.zoom);
  }, [view?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={container} className={`h-full w-full ${className}`} role="application" aria-label="Map: move the map to put the pin on the exact spot" />;
}
