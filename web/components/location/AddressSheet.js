'use client';
/**
 * The app's one address screen, ride-hailing style (Yango / Uber):
 *
 *  - A full-screen map with the pin fixed in the centre: move the map under it.
 *    When the map stops, the address card at the bottom updates by itself.
 *  - A search bar on top: places, streets, quartiers, pasted coordinates or a
 *    Google Maps link. Picking a result flies the map there.
 *  - "Use my location", saved and recent places.
 *  - Optional entrance directions, then one Confirm button.
 *
 * Saved and recent places are final in one tap; anything else waits for Confirm.
 *
 * Props: open, title, value / onChange (spot shape, see placeSearch.js), onClose(),
 * owner (account id, for recent places), showSaved, confirmLabel.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Clock, Crosshair, Home, Landmark, Building2, Loader2, MapPin, Search, X } from 'lucide-react';
import withMapFallback from './withMapFallback';
import { loadSavedAddresses, spotFromSaved, savedLine } from './AddressField';
import { readRecentPlaces, rememberPlace, forgetPlace } from '@/lib/recentPlaces';
import { KIND_LABEL, lookupSpot, metresBetween, newSession, pickResult, placeLine, usePlaceSearch } from './placeSearch';

// Google Maps when a key is configured, else the free MapLibre map.
const CenterMap = withMapFallback(() => import('./google/GoogleCenterMap'), () => import('./CenterMap'),
  () => <div className="flex h-full items-center justify-center bg-[var(--bg-secondary)] text-fs-12 text-[var(--text-secondary)]">Loading map…</div>);

const DOUALA = { lat: 4.0511, lng: 9.7043 };
const line = (p) => [p.quartier, p.city].filter((v, i, a) => v && a.indexOf(v) === i && v !== p.place_name).join(' · ');
const usable = (s) => Boolean(s?.zone_id && s?.location);

function Pin({ lifted }) {
  return (
    <div className="pointer-events-none absolute left-1/2 top-1/2 z-[5] -translate-x-1/2 -translate-y-full" aria-hidden="true">
      <div className={`transition-transform duration-150 ${lifted ? '-translate-y-3' : ''}`}>
        <svg width="40" height="52" viewBox="0 0 34 44" className="drop-shadow-[0_3px_4px_rgba(0,0,0,.35)]">
          <path d="M17 0C7.6 0 0 7.5 0 16.8 0 29.3 17 44 17 44s17-14.7 17-27.2C34 7.5 26.4 0 17 0z" fill="var(--accent, #15803d)" />
          <circle cx="17" cy="16.5" r="6.5" fill="#fff" />
        </svg>
      </div>
      {/* The exact spot: a dot on the ground under the pin. */}
      <span className={`absolute -bottom-1 left-1/2 block -translate-x-1/2 rounded-full bg-black/40 transition-all ${lifted ? 'h-1.5 w-3' : 'h-1 w-2'}`} />
    </div>
  );
}

