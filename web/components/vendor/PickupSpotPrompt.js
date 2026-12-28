'use client';
/**
 * Vendor dashboard: asks stores without an exact pickup spot to set one. Riders,
 * routes and arrival times use it; until it is set they fall back to the centre
 * of the store's quartier.
 *
 * The spot is set right here on the map screen (AddressSheet) and saved on
 * Confirm, not on the profile page: a manager working as the vendor would leave
 * the workspace there and land on their own profile.
 */
import { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, MapPin } from 'lucide-react';
import api from '@/services/api';
import AddressSheet from '@/components/location/AddressSheet';

// Vendor pickup_address → spot (see placeSearch.js).
const toSpot = (p = {}) => ({
  location: p.location?.lat != null ? p.location : null,
  place_name: p.place_name || '',
  landmark: p.address_description || p.street || '',
  zone_id: p.zone_id || '',
  quartier: p.quartier || '',
  district: p.district || '',
  city: p.city || '',
});

// Spot → the pickup_address patch (the server keeps the other fields).
export const toPickupPatch = (v) => ({
  location: v.location,
  place_name: v.place_name || '',
  address_description: v.landmark || '',
  zone_id: v.zone_id,
  quartier: v.quartier || '',
  district: v.district || '',
  city: v.city || '',
});

export default function PickupSpotPrompt() {
  const [pickup, setPickup] = useState(null);
  const [missing, setMissing] = useState(false);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(null); // null | 'saving' | 'saved' | error message

  useEffect(() => {
    api.get('/vendors/me', { skipClientCache: true })
      .then((res) => {
        const p = res.data?.data?.vendor?.pickup_address || {};
        setPickup(p);
        setMissing(p.location?.lat == null);
      })
      .catch(() => {});
  }, []);

  const close = useCallback(() => setOpen(false), []);
  const save = useCallback(async (spot) => {
    setState('saving');
    try {
      const res = await api.patch('/vendors/profile', { pickup_address: toPickupPatch(spot) });
      setPickup(res.data?.data?.vendor?.pickup_address || toPickupPatch(spot));
      setMissing(false);
      setState('saved');
      setTimeout(() => setState((s) => (s === 'saved' ? null : s)), 4000);
    } catch (err) {
      setState(err?.response?.data?.message || 'Could not save the pickup location. Try again.');
    }
  }, []);

  if (state === 'saved') {
    return (
      <div role="status" className="flex items-center gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-fs-13 font-semibold text-[var(--text-primary)]">
        <Check className="size-5 text-emerald-600" /> Pickup location saved. Riders will come straight to it.
      </div>
    );
  }
  if (!missing) return null;
  const failed = state && state !== 'saving' ? state : '';
  return (
    <>
      <div role="status" className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600"><MapPin className="size-5" /></div>
        <div className="min-w-0 flex-1">
          <p className="text-fs-13 font-semibold text-[var(--text-primary)]">Set your exact pickup location</p>
          <p className="text-fs-11 text-[var(--text-secondary)]">Search your store or move the map to it once, so riders come straight to you and customers see accurate arrival times.</p>
          {failed && <p role="alert" className="mt-1 text-fs-11 font-semibold text-rose-600">{failed}</p>}
        </div>
        <button type="button" onClick={() => setOpen(true)} disabled={state === 'saving'}
          className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-fs-12 font-semibold text-white disabled:opacity-60">
          {state === 'saving' && <Loader2 className="size-4 animate-spin" />}
          {state === 'saving' ? 'Saving…' : 'Set location'}
        </button>
      </div>
      <AddressSheet open={open} title="Pickup location" value={toSpot(pickup || {})} showSaved={false}
        confirmLabel="Save pickup location" onChange={save} onClose={close} />
    </>
  );
}
