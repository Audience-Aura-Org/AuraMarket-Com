'use client';
/**
 * Place search and spot lookup shared by the address screen (AddressSheet).
 *
 *   usePlaceSearch(query, { near, session })  → { results, searching, notice }
 *   pickResult(result, session)               → { spot } | { point, placeName }
 *   lookupSpot(point, { source, placeName })  → { spot, nearby }
 *
 * A spot is the app-wide address shape:
 *   { zone_id, quartier, district, city, location: { lat, lng, source } | null,
 *     place_name, landmark, address_id }
 * District pricing stays authoritative: a spot is only usable with its quartier
 * zone_id; the location records the exact doorstep.
 */
import { useEffect, useState } from 'react';
import api from '@/services/api';
import { mapAddress } from '@/lib/mapAddress';

// One id per typing session: Google bills a session's suggestions and the pick once.
export const newSession = () => (typeof crypto !== 'undefined' && crypto.randomUUID
  ? crypto.randomUUID()
  : `s${Date.now()}${Math.random().toString(36).slice(2, 10)}`);

export const KIND_LABEL = { quartier: 'Quartier', district: 'District', city: 'City', region: 'Region', place: 'Landmark' };
export const placeLine = (r) => [r.quartier, r.district, r.city].filter((v, i, a) => v && a.indexOf(v) === i && v !== r.name).join(' · ');

const COORDS = (point) => ({ kind: 'place', id: 'coordinates', name: 'Use these coordinates', address: `${point.lat}, ${point.lng}`, point });

/** Debounced search-as-you-type; also takes pasted coordinates and Google Maps short links. */
export function usePlaceSearch(query, { near = null, session } = {}) {
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const q = String(query || '').trim();
    setNotice(''); setSearching(false); setResults([]);
    if (q.length < 2) return undefined;

    const short = q.match(/^https:\/\/maps\.app\.goo\.gl\/([a-zA-Z0-9_-]{5,80})\/?(?:[?#].*)?$/i);
    if (short) {
      const controller = new AbortController();
      const timer = setTimeout(async () => {
        setSearching(true);
        try {
          const { data } = await api.post('/locations/shared-pin', { code: short[1] }, { signal: controller.signal });
          const pin = mapAddress(data?.data?.url || '');
          if (!pin) throw Error('missing pin');
          if (!controller.signal.aborted) setResults([COORDS(pin)]);
        } catch {
          if (!controller.signal.aborted) setNotice('Open this link in Maps and copy the pin coordinates.');
        } finally { if (!controller.signal.aborted) setSearching(false); }
      }, 500);
      return () => { clearTimeout(timer); controller.abort(); };
    }
    const point = mapAddress(q);
    if (point) { setResults([COORDS(point)]); return undefined; }
    if (/^https?:\/\//i.test(q) || /^-?\d+(\.\d+)?,/.test(q)) {
      setNotice('Paste latitude, longitude inside Cameroon, or search a place name.');
      return undefined;
    }

    let active = true;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await api.get('/locations/search', { params: { q, session, ...(near ? { lat: near.lat, lng: near.lng } : {}) } });
        if (!active) return;
        const matches = res?.data?.data?.results || [];
        setResults(matches);
        if (!matches.length) setNotice('No matches. Try a nearby landmark, or move the map to the spot.');
      } catch { if (active) setNotice('Search unavailable. Move the map to the spot instead.'); }
      finally { if (active) setSearching(false); }
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  return { results, searching, notice };
}

/**
 * What a chosen search result points at. A quartier/district result with a zone is a
 * spot already (its centre); anything else is a point to look up.
 */
export async function pickResult(r, session) {
  if (r.google_place_id && !r.point) {
    // A Google place: its position is fetched only now that it is picked.
    let place;
    try {
      const res = await api.get(`/locations/place/${encodeURIComponent(r.google_place_id)}`, { params: { session } });
      place = res?.data?.data?.place;
    } catch (err) {
      throw new Error(err?.response?.data?.message || 'Could not open this place. Try another one.');
    }
    if (!place?.point) throw new Error('No position found for this place. Choose another one.');
    return { point: place.point, placeName: place.name || r.name };
  }
  if (r.id === 'coordinates') return { point: r.point, placeName: '' };
  if (r.zone_id && r.point) {
    const area = r.kind !== 'place';
    return { spot: {
      address_id: '', zone_id: r.zone_id,
      quartier: area ? r.name : r.quartier || r.name,
      district: r.district || '', city: r.city || '',
      location: { lat: r.point.lat, lng: r.point.lng, source: 'search' },
      place_name: area ? `${r.name} (centre)` : r.name,
    } };
  }
  if (r.point) return { point: r.point, placeName: r.kind === 'place' ? r.name : `${r.name} (centre)` };
  throw new Error('Search a street, building or business in this area.');
}

/** Looks up the quartier (pricing zone) and street for a point on the map. */
export async function lookupSpot(point, { source = 'pin', placeName = '' } = {}) {
  let data;
  try {
    const res = await api.get('/locations/resolve', { params: { lat: point.lat, lng: point.lng, ...(placeName ? {} : { street: '1' }) } });
    data = res?.data?.data;
  } catch (err) {
    throw new Error(err?.response?.data?.message || 'Could not check this spot. Move the map a little or search instead.');
  }
  if (!data?.zone || data.reason === 'far_from_known_quartiers') {
    throw new Error('We don’t deliver here yet. Move the pin to a nearby street.');
  }
  const street = data.street ? String(data.street).split(',')[0] : '';
  return {
    spot: {
      address_id: '',
      location: { lat: point.lat, lng: point.lng, source },
      place_name: placeName || street || (source === 'gps' ? 'Current location' : `Pin in ${data.zone.name}`),
      zone_id: data.zone.zone_id, quartier: data.zone.name, district: data.zone.district || '', city: data.zone.city || '',
    },
    nearby: data.nearby || [],
  };
}

/** Rough distance in metres, enough to skip lookups for a nudge of the map. */
export const metresBetween = (a, b) => {
  if (!a || !b) return Infinity;
  const dLat = (a.lat - b.lat) * 111320;
  const dLng = (a.lng - b.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
};
