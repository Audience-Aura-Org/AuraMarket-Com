'use client';
/**
 * Location picker: search (places, quartiers, districts, cities), "use my location"
 * as a suggestion only, and a map pin the customer confirms. District pricing stays
 * authoritative: the result always carries the quartier `zone_id`; the pin only
 * records the exact spot. Ambiguous pins ask the customer to confirm the quartier.
 *
 * value / onChange shape:
 *   { zone_id, quartier, district, city, location: { lat, lng, source } | null,
 *     place_name (the place chosen in the search), landmark (optional description) }
 */
import { useEffect, useRef, useState } from 'react';
import withMapFallback from './withMapFallback';
import { Building2, Check, Crosshair, Landmark, Loader2, MapPin, Search, X } from 'lucide-react';
import api from '@/services/api';
import { mapAddress } from '@/lib/mapAddress';
import { FIELD, LABEL, SMALL_BUTTON } from '@/lib/formStyles';

// Google Maps when a key is configured, else the free MapLibre map.
const PinMap = withMapFallback(() => import('./google/GooglePinMap'), () => import('./PinMap'),
  () => <div className="flex h-56 items-center justify-center rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)] text-fs-11 text-[var(--text-secondary)] sm:h-64">Loading map…</div>);

const KIND_LABEL = { quartier: 'Quartier', district: 'District', city: 'City', region: 'Region', place: 'Landmark' };
const placeLine = (r) => [r.quartier, r.district, r.city].filter((v, i, a) => v && a.indexOf(v) === i && v !== r.name).join(' · ');

// What the search box shows for a chosen spot (like ride-hailing apps keep it there).
const spotLabel = (v) => [v.place_name, v.quartier, v.city].filter((x,i,a) => x && !a.slice(0,i).some(previous=>previous?.toLowerCase().includes(x.toLowerCase()))).join(', ');
// One id per typing session: Google bills a session's suggestions and the pick once.
const newSession = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `s${Date.now()}${Math.random().toString(36).slice(2, 10)}`);

