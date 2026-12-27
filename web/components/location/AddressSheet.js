'use client';
/**
 * Full-screen address search, ride-hailing style: one big search box, "use my
 * location", saved and recent places, results in place. Closes by itself once a
 * searched, saved or GPS spot is priced; a spot set on the map waits for Confirm.
 *
 * Props: open, title ("Where to?"), value / onChange (LocationPicker's shape),
 * onClose(), owner (account id, for recent places).
 */
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Clock, Home, MapPin, X } from 'lucide-react';
import LocationPicker from './LocationPicker';
import { loadSavedAddresses, spotFromSaved, savedLine } from './AddressField';
import { readRecentPlaces, rememberPlace, forgetPlace } from '@/lib/recentPlaces';

const line = (p) => [p.quartier, p.city].filter((v, i, a) => v && a.indexOf(v) === i && v !== p.place_name).join(' · ');

export default function AddressSheet({ open, title, value = {}, onChange, onClose, owner, showSaved = true }) {
  const dialog = useRef(null);
  const [saved, setSaved] = useState([]);
  const [recent, setRecent] = useState([]);
  const [draft, setDraft] = useState(value);
  const opened = useRef(null);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      opened.current = JSON.stringify(value.location || null) + (value.zone_id || '');
      setDraft(value);
      setRecent(readRecentPlaces(owner));
      if (showSaved && owner) loadSavedAddresses().then((list) => setSaved(list.filter((a) => a._id !== 'vendor_pickup' && a.location?.lat != null)));
    }
    if (!open && d.open) d.close();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const finish = (spot) => {
    rememberPlace(owner, spot);
    onChange(spot);
    onClose();
  };

  const changed = JSON.stringify(draft.location || null) + (draft.zone_id || '') !== opened.current;
  const priced = Boolean(draft.zone_id && draft.location);
  // Searched and GPS spots are final; a hand-placed pin waits for Confirm.
  useEffect(() => {
    if (open && changed && priced && draft.location?.source !== 'pin') finish(draft);
  }, [draft]); // eslint-disable-line react-hooks/exhaustive-deps

  const typing = !draft.location && !draft.zone_id;
  const quick = [
    ...saved.map((a) => ({ key: 'a' + a._id, icon: Home, title: a.label || a.place_name || a.quartier, sub: savedLine(a), spot: spotFromSaved(a) })),
    ...recent.map((p, i) => ({ key: 'r' + i, icon: Clock, title: p.place_name || p.quartier, sub: line(p), spot: p, recent: true })),
  ];

  return (
    <dialog ref={dialog} onClose={onClose} aria-label={title}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none bg-[var(--bg-primary)] p-0 text-[var(--text-primary)] backdrop:bg-black/40 sm:inset-auto sm:m-auto sm:h-[min(720px,90dvh)] sm:max-w-lg sm:rounded-3xl">
      {open && (
        <div className="flex h-full flex-col">
          <header className="flex items-center gap-2 px-3 pb-2 pt-[max(env(safe-area-inset-top),12px)]">
            <button type="button" onClick={onClose} aria-label="Back" className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-[var(--bg-secondary)]">
              <ArrowLeft className="size-5" />
            </button>
            <h2 className="text-fs-17 font-bold">{title}</h2>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
            <LocationPicker inline autoFocus label={title} value={draft} onChange={setDraft} />
            {typing && quick.length > 0 && (
              <ul className="mt-3 divide-y divide-[var(--glass-border)]" aria-label="Saved and recent places">
                {quick.map(({ key, icon: Icon, title: name, sub, spot, recent: isRecent }) => (
                  <li key={key} className="flex items-center gap-1">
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
                  </li>
                ))}
              </ul>
            )}
          </div>
          {priced && draft.location?.source === 'pin' && (
            <div className="border-t border-[var(--glass-border)] p-4 pb-[max(env(safe-area-inset-bottom),16px)]">
              <p className="mb-3 flex items-center gap-2 truncate text-fs-13"><MapPin className="size-4 shrink-0 text-[var(--accent)]" />{[draft.place_name, draft.quartier].filter(Boolean).join(', ')}</p>
              <button type="button" onClick={() => finish(draft)} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] text-fs-15 font-semibold text-white">
                <Check className="size-5" /> Confirm this spot
              </button>
            </div>
          )}
        </div>
      )}
    </dialog>
  );
}
