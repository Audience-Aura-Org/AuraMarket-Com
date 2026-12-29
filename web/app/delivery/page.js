'use client';
/**
 * Package delivery, one screen (ride-hailing style): map on top, From / To rows
 * that open a full-screen address search, one-tap package size and timing, couriers
 * priced as soon as both addresses are set, and one Book button with the total.
 * Rare options (extra stops, vehicle, pickup PIN, note) fold into "More options".
 */
import { useState, useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuthStore } from '@/hooks/useAuth';
import api from '@/services/api';
import { resolveConfiguredCameroonMobileMoneyGateway } from '@/services/paymentProvider';
import { paymentMessage } from '@/lib/paymentLabels';
import WhatsAppSupport from '@/components/logistics/WhatsAppSupport';
import AddressSheet from '@/components/location/AddressSheet';
import { spotFromSaved, loadSavedAddresses } from '@/components/location/AddressField';
import { swapStops, sortQuotes } from '@/lib/deliveryTrip';
import { FIELD, HINT } from '@/lib/formStyles';
import NetworkLogo from '@/components/wallet/NetworkLogo';
import { Notice, PrimaryButton, QuietButton } from '@/components/plain';
import BookedStatus from '@/components/delivery/BookedStatus';
import { readPaymentCheck } from '@/lib/deliveryPayment';
import { detectPawaPayProvider, estimateMobileMoneyFee, useMobileMoneyFeeRates } from '@/lib/mobileMoneyFees';
import {
  ArrowUpDown, ChevronDown, Clock, Loader2, CheckCircle2, Pencil, X, Truck, Search,
  History, Plus, Trash2, UserRound, Bike, Car,
} from 'lucide-react';

const TripMap = dynamic(() => import('@/components/location/TripMap'), { ssr: false, loading: () => <div className="h-full w-full bg-[var(--bg-secondary)]" /> });

const SIZES = [
  { value: 'light', label: 'Small', sub: 'under 5 kg' },
  { value: 'medium', label: 'Medium', sub: '5–15 kg' },
  { value: 'heavy', label: 'Large', sub: '15–30 kg' },
  { value: 'extra_heavy', label: 'XL', sub: '30 kg +' },
];
const VEHICLES = [
  { value: '', label: 'Any' }, { value: 'motorcycle', label: 'Motorbike', icon: Bike }, { value: 'car', label: 'Car', icon: Car },
  { value: 'van', label: 'Van', icon: Truck }, { value: 'truck', label: 'Truck', icon: Truck },
];
const CM_PHONE = /^(?:(?:\+|00)?237)?6\d{8}$/;
const cleanPhone = (v = '') => v.replace(/[()\s-]/g, '');

// Earliest selectable pickup: now, in the local "YYYY-MM-DDTHH:mm" format datetime-local expects.
const minPickupDateTime = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const placeText = (form, prefix) => [...new Set(['street', 'quartier', 'city'].map((f) => form[prefix + '_' + f]).filter(Boolean))].join(', ');
const spotOf = (form, prefix) => ({
  address_id: form[prefix + '_address_id'] || '', zone_id: form[prefix + '_zone_id'], quartier: form[prefix + '_quartier'], district: form[prefix + '_district'],
  city: form[prefix + '_city'], location: form[prefix + '_location'] || null, place_name: form[prefix + '_street'] || '', landmark: form[prefix + '_landmark'] || '',
});
const located = (form, prefix) => Boolean(form[prefix + '_location'] && form[prefix + '_zone_id']);

/** One-tap choice chip. */
const chip = (on) => `inline-flex min-h-11 shrink-0 flex-col items-center justify-center rounded-full px-4 py-1.5 text-fs-13 font-medium transition-colors ${on ? 'bg-[var(--text-primary)] text-[var(--bg-primary)]' : 'bg-[var(--bg-secondary)] text-[var(--text-primary)]'}`;
const LABEL_TEXT = 'text-fs-12 font-medium text-[var(--text-secondary)]';
const DIVIDER = 'border-t border-[var(--glass-border)] pt-5';

