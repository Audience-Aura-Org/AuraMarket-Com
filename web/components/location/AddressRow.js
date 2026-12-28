'use client';
/**
 * One tappable address line that opens the full-screen address search.
 * Same value / onChange shape as AddressField (saved addresses carry address_id).
 */
import { useState } from 'react';
import { ChevronRight, MapPin } from 'lucide-react';
import { useAuthStore } from '@/hooks/useAuth';
import AddressSheet from './AddressSheet';

export const placeTitle = (v = {}) => v.place_name || v.quartier || '';
export const placeSub = (v = {}) => [v.quartier, v.city].filter((x, i, all) => x && all.indexOf(x) === i && x !== v.place_name).join(' · ');

export default function AddressRow({ label, placeholder = 'Search a place', value = {}, onChange, showSaved = true, dot = 'pin', onOpen, confirmLabel }) {
  const [open, setOpen] = useState(false);
  const owner = useAuthStore((s) => s.user?._id);
  const chosen = Boolean(value.zone_id && value.location);
  return (
    <>
      <button type="button" onClick={() => { onOpen?.(); setOpen(true); }} aria-label={`${label}: ${chosen ? placeTitle(value) : placeholder}`}
        className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)] px-3.5 py-2.5 text-left transition hover:border-[var(--accent)]/40 active:scale-[0.99]">
        {dot === 'pin'
          ? <MapPin className={`size-5 shrink-0 ${chosen ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)]'}`} />
          : <span className={`size-3 shrink-0 rounded-full ${dot === 'from' ? 'bg-[var(--accent)]' : 'border-[3px] border-[var(--text-primary)]'}`} />}
        <span className="min-w-0 flex-1">
          <span className="block text-fs-11 text-[var(--text-secondary)]">{label}</span>
          <span className={`block truncate text-fs-14 ${chosen ? 'font-semibold' : 'text-[var(--text-secondary)]'}`}>{chosen ? placeTitle(value) : placeholder}</span>
          {chosen && placeSub(value) && <span className="block truncate text-fs-11 text-[var(--text-secondary)]">{placeSub(value)}</span>}
        </span>
        <ChevronRight className="size-4 shrink-0 text-[var(--text-secondary)] opacity-60" />
      </button>
      <AddressSheet open={open} title={label} value={value} owner={owner} showSaved={showSaved && Boolean(owner)}
        confirmLabel={confirmLabel} onChange={onChange} onClose={() => setOpen(false)} />
    </>
  );
}
