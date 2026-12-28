'use client';
/**
 * MapLibre map for the address screen, ride-hailing style: the pin is drawn by the
 * screen at the centre, and the map moves under it. Same props as
 * google/GoogleCenterMap.js:
 *
 *   view         { lat, lng, zoom, seq }: fly there whenever seq changes
 *   onMoveStart  the person started moving the map
 *   onMoveEnd    ({ lat, lng }) the map stopped after the person moved it
 *
 * Moves the screen makes itself (view changes) never call onMoveStart/onMoveEnd.
 */
import { useEffect, useRef } from 'react';
import maplibregl, { createMap } from '@/lib/maplibre';
import { MAP_STYLE } from './PinMap';

export default function CenterMap({ view, onMoveStart, onMoveEnd, className = '' }) {
  const container = useRef(null);
  const map = useRef(null);
  const handlers = useRef({});
  handlers.current = { onMoveStart, onMoveEnd };
  const first = useRef(view);

  useEffect(() => {
    const start = first.current;
    const m = createMap({
      container: container.current,
      style: MAP_STYLE,
      center: [start.lng, start.lat],
      zoom: start.zoom ?? 15,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
    });
    m.touchZoomRotate.disableRotation();
    // Only gestures carry originalEvent; easeTo/flyTo from the screen do not.
    let byHand = false;
    m.on('movestart', (e) => { if (e.originalEvent) { byHand = true; handlers.current.onMoveStart?.(); } });
    m.on('moveend', () => {
      if (!byHand) return;
      byHand = false;
      const { lat, lng } = m.getCenter();
      handlers.current.onMoveEnd?.({ lat, lng });
    });
    map.current = m;
    return () => { m.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    if (!map.current || !view || view === first.current) return;
    map.current.easeTo({ center: [view.lng, view.lat], zoom: view.zoom ?? map.current.getZoom(), duration: 500 });
  }, [view?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={container} className={`h-full w-full ${className}`} role="application" aria-label="Map: move the map to put the pin on the exact spot" />;
}