export default function DeliveryPage() {
  const router = useRouter();
  const { user } = useAuthStore();

  const [direction, setDirection] = useState('send');
  const [step, setStep] = useState(1); // 1 = booking, 5 = booked / waiting for MoMo
  const [loading, setLoading] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const [error, setError] = useState('');
  const [sortMode, setSortMode] = useState('price');
  const [quotes, setQuotes] = useState([]);
  const [quoteError, setQuoteError] = useState('');
  const [selectedQuote, setSelectedQuote] = useState(null);
  const [zones, setZones] = useState([]);
  const [success, setSuccess] = useState(null);
  const [pendingPayment, setPendingPayment] = useState(null);
  const [codOffer, setCodOffer] = useState({ enabled: true, max_amount: 0 }); // from the quote: admin switch + limit
  const [sheet, setSheet] = useState(null); // 'pickup' | 'dropoff' | stop index
  const [editingMe, setEditingMe] = useState(false);
  const [route, setRoute] = useState(null);
  const paymentPollRef = useRef(null);
  const otherNameRef = useRef(null);

  const [form, setForm] = useState({
    pickup_name: '', pickup_phone: '', pickup_email: '',
    pickup_street: '', pickup_city: '', pickup_district: '', pickup_quartier: '', pickup_zone_id: '',
    dropoff_name: '', dropoff_phone: '', dropoff_email: '',
    dropoff_street: '', dropoff_city: '', dropoff_district: '', dropoff_quartier: '', dropoff_zone_id: '',
    extra_stops: [], require_pickup_pin: false, category: 'other', preferred_vehicle: '', weight_tier: 'light', declared_value: '',
    description: '', scheduled: false, scheduled_date: '', other_user_id: null, momo_phone: '', pay_with: 'momo',
  });

  // Find the other person on Auradime (fills their name, phone and address).
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupResult, setLookupResult] = useState(null);
  const [lookupResults, setLookupResults] = useState([]);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupMsg, setLookupMsg] = useState('');
  const [findOpen, setFindOpen] = useState(false);
  const [userAddresses, setUserAddresses] = useState([]);

  useEffect(() => {
    api.get('/logistics/zones').then((res) => { if (res.data?.success) setZones(res.data.data.zones || []); }).catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    setUserAddresses([]);
    if (user?._id) loadSavedAddresses(true).then((list) => { if (active) setUserAddresses(list.filter((a) => a._id !== 'vendor_pickup')); });
    return () => { active = false; };
  }, [user?._id]);

  const mine = direction === 'send' ? 'pickup' : 'dropoff';
  const other = direction === 'send' ? 'dropoff' : 'pickup';
  const editedStop = useRef({ pickup: false, dropoff: false });

  const reverseTrip = () => {
    const { pickup, dropoff } = editedStop.current;
    editedStop.current = { pickup: dropoff, dropoff: pickup };
    setForm((previous) => ({ ...swapStops(previous), extra_stops: [...previous.extra_stops].reverse() }));
    setDirection((value) => (value === 'send' ? 'request_pickup' : 'send'));
    setError('');
  };

  // My side starts at my default address and my contact. Late responses never overwrite a spot I chose.
  useEffect(() => {
    if (!user) return;
    const addresses = userAddresses.length ? userAddresses : (user.addresses || []);
    const saved = addresses.find((a) => a.isDefault) || addresses[0];
    const spot = saved ? spotFromSaved(saved) : user.onboarding_location || {};
    const prefix = mine + '_';
    const matches = zones.filter((z) => z.type === 'quartier' && z.name.toLowerCase() === spot.quartier?.toLowerCase());
    setForm((prev) => ({
      ...prev,
      [prefix + 'name']: prev[prefix + 'name'] || user.name || '',
      [prefix + 'phone']: prev[prefix + 'phone'] || saved?.contact_phone || user.phone || '',
      [prefix + 'email']: prev[prefix + 'email'] || user.email || '',
      momo_phone: prev.momo_phone || user.phone || '',
      ...(!editedStop.current[mine] && {
        [prefix + 'street']: spot.place_name || saved?.street || spot.address_description || '',
        [prefix + 'landmark']: spot.landmark || '',
        [prefix + 'location']: spot.location || null,
        [prefix + 'address_id']: spot.address_id || '',
        [prefix + 'city']: spot.city || '',
        [prefix + 'district']: spot.district || saved?.region || spot.zone || '',
        [prefix + 'quartier']: spot.quartier || '',
        [prefix + 'zone_id']: spot.zone_id || (matches.length === 1 ? matches[0]._id : ''),
      }),
    }));
  }, [user, direction, userAddresses, zones]); // eslint-disable-line react-hooks/exhaustive-deps

  const setStop = (prefix, v) => {
    editedStop.current[prefix] = true;
    setForm((p) => ({
      ...p,
      [`${prefix}_address_id`]: v.address_id || '', [`${prefix}_zone_id`]: v.zone_id || '', [`${prefix}_quartier`]: v.quartier || '',
      [`${prefix}_district`]: v.district || '', [`${prefix}_city`]: v.city || '', [`${prefix}_location`]: v.location || null,
      [`${prefix}_street`]: v.place_name || '', [`${prefix}_landmark`]: v.landmark || '',
      // A saved address brings its contact when the fields are still empty.
      ...(v.address_id ? { [`${prefix}_name`]: p[`${prefix}_name`] || v.recipient_name || '', [`${prefix}_phone`]: p[`${prefix}_phone`] || v.contact_phone || '' } : {}),
    }));
  };

  const selectLookupUser = (found) => {
    const addr = found.address || {};
    editedStop.current[other] = true;
    setLookupResult(found); setLookupResults([]); setFindOpen(false);
    const quartiers = zones.filter((z) => z.type === 'quartier');
    let zoneId = addr.zone_id || '';
    if (!zoneId && addr.quartier) zoneId = quartiers.find((z) => z.name.toLowerCase() === addr.quartier.toLowerCase())?._id || '';
    setForm((prev) => ({
      ...prev, other_user_id: found._id,
      [`${other}_location`]: addr.location || null, [`${other}_landmark`]: addr.landmark_description || '', [`${other}_address_id`]: '',
      [`${other}_name`]: found.name || '', [`${other}_phone`]: found.phone || '', [`${other}_email`]: found.email || '',
      [`${other}_street`]: addr.street || '', [`${other}_city`]: addr.city || '', [`${other}_district`]: addr.district || '',
      [`${other}_quartier`]: addr.quartier || '', [`${other}_zone_id`]: zoneId,
    }));
  };

  const handleLookup = async () => {
    if (lookupQuery.length < 3) return;
    setLookupLoading(true); setLookupMsg(''); setLookupResults([]);
    try {
      const res = await api.get(`/p2p/lookup?q=${encodeURIComponent(lookupQuery)}`);
      if (res.data?.success && res.data.data.found) {
        const { users, multiple } = res.data.data;
        if (multiple && users?.length > 1) setLookupResults(users);
        else selectLookupUser(users?.[0] || res.data.data.user);
      } else setLookupMsg('No one found with that username, phone or email.');
    } catch (err) { setLookupMsg(err.response?.data?.message || 'Search failed. Try again.'); }
    setLookupLoading(false);
  };

  const clearLookup = () => {
    setLookupResult(null); setLookupQuery(''); setLookupMsg('');
    setForm((p) => ({ ...p, other_user_id: null }));
  };

  // ── Route preview and quotes, as soon as the trip is complete ─────────────
  const tripReady = located(form, 'pickup') && located(form, 'dropoff') && form.extra_stops.every((s) => s.zone_id && s.location);
  const a = form.pickup_location;
  const b = form.dropoff_location;
  const via = form.extra_stops.map((s) => s.location).filter(Boolean);
  const routeKey = JSON.stringify([a?.lat, a?.lng, b?.lat, b?.lng, via]);
  useEffect(() => {
    setRoute(null);
    if (!a || !b) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await api.post('/locations/route', { via, pickup: { lat: a.lat, lng: a.lng }, dropoff: { lat: b.lat, lng: b.lng } }, { signal: controller.signal });
        const r = res.data?.data?.route;
        if (!controller.signal.aborted) setRoute(r?.coordinates?.length > 1 ? r : null);
      } catch { /* the preview is optional */ }
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [routeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const quoteKey = JSON.stringify([form.pickup_zone_id, form.dropoff_zone_id, a, b, form.weight_tier, form.extra_stops.map(({ location, zone_id }) => ({ location, zone_id }))]);
  const quoteSeq = useRef(0);
  const fetchQuotes = async () => {
    const seq = ++quoteSeq.current;
    setQuoting(true); setQuoteError('');
    try {
      const res = await api.post('/p2p/quote', {
        pickup_zone_id: form.pickup_zone_id, dropoff_zone_id: form.dropoff_zone_id, weight_tier: form.weight_tier,
        extra_stops: form.extra_stops.map(({ location, zone_id }) => ({ location, zone_id })),
        pickup_location: a || undefined, dropoff_location: b || undefined,
      });
      if (seq !== quoteSeq.current) return;
      if (res.data?.success && res.data.data.coverage && res.data.data.quotes?.length) {
        const ordered = sortQuotes(res.data.data.quotes, sortMode);
        setQuotes(ordered);
        setCodOffer(res.data.data.cash_on_delivery || { enabled: true, max_amount: 0 });
        setSelectedQuote((current) => ordered.find((q) => q.provider_id === current?.provider_id) || ordered[0]);
      } else { setQuotes([]); setSelectedQuote(null); setQuoteError(res.data?.data?.reason || 'No courier covers this trip yet.'); }
    } catch (err) {
      if (seq === quoteSeq.current) { setQuotes([]); setSelectedQuote(null); setQuoteError(err.response?.data?.message || 'Could not load prices. Try again.'); }
    } finally { if (seq === quoteSeq.current) setQuoting(false); }
  };
  useEffect(() => {
    quoteSeq.current++;
    setQuotes([]); setSelectedQuote(null); setQuoteError(''); setQuoting(false);
    if (!tripReady || step !== 1) return undefined;
    setQuoting(true);
    const timer = setTimeout(fetchQuotes, 450);
    return () => clearTimeout(timer);
  }, [quoteKey, tripReady, step]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Payment polling ───────────────────────────────────────────────────────
  const startPaymentPolling = (gateway, reference, code) => {
    if (paymentPollRef.current) clearInterval(paymentPollRef.current);
    let attempts = 0;
    let checking = false;
    const timer = setInterval(async () => {
      if (checking) return;
      attempts++;
      if (attempts > 60) { // ~5 minutes
        clearInterval(paymentPollRef.current); paymentPollRef.current = null;
        setPendingPayment((prev) => (prev ? { ...prev, timedOut: true } : null));
        return;
      }
      try {
        checking = true;
        // A declined payment answers with HTTP 400: read it as an answer, not a network error.
        const check = readPaymentCheck(await api.get(`/payments/${gateway}/verify/${reference}`, { skipClientCache: true })
          .then((res) => ({ res }), (err) => ({ err })));
        if (paymentPollRef.current !== timer) return;
        if (check.status === 'paid') {
          const tracking = await api.get('/p2p/track/' + encodeURIComponent(code), { skipClientCache: true });
          if (paymentPollRef.current !== timer) return;
          const shipment = tracking.data?.data?.shipment;
          if (shipment?.status === 'cancelled') {
            clearInterval(timer); paymentPollRef.current = null;
            setPendingPayment((prev) => ({ ...prev, timedOut: true, cancelled: true }));
            return;
          }
          if (shipment?.payment_status !== 'paid') return;
          clearInterval(paymentPollRef.current); paymentPollRef.current = null;
          setPendingPayment(null);
          setSuccess((prev) => (prev ? { ...prev, payment_status: 'paid' } : prev));
        } else if (check.status === 'failed') {
          attempt.current = null;
          clearInterval(paymentPollRef.current); paymentPollRef.current = null;
          setPendingPayment((prev) => (prev ? { ...prev, failed: true, reason: check.reason } : prev));
        }
      } catch { /* keep polling on network errors */ } finally { checking = false; }
    }, 5000);
    paymentPollRef.current = timer;
  };
  useEffect(() => () => { if (paymentPollRef.current) clearInterval(paymentPollRef.current); paymentPollRef.current = null; }, []);

  // ── Book ─────────────────────────────────────────────────────────────────
  const attempt = useRef(null);
  const handleBook = async ({ payWith = form.pay_with } = {}) => {
    const cash = payWith === 'cash';
    setError('');
    if (!located(form, 'pickup')) { setSheet('pickup'); return; }
    if (!located(form, 'dropoff')) { setSheet('dropoff'); return; }
    if (!form[`${other}_name`].trim() || !CM_PHONE.test(cleanPhone(form[`${other}_phone`]))) {
      setError(`Add the ${other === 'dropoff' ? 'recipient' : 'sender'}'s name and Cameroon phone number.`);
      otherNameRef.current?.focus();
      return;
    }
    if (!form[`${mine}_name`].trim() || !form[`${mine}_phone`].trim()) { setEditingMe(true); setError('Add your name and phone number.'); return; }
    if (form.extra_stops.some((s) => !s.zone_id || !s.location || !s.contact?.trim() || !CM_PHONE.test(cleanPhone(s.phone)))) {
      setError('Each extra stop needs an address, a name and a Cameroon phone number (More options).'); return;
    }
    if (form.scheduled && (!form.scheduled_date || new Date(form.scheduled_date) <= new Date())) { setError('Choose a future pickup time.'); return; }
    if (!selectedQuote) { setError(quoteError || 'Wait for the prices, then choose a courier.'); return; }
    if (!user) { router.push('/login?redirect=/delivery'); return; }
    if (!cash && !CM_PHONE.test(cleanPhone(form.momo_phone))) { setError('Enter a valid Cameroon Mobile Money number.'); return; }

    setLoading(true);
    try {
      const stopAddress = (p) => ({
        name: form[p + '_name'], phone: form[p + '_phone'], email: form[p + '_email'], street: form[p + '_street'], city: form[p + '_city'],
        quartier: form[p + '_quartier'], zone_id: form[p + '_zone_id'],
        ...(form[p + '_location'] && { location: form[p + '_location'] }), ...(form[p + '_landmark'] && { landmark: form[p + '_landmark'] }),
      });
      const payload = {
        direction, provider_id: selectedQuote.provider_id, quoted_price: selectedQuote.price,
        extra_stops: form.extra_stops, require_pickup_pin: form.require_pickup_pin,
        pickup_address: stopAddress('pickup'), dropoff_address: stopAddress('dropoff'),
        package_details: {
          category: form.category, preferred_vehicle: form.preferred_vehicle || undefined, weight_tier: form.weight_tier,
          declared_value: Number(form.declared_value) || 0, description: form.description,
          prohibited_items_confirmed: true, // confirmed by booking (notice above the button)
        },
        other_party: { user_id: form.other_user_id, name: form[`${other}_name`], phone: form[`${other}_phone`], email: form[`${other}_email`] },
        scheduled_pickup: form.scheduled ? new Date(form.scheduled_date).toISOString() : null,
        payment_method: cash ? 'cash_on_delivery' : (await resolveConfiguredCameroonMobileMoneyGateway(form.momo_phone)).gateway,
        momo_phone: cash ? undefined : form.momo_phone || undefined,
      };
      const fingerprint = JSON.stringify([user?._id, payload]);
      if (attempt.current?.fingerprint !== fingerprint) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        attempt.current = { fingerprint, key: Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('') };
      }
      const res = await api.post('/p2p/book', { ...payload, booking_key: attempt.current.key });
      if (res.data?.success) {
        const { shipment: shipmentData, payment, payment_error } = res.data.data;
        if (shipmentData?.payment_method === 'cash_on_delivery') {
          setSuccess(shipmentData);
          setPendingPayment(null);
          setStep(5);
          window.scrollTo({ top: 0 });
        } else if (payment?.reference) {
          setSuccess({ ...shipmentData, gross_amount: payment.gross_amount });
          setPendingPayment(payment);
          setStep(5);
          window.scrollTo({ top: 0 });
          startPaymentPolling(payment.gateway, payment.reference, shipmentData.tracking_code);
        } else if (payment_error) setError(`Delivery booked but payment failed: ${payment_error}. Pay from My deliveries.`);
        else setError('Payment could not be verified. Check My deliveries before trying again.');
      } else setError(res.data?.message || 'Booking failed');
    } catch (err) { setError(err.response?.data?.message || 'Failed to book delivery'); }
    setLoading(false);
  };

  // After a declined payment: drop the unpaid booking, then book again (same details).
  const retryBooking = async (payWith) => {
    if (success?._id) await api.post(`/p2p/${success._id}/cancel`, { reason: 'Payment declined' }).catch(() => {});
    attempt.current = null;
    setPendingPayment(null); setSuccess(null); setStep(1);
    if (payWith) setForm((prev) => ({ ...prev, pay_with: payWith }));
    if (payWith !== null) await handleBook(payWith ? { payWith } : undefined);
  };
  const bookAnother = () => { attempt.current = null; setStep(1); setSuccess(null); setPendingPayment(null); if (paymentPollRef.current) clearInterval(paymentPollRef.current); paymentPollRef.current = null; };
  const bookedPayment = pendingPayment?.failed ? { state: 'failed', reason: pendingPayment.reason }
    : pendingPayment?.cancelled ? { state: 'cancelled' }
    : pendingPayment?.timedOut ? { state: 'timeout' }
    : pendingPayment ? { state: 'waiting', amount: pendingPayment.gross_amount }
    : success?.payment_method === 'cash_on_delivery' ? { state: 'cash' } : { state: 'paid' };

  // Cash on delivery only where the admin allows it, and up to its limit.
  const cashAllowed = codOffer.enabled && (!codOffer.max_amount || (selectedQuote?.price || 0) <= codOffer.max_amount);
  useEffect(() => { if (!cashAllowed && form.pay_with === 'cash') setForm((prev) => ({ ...prev, pay_with: 'momo' })); }, [cashAllowed]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Payment estimate ─────────────────────────────────────────────────────
  const rates = useMobileMoneyFeeRates();
  const provider = detectPawaPayProvider(form.momo_phone);
  const gateway = provider === 'ORANGE_MONEY_CMR' && !rates.pawapay_orange_enabled ? 'payunit' : 'pawapay';
  const estimate = estimateMobileMoneyFee(selectedQuote?.price, gateway, { provider, rates });
  const patchStop = (index, patch) => setForm((prev) => ({ ...prev, extra_stops: prev.extra_stops.map((x, i) => (index === i ? { ...x, ...patch } : x)) }));
  const moreCount = [form.extra_stops.length > 0, form.preferred_vehicle, form.require_pickup_pin, form.description.trim()].filter(Boolean).length;

  const sheetValue = typeof sheet === 'number' ? (form.extra_stops[sheet] || {}) : sheet ? spotOf(form, sheet) : {};
  const sheetTitle = typeof sheet === 'number' ? `Stop ${sheet + 1}` : sheet === 'pickup' ? 'Pick up from' : sheet === 'dropoff' ? 'Deliver to' : '';
  const onSheetChange = (v) => { if (typeof sheet === 'number') patchStop(sheet, v); else setStop(sheet, v); };

  const errorNote = error ? (
    <Notice tone="error" className="flex items-start gap-3">
      <p className="flex-1">{paymentMessage(error)}</p>
      <button type="button" onClick={() => setError('')} aria-label="Dismiss" className="-m-1 shrink-0 rounded-full p-1 opacity-70 hover:opacity-100"><X className="size-4" /></button>
    </Notice>
  ) : null;

  const tripRow = (prefix, i) => {
    const text = placeText(form, prefix);
    return (
      <button type="button" key={prefix} onClick={() => setSheet(prefix)}
        className="relative flex min-h-[60px] w-full items-center gap-3 rounded-xl px-2 pr-14 text-left hover:bg-[var(--bg-secondary)]">
        <span className={'relative z-[1] size-3 shrink-0 rounded-full ' + (i ? 'border-[3px] border-[var(--text-primary)] bg-[var(--bg-primary)]' : 'bg-[var(--text-primary)]')} />
        <span className="min-w-0 flex-1">
          <span className="block text-fs-11 text-[var(--text-secondary)]">{i ? 'To' : 'From'}{prefix === mine ? ' · you' : ''}</span>
          <span className={'block truncate text-fs-15 font-medium ' + (text ? '' : 'text-[var(--text-secondary)]')}>{text || (i ? 'Where to?' : 'Pickup address')}</span>
        </span>
      </button>
    );
  };

  return (
    <div className={'-mb-[calc(68px+env(safe-area-inset-bottom,0px))] flex-1 bg-[var(--bg-primary)] sm:-mb-24 ' + (step === 1 ? 'lg:grid lg:grid-cols-[minmax(0,1fr)_460px]' : '')}>
      {/* Map: top of the screen on phones, the left side on desktop. */}
      {step === 1 && (
        <div className="relative h-[32dvh] min-h-[200px] lg:sticky lg:top-[53px] lg:h-[calc(100dvh/0.7-53px)]">
          <TripMap full via={via} key={routeKey} pickup={a} dropoff={b} route={route} />
          {route && (
            <p className="pointer-events-none absolute bottom-8 left-3 rounded-full border border-[var(--glass-border)] bg-[var(--bg-primary)] px-3 py-1.5 text-fs-12 font-medium lg:bottom-4">
              {(route.distance_m / 1000).toFixed(1)} km · {Math.max(1, Math.round(route.duration_s / 60))} min
            </p>
          )}
        </div>
      )}

      <div className={'relative z-[2] mx-auto w-full max-w-[640px] rounded-t-3xl bg-[var(--bg-primary)] px-4 pt-4 ' + (step === 1
        ? '-mt-5 pb-40 lg:mt-0 lg:max-w-none lg:rounded-none lg:border-l lg:border-[var(--glass-border)] lg:pb-10'
        : 'pb-32 lg:max-w-[480px] lg:pt-12')}>
        <header className="mb-4 flex items-center gap-2">
          <div role="radiogroup" aria-label="What do you want to do?" className="flex rounded-full bg-[var(--bg-secondary)] p-1">
            {[['send', 'Send'], ['request_pickup', 'Receive']].map(([value, label]) => (
              <button key={value} type="button" role="radio" aria-checked={direction === value} disabled={step !== 1}
                onClick={() => { if (direction !== value) reverseTrip(); }}
                className={`min-h-9 rounded-full px-4 text-fs-13 font-medium transition-colors ${direction === value ? 'bg-[var(--text-primary)] text-[var(--bg-primary)]' : 'text-[var(--text-secondary)]'}`}>{label}</button>
            ))}
          </div>
          <span className="flex-1" />
          {user && <Link href="/delivery/history" aria-label="My deliveries" className="grid size-10 place-items-center rounded-full bg-[var(--bg-secondary)]"><History className="size-[18px]" /></Link>}
          <Link href="/delivery/track" aria-label="Track a delivery" className="grid size-10 place-items-center rounded-full bg-[var(--bg-secondary)]"><Search className="size-[18px]" /></Link>
        </header>

        {step === 1 && (
          <div className="space-y-5">
            {/* From / To */}
            <section aria-label="Your trip" className="relative">
              <span className="absolute left-[13px] top-[36px] h-[calc(100%-72px)] border-l-2 border-dotted border-[var(--text-secondary)]/40" aria-hidden="true" />
              {tripRow('pickup', 0)}
              {form.extra_stops.map((s, i) => (
                <button key={s.key} type="button" onClick={() => setSheet(i)} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-2 pr-14 text-left hover:bg-[var(--bg-secondary)]">
                  <span className="relative z-[1] grid size-3 shrink-0 place-items-center rounded-full bg-amber-500" />
                  <span className="truncate text-fs-13">{s.place_name || s.quartier || `Stop ${i + 1}: choose address`}</span>
                </button>
              ))}
              {tripRow('dropoff', 1)}
              <button type="button" aria-label="Swap pickup and delivery" onClick={reverseTrip}
                className="absolute right-1 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full border border-[var(--glass-border)] bg-[var(--bg-secondary)] text-[var(--text-primary)]">
                <ArrowUpDown className="size-[18px]" />
              </button>
            </section>

            {/* The other person, then me (prefilled). */}
            <section aria-label="Contacts" className={`space-y-2 ${DIVIDER}`}>
              <div className="flex items-center justify-between">
                <p className={LABEL_TEXT}>{other === 'dropoff' ? 'Recipient' : 'Sender'}</p>
                {user && !lookupResult && <button type="button" onClick={() => setFindOpen((v) => !v)} className="text-fs-12 font-medium text-[var(--text-primary)] underline underline-offset-4">Find on Auradime</button>}
                {lookupResult && <button type="button" onClick={clearLookup} className="inline-flex items-center gap-1 text-fs-12 font-semibold text-[var(--text-secondary)]"><UserRound className="size-3.5" /> {lookupResult.name?.split(' ')[0]} · unlink</button>}
              </div>
              {findOpen && !lookupResult && (
                <div className="space-y-2 rounded-2xl bg-[var(--bg-secondary)] p-2.5">
                  <div className="flex gap-2">
                    <input value={lookupQuery} onChange={(e) => setLookupQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && handleLookup()} autoFocus
                      className={`${FIELD} min-w-0 bg-[var(--bg-primary)]`} placeholder="Username, phone or email" aria-label="Find someone on Auradime" />
                    <button type="button" onClick={handleLookup} disabled={lookupLoading || lookupQuery.length < 3} className="min-h-11 shrink-0 rounded-full bg-[var(--text-primary)] px-4 text-fs-13 font-semibold text-[var(--bg-primary)] disabled:opacity-40">
                      {lookupLoading ? <Loader2 className="size-4 animate-spin" /> : 'Find'}
                    </button>
                  </div>
                  {lookupMsg && <p className="text-fs-12 text-rose-500">{lookupMsg}</p>}
                  {lookupResults.map((u) => (
                    <button key={u._id} type="button" onClick={() => selectLookupUser(u)} className="flex w-full items-center gap-3 rounded-xl bg-[var(--bg-primary)] p-2.5 text-left">
                      <span className="grid size-9 place-items-center rounded-full bg-[var(--bg-secondary)] text-fs-13 font-semibold">{u.name?.[0]}</span>
                      <span className="min-w-0"><span className="block truncate text-fs-13 font-semibold">{u.name}</span>
                        <span className="block truncate text-fs-11 text-[var(--text-secondary)]">{[u.username && `@${u.username}`, u.address?.quartier].filter(Boolean).join(' · ')}</span></span>
                    </button>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-[1fr_1fr] gap-2">
                <input ref={otherNameRef} value={form[`${other}_name`]} onChange={(e) => setForm((p) => ({ ...p, [`${other}_name`]: e.target.value }))} className={FIELD} placeholder="Name" aria-label={`${other === 'dropoff' ? 'Recipient' : 'Sender'} name`} autoComplete="off" />
                <input type="tel" inputMode="tel" value={form[`${other}_phone`]} onChange={(e) => setForm((p) => ({ ...p, [`${other}_phone`]: e.target.value }))} className={`${FIELD} tabular-nums`} placeholder="Phone" aria-label={`${other === 'dropoff' ? 'Recipient' : 'Sender'} phone`} autoComplete="off" />
              </div>
              {editingMe ? (
                <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
                  <input value={form[`${mine}_name`]} onChange={(e) => setForm((p) => ({ ...p, [`${mine}_name`]: e.target.value }))} className={FIELD} placeholder="Your name" aria-label="Your name" />
                  <input type="tel" inputMode="tel" value={form[`${mine}_phone`]} onChange={(e) => setForm((p) => ({ ...p, [`${mine}_phone`]: e.target.value }))} className={`${FIELD} tabular-nums`} placeholder="Your phone" aria-label="Your phone" />
                  <button type="button" onClick={() => setEditingMe(false)} aria-label="Done" className="grid size-11 place-items-center rounded-full bg-[var(--bg-secondary)]"><CheckCircle2 className="size-5" /></button>
                </div>
              ) : (
                <button type="button" onClick={() => setEditingMe(true)} className="flex w-full items-center gap-2 text-left text-fs-12 text-[var(--text-secondary)]">
                  <span className="truncate">{mine === 'pickup' ? 'Sender' : 'Recipient'}: {[form[`${mine}_name`], form[`${mine}_phone`]].filter(Boolean).join(' · ') || 'add your name and phone'}</span>
                  <Pencil className="size-3.5 shrink-0" />
                </button>
              )}
            </section>

            {/* Package size and timing */}
            <section aria-label="Package" className={`space-y-2 ${DIVIDER}`}>
              <p className={LABEL_TEXT}>Package size</p>
              <div role="radiogroup" aria-label="Package size" className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
                {SIZES.map((s) => (
                  <button key={s.value} type="button" role="radio" aria-checked={form.weight_tier === s.value} onClick={() => setForm((p) => ({ ...p, weight_tier: s.value }))} className={chip(form.weight_tier === s.value) + ' min-w-[84px] flex-1'}>
                    <span>{s.label}</span><span className="text-fs-10 font-medium opacity-70">{s.sub}</span>
                  </button>
                ))}
              </div>
              <div role="radiogroup" aria-label="Pickup time" className="flex gap-2 pt-1">
                {[[false, 'Now'], [true, 'Schedule']].map(([later, label]) => (
                  <button key={label} type="button" role="radio" aria-checked={form.scheduled === later} onClick={() => setForm((p) => ({ ...p, scheduled: later }))} className={chip(form.scheduled === later) + ' flex-row gap-1.5'}>
                    {later && <Clock className="size-4" />}{label}
                  </button>
                ))}
                {form.scheduled && (
                  <label className="relative min-w-0 flex-1">
                    <span className="sr-only">Pickup date and time</span>
                    <input type="datetime-local" value={form.scheduled_date} min={minPickupDateTime()} onChange={(e) => setForm((p) => ({ ...p, scheduled_date: e.target.value }))}
                      className={`${FIELD} appearance-none`} style={form.scheduled_date ? undefined : { color: 'transparent' }} />
                    {!form.scheduled_date && <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-fs-13 text-[var(--text-secondary)]">Choose date & time</span>}
                  </label>
                )}
              </div>
            </section>

            {/* Rare options */}
            <details className="group border-t border-[var(--glass-border)]" open={form.extra_stops.length > 0}>
              <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 pt-1 text-fs-13 font-medium">
                More options{moreCount ? <span className="rounded-full bg-[var(--bg-secondary)] px-2 text-fs-11 text-[var(--text-secondary)]">{moreCount}</span> : null}
                <ChevronDown className="ml-auto size-4 transition-transform group-open:rotate-180" />
              </summary>
              <div className="space-y-4 pb-2">
                <div className="space-y-2">
                  <p className="text-fs-12 font-medium">Extra drop-offs <span className="font-normal text-[var(--text-secondary)]">· before the final address, each leg priced</span></p>
                  {form.extra_stops.map((s, i) => (
                    <div key={s.key} className="space-y-2 border-l-2 border-[var(--glass-border)] pl-3">
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => setSheet(i)} className="min-w-0 flex-1 truncate text-left text-fs-13 font-semibold">{s.place_name || s.quartier || `Stop ${i + 1}: choose address`}</button>
                        <button type="button" aria-label={`Remove stop ${i + 1}`} onClick={() => setForm((p) => ({ ...p, extra_stops: p.extra_stops.filter((_, j) => j !== i) }))} className="grid size-9 place-items-center rounded-full text-rose-500"><Trash2 className="size-4" /></button>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <input className={FIELD} aria-label={`Stop ${i + 1} name`} placeholder="Name" value={s.contact || ''} onChange={(e) => patchStop(i, { contact: e.target.value })} />
                        <input className={`${FIELD} tabular-nums`} type="tel" aria-label={`Stop ${i + 1} phone`} placeholder="Phone" value={s.phone || ''} onChange={(e) => patchStop(i, { phone: e.target.value })} />
                      </div>
                    </div>
                  ))}
                  {form.extra_stops.length < 2 && (
                    <button type="button" className="inline-flex min-h-11 items-center gap-1.5 text-fs-13 font-medium"
                      onClick={() => { const key = Date.now(); setForm((p) => ({ ...p, extra_stops: [...p.extra_stops, { key }] })); setSheet(form.extra_stops.length); }}>
                      <Plus className="size-4" /> Add a drop-off
                    </button>
                  )}
                </div>
                <div className="space-y-2">
                  <p className="text-fs-12 font-medium">Vehicle</p>
                  <div role="radiogroup" aria-label="Preferred vehicle" className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
                    {VEHICLES.map((v) => (
                      <button key={v.value} type="button" role="radio" aria-checked={form.preferred_vehicle === v.value} onClick={() => setForm((p) => ({ ...p, preferred_vehicle: v.value }))} className={chip(form.preferred_vehicle === v.value) + ' flex-row gap-1.5'}>
                        {v.icon && <v.icon className="size-4" />}{v.label}
                      </button>
                    ))}
                  </div>
                  <p className={HINT}>The courier may send another vehicle depending on availability.</p>
                </div>
                <div>
                  <label htmlFor="pkg-desc" className="mb-1.5 block text-fs-12 font-medium">Note for the rider</label>
                  <input id="pkg-desc" value={form.description} onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))} className={FIELD} placeholder="What is it? e.g. Shoes, fragile" />
                </div>
                <label className="flex items-start gap-3 text-fs-13">
                  <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[var(--text-primary)]" checked={form.require_pickup_pin} onChange={(e) => setForm((p) => ({ ...p, require_pickup_pin: e.target.checked }))} />
                  <span>Pickup PIN <span className="block text-fs-12 text-[var(--text-secondary)]">The rider must enter a code from the person handing over the parcel. You find it on the tracking page.</span></span>
                </label>
              </div>
            </details>

            {/* Couriers */}
            {tripReady && (
              <section aria-labelledby="courier-title" className={`space-y-1 ${DIVIDER}`}>
                <div className="flex items-center justify-between">
                  <p id="courier-title" className={LABEL_TEXT}>Courier</p>
                  {quotes.length > 1 && (
                    <div className="flex gap-1 rounded-full bg-[var(--bg-secondary)] p-0.5">
                      {[['price', 'Cheapest'], ['fast', 'Fastest']].map(([id, label]) => (
                        <button type="button" key={id} aria-pressed={sortMode === id} onClick={() => setSortMode(id)}
                          className="min-h-8 rounded-full px-3 text-fs-12 font-medium text-[var(--text-secondary)] aria-pressed:bg-[var(--text-primary)] aria-pressed:text-[var(--bg-primary)]">{label}</button>
                      ))}
                    </div>
                  )}
                </div>
                {quoting && [0, 1].map((n) => <div key={n} className="my-2 h-14 animate-pulse rounded-xl bg-[var(--bg-secondary)]" />)}
                {!quoting && quoteError && (
                  <Notice className="flex items-center gap-3">
                    <span className="flex-1">{quoteError}</span>
                    <button type="button" onClick={fetchQuotes} className="font-medium text-[var(--text-primary)] underline underline-offset-4">Retry</button>
                  </Notice>
                )}
                {!quoting && (
                  <div role="radiogroup" aria-labelledby="courier-title" className="divide-y divide-[var(--glass-border)]">
                    {sortQuotes(quotes, sortMode).map((q) => {
                      const on = selectedQuote?.provider_id === q.provider_id;
                      const minutes = Number(q.estimated_delivery_minutes);
                      const sub = [Number.isFinite(minutes) && minutes >= 1 && minutes <= 600 && `~${minutes} min`, q.provider_rating > 0 && `★ ${q.provider_rating.toFixed(1)}`].filter(Boolean).join(' · ');
                      return (
                        <button key={q.provider_id} type="button" role="radio" aria-checked={on} onClick={() => setSelectedQuote(q)}
                          className="flex min-h-14 w-full items-center gap-3 py-3 text-left">
                          <span aria-hidden="true" className={`grid size-5 shrink-0 place-items-center rounded-full border-2 ${on ? 'border-[var(--text-primary)]' : 'border-[var(--glass-border)]'}`}>{on && <span className="size-2.5 rounded-full bg-[var(--text-primary)]" />}</span>
                          {q.provider_logo ? <img src={q.provider_logo} className="size-10 rounded-full object-cover" alt="" /> : <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[var(--bg-secondary)] text-[var(--text-secondary)]"><Truck className="size-5" /></span>}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-fs-14 font-medium">{q.provider_name}</span>
                            <span className="block truncate text-fs-12 text-[var(--text-secondary)]">{sub || 'Delivery partner'}</span>
                          </span>
                          <span className="shrink-0 text-fs-15 font-semibold tabular-nums">{q.price?.toLocaleString()} <span className="text-fs-11 font-medium text-[var(--text-secondary)]">XAF</span></span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Pay */}
            {selectedQuote && (
              <section aria-label="Payment" className={`space-y-2 ${DIVIDER}`}>
                <p className={LABEL_TEXT}>Payment</p>
                <div role="radiogroup" aria-label="How do you want to pay?" className="divide-y divide-[var(--glass-border)]">
                  {[['momo', 'Mobile Money', 'Pay now. The courier is confirmed once you approve.'], ...(cashAllowed ? [['cash', 'Cash on delivery', 'Pay the rider in cash at drop-off.']] : [])].map(([value, label, hint]) => (
                    <button key={value} type="button" role="radio" aria-checked={form.pay_with === value} onClick={() => setForm((prev) => ({ ...prev, pay_with: value }))}
                      className="flex min-h-14 w-full items-center gap-3 py-2 text-left">
                      <span className={'grid size-5 shrink-0 place-items-center rounded-full border-2 ' + (form.pay_with === value ? 'border-[var(--text-primary)]' : 'border-[var(--glass-border)]')}>
                        {form.pay_with === value && <span className="size-2.5 rounded-full bg-[var(--text-primary)]" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-fs-14 font-medium">{label}</span>
                        <span className="block text-fs-12 text-[var(--text-secondary)]">{hint}</span>
                      </span>
                    </button>
                  ))}
                </div>
                {form.pay_with === 'momo' && (
                  <>
                    <label htmlFor="momo-phone" className="sr-only">Mobile Money number</label>
                    <div className="relative">
                      <input id="momo-phone" type="tel" inputMode="tel" value={form.momo_phone} onChange={(e) => setForm((prev) => ({ ...prev, momo_phone: e.target.value }))} placeholder="6XX XXX XXX" className={`${FIELD} pr-14 tabular-nums`} />
                      <NetworkLogo phone={form.momo_phone} />
                    </div>
                    <p className={HINT}>MTN MoMo or Orange Money. Approve the prompt on your phone. Includes {estimate.fee.toLocaleString()} XAF Mobile Money fee.</p>
                  </>
                )}
              </section>
            )}

            {errorNote}
            <WhatsAppSupport inline />

            {/* Book bar: always reachable, above the bottom navigation on phones. */}
            <div className="sticky bottom-[calc(env(safe-area-inset-bottom)+76px)] z-10 -mx-4 border-t border-[var(--glass-border)] bg-[var(--bg-primary)] px-4 pb-3 pt-3 lg:bottom-0">
              <p className="mb-2 text-center text-fs-11 text-[var(--text-secondary)]">Booking confirms no weapons, drugs or dangerous goods inside.</p>
              <PrimaryButton onClick={() => handleBook()} disabled={loading} loading={loading}>
                {!located(form, 'dropoff') ? 'Choose where to deliver'
                  : !selectedQuote ? (quoting ? 'Finding couriers…' : 'Book delivery')
                  : !user ? 'Sign in to book'
                  : <>Book · <span className="tabular-nums">{(form.pay_with === 'cash' ? selectedQuote.price : estimate.grossAmount).toLocaleString()} XAF</span></>}
              </PrimaryButton>
            </div>
          </div>
        )}

        {/* Booked: waiting for Mobile Money, declined, paid, or cash on delivery */}
        {step === 5 && success && (
          <div className="space-y-4">
            <BookedStatus booking={success} payment={bookedPayment} busy={loading}
              onCheckAgain={() => { setPendingPayment({ ...pendingPayment, timedOut: false }); startPaymentPolling(pendingPayment.gateway, pendingPayment.reference, success.tracking_code); }}
              onRetry={() => retryBooking('momo')} onPayCash={cashAllowed ? () => retryBooking('cash') : undefined} onEdit={() => retryBooking(null)}
              onTrack={() => router.push(`/delivery/track?code=${success.tracking_code}`)} onAnother={bookAnother} />
            <WhatsAppSupport inline />
          </div>
        )}
      </div>

      <AddressSheet open={sheet !== null} title={sheetTitle} value={sheetValue} owner={user?._id} showSaved={Boolean(user)}
        onChange={onSheetChange} onClose={() => setSheet(null)} />
    </div>
  );
}