export default function LocationPicker({ value = {}, onChange, label = 'Location', compact = false, savedPlaces = [], onSearchStart, inline = false, autoFocus = false }) {
  const [focused,setFocused] = useState(false);
  const [query, setQuery] = useState(() => spotLabel(value));
  const shown = useRef(spotLabel(value)); // text we put in the box ourselves: not a search
  const session = useRef(newSession());
  const [picking, setPicking] = useState(false);
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [center, setCenter] = useState(null);
  const [resolution, setResolution] = useState(null); // { zone, needs_confirmation, alternatives }
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');
  const resolveSeq = useRef(0);
  const latest = useRef(value);
  latest.current = value;
  const [notice, setNotice] = useState('');
  const [checking, setChecking] = useState(false);
  const [accuracy, setAccuracy] = useState(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => () => { resolveSeq.current++; }, []);
  useEffect(() => {
    if (!value.address_id) return;
    resolveSeq.current++;
    setLocating(false); setChecking(false); setPicking(false);
    setResolution(null); setError(''); setAccuracy(null); setCenter(null);
    shown.current = spotLabel(value);
    setQuery(shown.current);
    setShowMap(false);
  }, [value.address_id]);
  const update = (patch) => onChange({ ...value, ...patch });

  // A spot chosen elsewhere (a saved address): show it in the box unless they are typing.
  const label_ = spotLabel(value);
  useEffect(() => {
    const before = shown.current; // read now: the updater below runs later
    shown.current = label_;
    setQuery((q) => (q === before || !q.trim() ? label_ : q));
  }, [label_]);

  // Debounced search-as-you-type.
  useEffect(() => {
    const q = query.trim();
    setNotice(''); setSearching(false); setResults([]);
    if (q.length < 2 || query === shown.current) return undefined;
    const short = q.match(/^https:\/\/maps\.app\.goo\.gl\/([a-zA-Z0-9_-]{5,80})\/?(?:[?#].*)?$/i);
    if (short) {
      const controller = new AbortController();
      const timer = setTimeout(async () => {
        setSearching(true);
        try {
          const {data} = await api.post('/locations/shared-pin',{code:short[1]},{signal:controller.signal});
          const pin = mapAddress(data?.data?.url || '');
          if (!pin) throw Error('missing pin');
          if (!controller.signal.aborted) setResults([{kind:'place',id:'coordinates',name:'Use this address',address:pin.lat+', '+pin.lng,point:pin}]);
        } catch {
          if (!controller.signal.aborted) setNotice('Open this link in Maps and copy the pin coordinates.');
        } finally { if (!controller.signal.aborted) setSearching(false); }
      },500);
      return () => {clearTimeout(timer);controller.abort();};
    }
    const point = mapAddress(q);
    if (point) {
      setResults([{ kind: 'place', id: 'coordinates', name: 'Use this address', address: point.lat + ', ' + point.lng, point }]);
      return;
    }
    if (/^https?:\/\//i.test(q) || /^-?\d+(\.\d+)?,/.test(q)) {
      setNotice('Paste latitude, longitude inside Cameroon. For short links, open the map and copy the pin coordinates.');
      return;
    }
    let active = true;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const near = value.location || null;
        const res = await api.get('/locations/search', { params: { q, session: session.current, ...(near ? { lat: near.lat, lng: near.lng } : {}) } });
        if (active) {
          const matches = res?.data?.data?.results || [];
          setResults(matches);
          if (!matches.length) setNotice('No matches. Try a nearby landmark or choose on the map.');
        }
      } catch { if (active) setNotice('Search unavailable. Try again or choose on the map.'); }
      finally { if (active) setSearching(false); }
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [query]);

  const applyZone = (zone, location = value.location, base = value) => onChange({
    ...base, zone_id: zone.zone_id, quartier: zone.name, district: zone.district || '', city: zone.city || '', location,
  });

  // A spot from the search keeps the place's name; a dropped pin or GPS fix clears it.
  const resolvePin = async (point, source, placeName = '') => {
    const location = { lat: point.lat, lng: point.lng, source };
    const base = { ...latest.current, address_id: '', place_name: placeName, zone_id: '', quartier: '', city: '', district: '' };
    setResolution(null); setChecking(true); setPicking(false); setLocating(false);
    if (source !== 'gps') setAccuracy(null);
    showInBox(placeName);
    onChange({ ...base, location });
    const seq = ++resolveSeq.current;
    try {
      const res = await api.get('/locations/resolve', { params: { lat: point.lat, lng: point.lng, ...(placeName ? {} : {street: '1'}) } });
      if (seq !== resolveSeq.current) return;
      const data = res?.data?.data;
      setResolution(data);
      if (data?.zone && data.reason !== 'far_from_known_quartiers') {
        const name = placeName || data.street || (source === 'gps' ? 'Current location' : 'Selected location');
        const address = {...latest.current, address_id:'', place_name:name};
        showInBox(spotLabel({...address,quartier:data.zone.name,city:data.zone.city}));
        applyZone(data.zone, location, address);
        setError('');
      } else {
        setError('Delivery coverage is unavailable for this address. Try another nearby address.');
      }
    } catch (err) {
      if (seq === resolveSeq.current) setError(err?.response?.data?.message || 'Could not check this spot. Search for another address.');
    } finally { if (seq === resolveSeq.current) setChecking(false); }
  };

  const showInBox = (text) => { shown.current = text; setQuery(text); };

  const choose = async (r) => {
    const seq = ++resolveSeq.current;
    setError(''); setAccuracy(null); setChecking(false); setLocating(false); setPicking(false);
    setFocused(false); setResults([]); setResolution(null); setShowMap(false); setCenter(null);
    showInBox([r.name, r.kind === 'place' ? r.quartier : null].filter(Boolean).join(', '));
    if (r.google_place_id && !r.point) {
      // A Google place: its exact position is fetched only now that it is picked.
      setPicking(true);
      try {
        const res = await api.get(`/locations/place/${encodeURIComponent(r.google_place_id)}`, { params: { session: session.current } });
        if (seq !== resolveSeq.current) return;
        const place = res?.data?.data?.place;
        session.current = newSession();
        if (place?.point) { setCenter(place.point); resolvePin(place.point, 'search', [place.name || r.name,place.address].filter(Boolean).join(', ')); }
        else setError('No coordinates found. Choose another place.');
      } catch (err) {
        if (seq !== resolveSeq.current) return;
        setError(err?.response?.data?.message || 'Could not open this address. Try another place.');
      } finally { if (seq === resolveSeq.current) setPicking(false); }
      return;
    }
    session.current = newSession();
    if (r.id === 'coordinates') {
      setCenter(r.point);
      resolvePin(r.point, 'pin');
      return;
    }
    if (r.zone_id && r.point) {
      const area = r.kind !== 'place';
      const next = {...value, address_id:'', zone_id:r.zone_id, quartier:area ? r.name : r.quartier || r.name,
        district:r.district || '', city:r.city || '', location:{lat:r.point.lat,lng:r.point.lng,source:'search'},
        place_name:area ? r.name+' (centre)' : r.name};
      showInBox(spotLabel(next));
      onChange(next);
    } else if (r.point) {
      resolvePin(r.point,'search',r.kind === 'place' ? r.name : r.name+' (centre)');
    } else {
      setError('Search a street, building or business in this area.');
    }
  };

  const changeSearch = (text) => {
    onSearchStart?.();
    resolveSeq.current++;
    setChecking(false); setPicking(false); setLocating(false); setAccuracy(null);
    setError(''); setResolution(null); setResults([]);
    shown.current = '';
    setQuery(text);
    if (value.zone_id || value.location || value.place_name || value.quartier || value.address_id) {
      onChange({ ...value, zone_id: '', location: null, address_id: '', place_name: '', quartier: '', district: '', city: '', landmark: '' });
    }
  };

  const useMyLocation = () => {
    // Do not leave a previous address payable while the device requests permission.
    changeSearch('');
    setFocused(false);
    setShowMap(false);
    if (!navigator.geolocation) { setError('Location is unavailable on this device. Search for your address.'); return; }
    const seq = ++resolveSeq.current;
    setLocating(true); setError(''); setChecking(false); setPicking(false);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (seq !== resolveSeq.current) return;
        setAccuracy(Math.ceil(pos.coords.accuracy)); setShowMap(false);
        resolvePin({ lat: pos.coords.latitude, lng: pos.coords.longitude }, 'gps');
      },
      (err) => {
        if (seq !== resolveSeq.current) return;
        setLocating(false);
        setError(err.code === 1 ? 'Allow location access on your phone or search for your address.' : 'Could not get your current location. Try again or search for your address.');
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const pin = value.location ? { lat: value.location.lat, lng: value.location.lng } : null;
  return (
    <div className="space-y-2.5">
      <p className={inline ? 'sr-only' : LABEL.replace("mb-1.5 ", "")}>{label}</p>

      <div className="relative" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget)) setFocused(false);}}>
        <Search className="pointer-events-none absolute left-3.5 top-[22px] size-4 -translate-y-1/2 text-[var(--text-secondary)]" aria-hidden="true" />
        <input
          value={query}
          onFocus={e=>{setFocused(true);if(compact) e.currentTarget.select();}}
          onChange={(e) => changeSearch(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') { setFocused(false); setResults([]); }
            if (e.key === 'Enter' && results.length) { e.preventDefault(); choose(results[0]); }
          }}
          autoComplete="off"
          autoFocus={autoFocus}
          placeholder="Search an address, landmark or Maps link"
          aria-label={`${label}: search`}
          className={`${FIELD} pl-10 pr-10`}
        />
        {searching || picking
          ? <Loader2 className="absolute right-3.5 top-[22px] size-4 -translate-y-1/2 animate-spin text-[var(--text-secondary)]" aria-hidden="true" />
          : query && <button type="button" aria-label="Clear the search" onClick={() => changeSearch('')} className="absolute right-2 top-[22px] flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--accent)]/10"><X className="size-4" /></button>}
        {compact && focused && savedPlaces.length > 0 && (!query || query===shown.current) && (
          <ul role="listbox" aria-label="Saved addresses" className="absolute inset-x-0 top-full z-30 mt-1 max-h-60 overflow-y-auto rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-primary)] p-1 shadow-lg">
            {savedPlaces.map(place=><li key={place.address_id}>
              <button type="button" role="option" aria-selected={value.address_id===place.address_id}
                onMouseDown={e=>e.preventDefault()}
                onClick={()=>{setFocused(false);setResults([]);showInBox(spotLabel(place));onChange(place);}}
                className="block w-full rounded-xl px-3 py-2 text-left hover:bg-[var(--bg-secondary)]">
                <span className="block text-fs-13 font-semibold">{place.label || place.place_name || place.quartier}</span>
                <span className="block truncate text-fs-12 text-[var(--text-secondary)]">{spotLabel(place)}</span>
              </button>
            </li>)}
          </ul>
        )}
        {results.length > 0 && (
          <ul role="listbox" className={inline ? 'mt-2 divide-y divide-[var(--glass-border)]' : 'absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-primary)] py-1 shadow-lg'}>
            {results.map((r) => (
              <li key={`${r.kind}-${r.id}`}>
                <button type="button" role="option" aria-selected="false" onClick={() => choose(r)} className={'flex w-full items-start gap-3 text-left hover:bg-[var(--accent)]/5 ' + (inline ? 'px-1 py-3.5' : 'px-3.5 py-2.5')}>
                  {r.kind === 'place' ? <Landmark className="mt-0.5 size-4 shrink-0 text-[var(--accent)]" /> : r.kind === 'quartier' ? <MapPin className="mt-0.5 size-4 shrink-0 text-[var(--accent)]" /> : <Building2 className="mt-0.5 size-4 shrink-0 text-[var(--text-secondary)]" />}
                  <span className="min-w-0">
                    <span className={'block truncate font-semibold text-[var(--text-primary)] ' + (inline ? 'text-fs-14' : 'text-fs-12')}>{r.name}</span>
                    <span className={'block truncate text-[var(--text-secondary)] ' + (inline ? 'text-fs-12' : 'text-fs-10')}>{r.address || <>{r.place_kind === 'street' ? 'Street' : KIND_LABEL[r.kind]}{placeLine(r) ? ` · ${placeLine(r)}` : ''}</>}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={useMyLocation} disabled={locating} className={SMALL_BUTTON}>
          {locating ? <Loader2 className="size-3.5 animate-spin" /> : <Crosshair className="size-3.5 text-[var(--accent)]" />} Use my current location
        </button>
        {!compact && !showMap && (
          <button type="button" onClick={() => setShowMap(true)} className={SMALL_BUTTON}>
            <MapPin className="size-3.5 text-[var(--accent)]" /> {inline ? 'Choose on map' : 'Adjust on map'}
          </button>
        )}
      </div>

      {notice && <p role="status" className="text-fs-12 text-[var(--text-secondary)]">{notice}</p>}
      {showMap && (
        <div className="space-y-2 rounded-2xl bg-[var(--bg-secondary)] p-2">
          <div className="flex items-center justify-between gap-2 px-1 text-fs-12">
            <span role="status">{checking ? 'Checking area…' : 'Tap or drag to mark the entrance'}</span>
            <button type="button" className="shrink-0 rounded-full bg-[var(--bg-primary)] px-3 py-2 font-semibold text-[var(--accent)]" onClick={() => setExpanded(!expanded)}>{expanded ? 'Smaller map' : 'Expand map'}</button>
          </div>
          <PinMap key={expanded ? 'large' : 'small'} className={expanded ? '!h-[55dvh]' : ''} pin={pin} center={center} onPinChange={(p) => resolvePin(p, 'pin')} />
          {pin && <p className="px-1 text-fs-11 tabular-nums text-[var(--text-secondary)]">
            {Number(pin.lat).toFixed(5)}, {Number(pin.lng).toFixed(5)}
            {accuracy > 0 && <span> · GPS ±{accuracy} m{accuracy > 50 && ' · Adjust the pin for a closer match'}</span>}
          </p>}
        </div>
      )}

      {value.location?.source === 'gps' && accuracy > 0 && !showMap && (
        <p role="status" className="text-fs-12 text-[var(--text-secondary)]">
          Device location accurate to about {accuracy} m.{accuracy > 50 && ' Search for your address if this is too broad.'}
        </p>
      )}
      {checking && <p role="status" className="text-fs-12 text-[var(--text-secondary)]">Finding this address...</p>}
      {value.zone_id && value.location && !checking && (
        <p className="flex items-center gap-1.5 text-fs-11 text-[var(--text-secondary)]">
          <Check className="size-3.5 shrink-0 text-emerald-600" />
          {value.place_name?.endsWith(' (centre)') ? 'Area centre selected. Search a building or business for a more precise address.' : 'Address selected'}
        </p>
      )}

      {!compact && resolution?.nearby?.length > 0 && (
        <div className="space-y-2">
          <p className="text-fs-12 font-semibold">Nearby landmarks · tap to add directions</p>
          <div className="flex flex-wrap gap-2">
            {resolution.nearby.map(({name, distance_m}) => (
              <button key={name} type="button" className={SMALL_BUTTON} disabled={value.landmark?.includes(name)}
                onClick={() => update({ landmark: [value.landmark, 'Near ' + name].filter(Boolean).join(', ').slice(0, 200) })}>
                {name} · {distance_m} m
              </button>
            ))}
          </div>
        </div>
      )}
      {!compact && value.location && <details className="text-fs-12 text-[var(--text-secondary)]">
        <summary className="cursor-pointer py-2">{value.landmark || '+ Add entrance directions'}</summary>
        <input
        value={value.landmark || ''}
        onChange={(e) => update({ landmark: e.target.value.slice(0, 200) })}
        placeholder="Gate, floor… (optional)"
        aria-label={`${label}: address description (optional)`}
        className={FIELD}
      />
      </details>}
      {error && <p role="alert" className="text-fs-11 text-rose-600">{error}</p>}
    </div>
  );
}