export default function AddressSheet({ open, title, value = {}, onChange, onClose, owner, showSaved = true, confirmLabel = 'Confirm this spot' }) {
  const dialog = useRef(null);
  const [saved, setSaved] = useState([]);
  const [recent, setRecent] = useState([]);
  const [draft, setDraft] = useState(value);
  const [view, setView] = useState({ ...DOUALA, zoom: 13, seq: 0 });
  const [phase, setPhase] = useState('idle'); // idle | moving | finding
  const [error, setError] = useState('');
  const [nearby, setNearby] = useState([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [accuracy, setAccuracy] = useState(null);
  const [locating, setLocating] = useState(false);
  const [shown, setShown] = useState(false); // the map mounts once its first view is set
  const session = useRef(newSession());
  const seq = useRef(0); // the latest lookup; older answers are dropped
  const settleTimer = useRef(null);
  const lastPoint = useRef(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const { results, searching, notice } = usePlaceSearch(searchOpen ? query : '', { near: draft.location, session: session.current });

  const flyTo = useCallback((point, zoom = 17) => {
    lastPoint.current = { lat: point.lat, lng: point.lng };
    setView((v) => ({ lat: point.lat, lng: point.lng, zoom, seq: v.seq + 1 }));
  }, []);

  // Opening: start from the current spot (map) or from the search (no spot yet).
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
      const has = value.location?.lat != null;
      setDraft(value);
      setPhase('idle'); setError(''); setNearby([]); setQuery(''); setAccuracy(null); setLocating(false);
      seq.current++;
      lastPoint.current = has ? { lat: value.location.lat, lng: value.location.lng } : null;
      setView((v) => ({ ...(has ? { lat: value.location.lat, lng: value.location.lng } : DOUALA), zoom: has ? 17 : 13, seq: v.seq + 1 }));
      setSearchOpen(!has);
      setShown(true);
      setRecent(readRecentPlaces(owner));
      if (showSaved && owner) loadSavedAddresses().then((list) => setSaved(list.filter((a) => a._id !== 'vendor_pickup' && a.location?.lat != null)));
    }
    if (!open) setShown(false);
    if (!open && d.open) { if (typeof d.close === 'function') d.close(); else d.removeAttribute('open'); }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { seq.current++; clearTimeout(settleTimer.current); }, []);

  const finish = (spot) => {
    rememberPlace(owner, spot);
    onChange(spot);
    onClose();
  };

  // Look up the quartier and street at a point; keeps the entrance directions.
  const lookup = async (point, source, placeName = '') => {
    const mine = ++seq.current;
    lastPoint.current = { lat: point.lat, lng: point.lng };
    setPhase('finding'); setError(''); setNearby([]);
    setDraft((d) => ({ ...d, address_id: '', zone_id: '', location: { lat: point.lat, lng: point.lng, source }, place_name: placeName }));
    try {
      const { spot, nearby: around } = await lookupSpot(point, { source, placeName });
      if (mine !== seq.current) return;
      setDraft((d) => ({ ...d, ...spot, landmark: d.landmark || '' }));
      setNearby(around);
    } catch (err) {
      if (mine === seq.current) setError(err.message);
    } finally {
      if (mine === seq.current) setPhase('idle');
    }
  };

  const onMoveStart = useCallback(() => {
    clearTimeout(settleTimer.current);
    seq.current++; // a lookup still running is for a spot the person left
    setPhase('moving'); setError(''); setAccuracy(null); setLocating(false);
  }, []);

  const onMoveEnd = useCallback((center) => {
    clearTimeout(settleTimer.current);
    // A short pause before looking up: the person often nudges the map again.
    settleTimer.current = setTimeout(() => {
      if (usable(draftRef.current) && metresBetween(center, lastPoint.current) < 8) { setPhase('idle'); return; }
      lookup(center, 'pin');
    }, 350);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = async (r) => {
    setSearchOpen(false); setQuery(''); setError(''); setAccuracy(null);
    const mine = ++seq.current;
    setPhase('finding');
    try {
      const picked = await pickResult(r, session.current);
      session.current = newSession();
      if (mine !== seq.current) return;
      if (picked.spot) {
        setDraft((d) => ({ ...picked.spot, landmark: d.landmark || '' }));
        setNearby([]);
        flyTo(picked.spot.location, picked.spot.place_name.endsWith(' (centre)') ? 15 : 17);
        setPhase('idle');
        return;
      }
      flyTo(picked.point);
      lookup(picked.point, r.id === 'coordinates' ? 'pin' : 'search', picked.placeName);
    } catch (err) {
      if (mine === seq.current) { setError(err.message); setPhase('idle'); }
    }
  };

  const useMyLocation = () => {
    setSearchOpen(false); setQuery('');
    if (!navigator.geolocation) { setError('Location is unavailable on this device. Search for the address instead.'); return; }
    const mine = ++seq.current;
    setLocating(true); setError('');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (mine !== seq.current) return;
        setLocating(false);
        const point = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setAccuracy(Math.ceil(pos.coords.accuracy));
        flyTo(point, 18);
        lookup(point, 'gps');
      },
      (err) => {
        if (mine !== seq.current) return;
        setLocating(false);
        setError(err.code === 1 ? 'Allow location access, or search for the address.' : 'Could not get your location. Try again or search for the address.');
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    );
  };

  // Esc closes the search first, then the screen.
  const onCancel = (e) => {
    if (searchOpen && usable(draftRef.current)) { e.preventDefault(); setSearchOpen(false); setQuery(''); }
  };

  const quick = [
    ...saved.map((a) => ({ key: 'a' + a._id, icon: Home, title: a.label || a.place_name || a.quartier, sub: savedLine(a), spot: spotFromSaved(a) })),
    ...recent.map((p, i) => ({ key: 'r' + i, icon: Clock, title: p.place_name || p.quartier, sub: line(p), spot: p, recent: true })),
  ];
  const ready = usable(draft) && phase === 'idle' && !error;
  const centre = draft.place_name?.endsWith(' (centre)');
  const heading = phase === 'moving' ? 'Release to set the spot'
    : phase === 'finding' ? 'Finding the address…'
    : draft.place_name || draft.quartier || 'Move the map to the spot';

  return (
    <dialog ref={dialog} onClose={onClose} onCancel={onCancel} aria-label={title}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-hidden bg-[var(--bg-primary)] p-0 text-[var(--text-primary)] backdrop:bg-black/40 sm:inset-auto sm:m-auto sm:h-[min(760px,92dvh)] sm:max-w-lg sm:rounded-3xl">
      {open && shown && (
        <div className="relative flex h-full flex-col">
          {/* Map with the fixed centre pin */}
          <div className="relative min-h-0 flex-1">
            <CenterMap view={view} onMoveStart={onMoveStart} onMoveEnd={onMoveEnd} />
            <Pin lifted={phase === 'moving'} />

            <div className="absolute inset-x-0 top-0 z-10 flex items-center gap-2 p-3 pt-[max(env(safe-area-inset-top),12px)]">
              <button type="button" onClick={onClose} aria-label="Back" className="grid size-11 shrink-0 place-items-center rounded-full bg-[var(--bg-primary)] shadow-lg">
                <ArrowLeft className="size-5" />
              </button>
              <button type="button" onClick={() => setSearchOpen(true)} aria-label={`${title}: search a place`}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-full bg-[var(--bg-primary)] px-4 text-left shadow-lg">
                <Search className="size-4 shrink-0 text-[var(--text-secondary)]" />
                <span className="truncate text-fs-14 text-[var(--text-secondary)]">Search a place or street</span>
              </button>
            </div>

            <button type="button" onClick={useMyLocation} disabled={locating} aria-label="Use my current location"
              className="absolute bottom-8 right-4 z-10 grid size-12 place-items-center rounded-full bg-[var(--bg-primary)] text-[var(--accent)] shadow-lg disabled:opacity-60">
              {locating ? <Loader2 className="size-5 animate-spin" /> : <Crosshair className="size-5" />}
            </button>
          </div>

          {/* Address card */}
          <div className="relative z-10 -mt-4 space-y-3 rounded-t-3xl bg-[var(--bg-primary)] p-4 pb-[max(env(safe-area-inset-bottom),16px)] shadow-[0_-6px_20px_rgba(0,0,0,.08)]">
            <p className="text-fs-11 font-semibold text-[var(--text-secondary)]">{title}</p>
            <div className="flex items-start gap-3" role="status" aria-live="polite">
              <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-full bg-[var(--accent)]/10 text-[var(--accent)]">
                {phase === 'finding' ? <Loader2 className="size-4 animate-spin" /> : <MapPin className="size-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-fs-15 font-semibold">{heading}</p>
                {phase === 'idle' && usable(draft) && line(draft) && <p className="truncate text-fs-12 text-[var(--text-secondary)]">{line(draft)}</p>}
                {phase === 'idle' && centre && <p className="text-fs-12 text-amber-600">This is the centre of the area. Move the map to the exact entrance.</p>}
                {phase === 'idle' && accuracy > 50 && <p className="text-fs-12 text-amber-600">Your phone&apos;s location is accurate to about {accuracy} m. Move the map if the pin is off.</p>}
                {error && <p role="alert" className="text-fs-12 text-rose-600">{error}</p>}
              </div>
            </div>

            {usable(draft) && phase === 'idle' && (
              <>
                {nearby.length > 0 && (
                  <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1" aria-label="Nearby landmarks">
                    {nearby.map(({ name, distance_m: m }) => (
                      <button key={name} type="button" disabled={draft.landmark?.includes(name)}
                        onClick={() => setDraft((d) => ({ ...d, landmark: [d.landmark, 'Near ' + name].filter(Boolean).join(', ').slice(0, 200) }))}
                        className="shrink-0 rounded-full border border-[var(--glass-border)] px-3 py-1.5 text-fs-11 font-semibold disabled:opacity-40">
                        + Near {name} · {m} m
                      </button>
                    ))}
                  </div>
                )}
                <input value={draft.landmark || ''} onChange={(e) => setDraft((d) => ({ ...d, landmark: e.target.value.slice(0, 200) }))}
                  placeholder="Entrance directions: gate colour, floor… (optional)" aria-label="Entrance directions (optional)"
                  className="min-h-11 w-full rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)] px-3.5 text-fs-13 outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent)]" />
              </>
            )}

            <button type="button" disabled={!ready} onClick={() => finish(draft)}
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] text-fs-15 font-semibold text-white disabled:opacity-40">
              <Check className="size-5" /> {confirmLabel}
            </button>
          </div>

          {/* Search */}
          {searchOpen && (
            <div className="absolute inset-0 z-20 flex flex-col bg-[var(--bg-primary)]">
              <div className="flex items-center gap-2 p-3 pt-[max(env(safe-area-inset-top),12px)]">
                <button type="button" aria-label={usable(draft) ? 'Back to the map' : 'Back'}
                  onClick={() => { if (usable(draft)) { setSearchOpen(false); setQuery(''); } else onClose(); }}
                  className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-[var(--bg-secondary)]">
                  <ArrowLeft className="size-5" />
                </button>
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} autoFocus autoComplete="off"
                    onKeyDown={(e) => { if (e.key === 'Enter' && results.length) { e.preventDefault(); choose(results[0]); } }}
                    placeholder="Search a place, street or quartier" aria-label={`${title}: search`}
                    className="min-h-12 w-full rounded-full border border-[var(--glass-border)] bg-[var(--bg-secondary)] pl-10 pr-10 text-fs-14 outline-none focus:border-[var(--accent)]" />
                  {searching
                    ? <Loader2 className="absolute right-3.5 top-1/2 size-4 -translate-y-1/2 animate-spin text-[var(--text-secondary)]" />
                    : query && <button type="button" aria-label="Clear the search" onClick={() => setQuery('')} className="absolute right-1.5 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full"><X className="size-4" /></button>}
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
                {!query.trim() && (
                  <div className="divide-y divide-[var(--glass-border)]">
                    <button type="button" onClick={useMyLocation} className="flex w-full items-center gap-3 py-3.5 text-left">
                      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[var(--accent)]/10 text-[var(--accent)]"><Crosshair className="size-[18px]" /></span>
                      <span className="text-fs-14 font-semibold">Use my current location</span>
                    </button>
                    <button type="button" onClick={() => setSearchOpen(false)} className="flex w-full items-center gap-3 py-3.5 text-left">
                      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[var(--bg-secondary)] text-[var(--text-secondary)]"><MapPin className="size-[18px]" /></span>
                      <span className="text-fs-14 font-semibold">Choose on the map</span>
                    </button>
                    {quick.map(({ key, icon: Icon, title: name, sub, spot, recent: isRecent }) => (
                      <div key={key} className="flex items-center gap-1">
                        <button type="button" onClick={() => finish(spot)} className="flex min-w-0 flex-1 items-center gap-3 py-3.5 text-left">
                          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[var(--bg-secondary)] text-[var(--text-secondary)]"><Icon className="size-[18px]" /></span>
                          <span className="min-w-0">
                            <span className="block truncate text-fs-14 font-semibold">{name}</span>
                            {sub && <span className="block truncate text-fs-12 text-[var(--text-secondary)]">{sub}</span>}
                          </span>
                        </button>
                        {isRecent && (
                          <button type="button" aria-label={`Remove ${name} from recent places`} className="grid size-10 shrink-0 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
                            onClick={() => { forgetPlace(owner, spot); setRecent(readRecentPlaces(owner)); }}>
                            <X className="size-4" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {results.length > 0 && (
                  <ul role="listbox" aria-label="Places found" className="divide-y divide-[var(--glass-border)]">
                    {results.map((r) => (
                      <li key={`${r.kind}-${r.id}`}>
                        <button type="button" role="option" aria-selected="false" onClick={() => choose(r)} className="flex w-full items-start gap-3 py-3.5 text-left">
                          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[var(--bg-secondary)] text-[var(--accent)]">
                            {r.kind === 'place' ? <Landmark className="size-[18px]" /> : r.kind === 'quartier' ? <MapPin className="size-[18px]" /> : <Building2 className="size-[18px]" />}
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate text-fs-14 font-semibold">{r.name}</span>
                            <span className="block truncate text-fs-12 text-[var(--text-secondary)]">{r.address || <>{r.place_kind === 'street' ? 'Street' : KIND_LABEL[r.kind]}{placeLine(r) ? ` · ${placeLine(r)}` : ''}</>}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {notice && <p role="status" className="py-4 text-fs-13 text-[var(--text-secondary)]">{notice}</p>}
              </div>
            </div>
          )}
        </div>
      )}
    </dialog>
  );
}
