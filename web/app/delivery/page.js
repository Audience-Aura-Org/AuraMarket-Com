'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuthStore } from '@/hooks/useAuth';
import api from '@/services/api';
import { resolveConfiguredCameroonMobileMoneyGateway } from '@/services/paymentProvider';
import { paymentMessage } from '@/lib/paymentLabels';
import WhatsAppSupport from '@/components/logistics/WhatsAppSupport';
import DeliveryRoute from '@/components/location/DeliveryRoute';
import { swapStops, missingStop, sortQuotes } from '@/lib/deliveryTrip';
import AddressField, { spotFromSaved, loadSavedAddresses } from '@/components/location/AddressField';
import { FIELD, LABEL, SMALL_BUTTON, HINT } from '@/lib/formStyles';
import NetworkLogo from '@/components/wallet/NetworkLogo';
import { detectPawaPayProvider, estimateMobileMoneyFee, useMobileMoneyFeeRates } from '@/lib/mobileMoneyFees';

import {
  Package, Send, ArrowDownToLine, ChevronRight, MapPin, Clock, Loader2,
  CheckCircle2, Check, Pencil, User as UserIcon, X, Smartphone, AlertCircle, Truck, Search, Phone, Mail, Info,
} from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';

// The package step only asks for weight and an optional description; bookings
// still send category "other" (form default), which the backend expects.
const WEIGHT_TIERS = [
  { value: 'light', label: 'Light (under 5 kg)' },
  { value: 'medium', label: 'Medium (5–15 kg)' },
  { value: 'heavy', label: 'Heavy (15–30 kg)' },
  { value: 'extra_heavy', label: 'Extra Heavy (30+ kg)' },
];

// Earliest selectable pickup: now, in the local "YYYY-MM-DDTHH:mm" format datetime-local expects.
const minPickupDateTime = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

const CARD = 'space-y-5 rounded-3xl border border-[var(--glass-border)] bg-[var(--bg-primary)] p-5 sm:p-6';

/** One-tap choices instead of a dropdown. options: [{ value, label }]. */
function Chips({ label, options, value, onChange }) {
  return (
    <div role="radiogroup" aria-label={label}>
      <p className={LABEL}>{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
            className={`inline-flex min-h-10 items-center rounded-xl border px-3 text-fs-12 font-semibold transition-colors ${value === o.value ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)]' : 'border-[var(--glass-border)] bg-[var(--bg-secondary)] text-[var(--text-primary)]'}`}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}

/** A selectable card (courier, payment method) with a radio dot. */
function Choice({ selected, onClick, icon: Icon, leading = null, title, sub, right = null }) {
  return (
    <button type="button" role="radio" aria-checked={selected} onClick={onClick}
      className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition-colors ${selected ? 'border-[var(--accent)] bg-[var(--accent)]/5' : 'border-[var(--glass-border)] bg-[var(--bg-primary)] hover:border-[var(--accent)]/40'}`}>
      {leading || <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${selected ? 'bg-[var(--accent)] text-white' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)]'}`}><Icon className="size-5" /></span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-fs-13 font-semibold">{title}</span>
        {sub && <span className="block truncate text-fs-12 text-[var(--text-secondary)]">{sub}</span>}
      </span>
      {right}
      <span className={`flex size-5 shrink-0 items-center justify-center rounded-full border-2 ${selected ? 'border-[var(--accent)] bg-[var(--accent)]' : 'border-[var(--glass-border)]'}`}>{selected && <span className="size-1.5 rounded-full bg-white" />}</span>
    </button>
  );
}

export default function DeliveryPage() {
  const router = useRouter();
  const { user } = useAuthStore();


  const { t } = useLanguage();


  const [direction, setDirection] = useState('send');
  const [step, setStep] = useState(1); // Pickup, delivery, package, courier and payment, done
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sortMode, setSortMode] = useState('price');
  const [quotes, setQuotes] = useState([]);
  const [selectedQuote, setSelectedQuote] = useState(null);
  const [zones, setZones] = useState([]);
  const [success, setSuccess] = useState(null);
  const [pendingPayment, setPendingPayment] = useState(null); // { gateway, reference }
  const paymentPollRef = useRef(null);

  // Form state
  const [form, setForm] = useState({
    pickup_name: '', pickup_phone: '', pickup_email: '',
    pickup_street: '', pickup_city: '', pickup_district: '', pickup_quartier: '', pickup_zone_id: '',
    dropoff_name: '', dropoff_phone: '', dropoff_email: '',
    dropoff_street: '', dropoff_city: '', dropoff_district: '', dropoff_quartier: '', dropoff_zone_id: '',
    extra_stops: [], require_pickup_pin:false, category: 'other', preferred_vehicle: '', priority: 'price', weight_tier: 'light', declared_value: '',
    description: '', prohibited_confirmed: false,
    scheduled: false, scheduled_date: '',
    other_user_id: null,

    momo_phone: '',
  });

  // Lookup
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupResult, setLookupResult] = useState(null);
  const [lookupResults, setLookupResults] = useState([]);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [editingMyBox, setEditingMyBox] = useState(false);
  const [editingOtherBox, setEditingOtherBox] = useState(false);
  const [findOpen, setFindOpen] = useState(false);

  // Fetch saved addresses for signed-in user
  const [userAddresses, setUserAddresses] = useState([]);

  useEffect(() => {
    api.get('/logistics/zones').then(res => {
      if (res.data?.success) setZones(res.data.data.zones || []);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    setUserAddresses([]);
    if (user?._id) loadSavedAddresses(true).then(list => {
      if (active) setUserAddresses(list.filter(a => a._id !== 'vendor_pickup'));
    });
    return () => { active = false; };
  }, [user?._id]);

  const quartiers = zones.filter(z => z.type === 'quartier');
  const editedStop = useRef({ pickup: false, dropoff: false });
  const reverseTrip = () => {
    const { pickup, dropoff } = editedStop.current;
    editedStop.current = { pickup: dropoff, dropoff: pickup };
    setForm(previous => ({...swapStops(previous),extra_stops:[...previous.extra_stops].reverse()}));
    setDirection(value => value === 'send' ? 'request_pickup' : 'send');
    if (step <= 2) setStep(1);
    setEditingMyBox(false);
    setEditingOtherBox(false);
    setError('');
  };

  // Populate a saved place atomically. Late responses must never change a manual pin.
  useEffect(() => {
    if (!user) return;
    const addresses = userAddresses.length ? userAddresses : (user.addresses || []);
    const saved = addresses.find(a => a.isDefault) || addresses[0];
    const spot = saved ? spotFromSaved(saved) : user.onboarding_location || {};
    const prefix = direction === 'send' ? 'pickup_' : 'dropoff_';
    const matches = zones.filter(z => z.type === 'quartier' && z.name.toLowerCase() === spot.quartier?.toLowerCase());
    setForm(prev => ({
      ...prev,
      [prefix+'name']: prev[prefix+'name'] || user.name || '',
      [prefix+'phone']: prev[prefix+'phone'] || saved?.contact_phone || user.phone || '',
      [prefix+'email']: prev[prefix+'email'] || user.email || '',
      momo_phone: prev.momo_phone || user.phone || '',
      ...(!editedStop.current[prefix.slice(0,-1)] && {
        [prefix+'street']: spot.place_name || saved?.street || spot.address_description || '',
        [prefix+'landmark']: spot.landmark || '',
        [prefix+'location']: spot.location || null,
        [prefix+'address_id']: spot.address_id || '',
        [prefix+'city']: spot.city || '',
        [prefix+'district']: spot.district || saved?.region || spot.zone || '',
        [prefix+'quartier']: spot.quartier || '',
        [prefix+'zone_id']: spot.zone_id || (matches.length === 1 ? matches[0]._id : ''),
      }),
    }));
  }, [user, direction, userAddresses, zones]);

  // The "other" prefix is the side the other party fills
  const otherPrefix = direction === 'send' ? 'dropoff' : 'pickup';

  const [lookupMsg, setLookupMsg] = useState('');

  const selectLookupUser = (found) => {
    const addr = found.address || {};
    editedStop.current[otherPrefix] = true;
    setLookupResult(found);
    setLookupResults([]);

    let zoneId = addr.zone_id || '';
    if (!zoneId && addr.quartier && quartiers.length) {
      const match = quartiers.find(z => z.name.toLowerCase() === addr.quartier.toLowerCase());
      if (match) zoneId = match._id;
    }

    setForm(prev => ({
      ...prev,
      other_user_id: found._id,
      [otherPrefix+'_location']: addr.location || null,
      [otherPrefix+'_landmark']: addr.landmark_description || '',
      [otherPrefix+'_address_id']: '',
      [`${otherPrefix}_name`]: found.name || '',
      [`${otherPrefix}_phone`]: found.phone || '',
      [`${otherPrefix}_email`]: found.email || '',
      [`${otherPrefix}_street`]: addr.street || '',
      [`${otherPrefix}_city`]: addr.city || '',
      [`${otherPrefix}_district`]: addr.district || '',
      [`${otherPrefix}_quartier`]: addr.quartier || '',
      [`${otherPrefix}_zone_id`]: zoneId,
    }));
  };

  const handleLookup = async () => {
    if (!lookupQuery || lookupQuery.length < 3) return;
    setLookupLoading(true);
    setLookupMsg('');
    setLookupResult(null);
    setLookupResults([]);
    try {
      const res = await api.get(`/p2p/lookup?q=${encodeURIComponent(lookupQuery)}`);
      if (res.data?.success && res.data.data.found) {
        const { users, multiple } = res.data.data;
        if (multiple && users?.length > 1) {
          setLookupResults(users);
        } else {
          selectLookupUser(users?.[0] || res.data.data.user);
        }
      } else {
        setLookupMsg('No user found with that username, phone, or email');
      }
    } catch (err) {
      setLookupMsg(err.response?.data?.message || 'Lookup failed — please try again');
    }
    setLookupLoading(false);
  };

  const attempt = useRef(null);
  const quoteRequestRef = useRef(0);
  const formTopRef = useRef(null);
  // Payment edits keep the quote; trip edits invalidate it and any in-flight request.
  const quoteData = JSON.stringify(Object.fromEntries(Object.entries(form).filter(([key]) => !['payment_method', 'momo_phone'].includes(key))));

  const handleGetQuote = async (clearError = false) => {
    const request = ++quoteRequestRef.current;
    if (clearError) setError('');
    if (!form.pickup_zone_id || !form.dropoff_zone_id || !form.pickup_location || !form.dropoff_location) {
      setError('Choose both addresses on the map');
      return;
    }
    if (!form.prohibited_confirmed) {
      setError('Please confirm no prohibited items are included');
      return;
    }

    setLoading(true);
    try {
      const res = await api.post('/p2p/quote', {
        pickup_zone_id: form.pickup_zone_id,
        dropoff_zone_id: form.dropoff_zone_id,
        weight_tier: form.weight_tier,
        // Exact spots let distance-priced agencies quote the real trip.
        extra_stops: form.extra_stops.map(({location,zone_id})=>({location,zone_id})),
        pickup_location: form.pickup_location || undefined,
        dropoff_location: form.dropoff_location || undefined,
      });
      if (request !== quoteRequestRef.current) return;
      if (res.data?.success && res.data.data.coverage && res.data.data.quotes?.length) {
        const ordered = sortQuotes(res.data.data.quotes, form.priority);
        setSortMode(form.priority);
        setQuotes(ordered);
        setSelectedQuote(ordered[0]);
      } else {
        setError(res.data?.data?.reason || 'No coverage for this route');
      }
    } catch (err) {
      if (request === quoteRequestRef.current) setError(err.response?.data?.message || 'Failed to get quote');
    }
    if (request === quoteRequestRef.current) setLoading(false);
  };

  useEffect(() => {
    setQuotes([]);
    setSelectedQuote(null);
    quoteRequestRef.current++;
    // Fixing what was missing clears the message (quote errors come back from the refetch).
    setError('');
  }, [direction, quoteData]);

  useEffect(() => {
    if (step === 4) handleGetQuote();
    else setLoading(false);
    return () => { quoteRequestRef.current++; };
  }, [step, direction, quoteData]);

  useEffect(() => {
    formTopRef.current?.scrollIntoView({ behavior: window.matchMedia('(min-width: 640px) and (prefers-reduced-motion: no-preference)').matches ? 'smooth' : 'instant', block: 'start' });
  }, [step]);

  const goToStep = (next) => { setError(''); setStep(next); };
  const handleContinue = () => {
    const missing = [];
    for (const [i, prefix] of ['pickup', 'dropoff'].entries()) {
      const needed = missingStop(form, prefix);
      if (needed.length) {
        setStep(i + 1);
        if (i + 1 === step) setError(STEPS[i] + ' needs ' + needed.join(', ') + '.');
        return;
      }
    }
    if (step <= 2) { goToStep(3); return; }
    if (form.scheduled && form.scheduled_date && new Date(form.scheduled_date) <= new Date()) {
      setError('Choose a future pickup time.');
      return;
    }
    if (form.extra_stops.some(stop=>!stop.zone_id || !stop.location || !stop.contact?.trim() || !/^(?:\+?237|00237)?6\d{8}$/.test((stop.phone || '').replace(/[()\s-]/g,'')))) missing.push('an address, name and Cameroon phone for each stop');
    if (!form.prohibited_confirmed) missing.push('confirmation that there are no prohibited items');
    if (form.scheduled && !form.scheduled_date) missing.push('scheduled pickup date and time');
    if (missing.length) { setError('Please provide: ' + missing.join(', ') + '.'); return; }
    goToStep(step + 1);
  };

  // Poll the payment verify endpoint until confirmed or failed
  const startPaymentPolling = (gateway, reference, code) => {
    if (paymentPollRef.current) clearInterval(paymentPollRef.current);
    let attempts = 0;
    let checking = false;
    const maxAttempts = 60; // ~5 minutes at 5s intervals
    const timer = setInterval(async () => {
      if (checking) return;
      attempts++;
      if (attempts > maxAttempts) {
        clearInterval(paymentPollRef.current);
        paymentPollRef.current = null;
        setPendingPayment(prev => prev ? { ...prev, timedOut: true } : null);
        return;
      }
      try {
        checking = true;
        const res = await api.get(`/payments/${gateway}/verify/${reference}`, { skipClientCache: true });
        if (paymentPollRef.current !== timer) return;
        const status = res.data?.status || res.data?.data?.status;
        if (status === 'SUCCESSFUL') {
          const tracking = await api.get('/p2p/track/' + encodeURIComponent(code), {skipClientCache:true});
          if (paymentPollRef.current !== timer) return;
          const shipment = tracking.data?.data?.shipment;
          if (shipment?.status === 'cancelled') {
            clearInterval(timer);
            paymentPollRef.current = null;
            setPendingPayment(prev => ({...prev, timedOut:true, cancelled:true}));
            return;
          }
          if (shipment?.payment_status !== 'paid') return;
          clearInterval(paymentPollRef.current);
          paymentPollRef.current = null;
          setPendingPayment(null);
          setSuccess(prev => prev ? { ...prev, payment_status: 'paid' } : prev);
        } else if (status === 'FAILED') {
          attempt.current = null;
          clearInterval(paymentPollRef.current);
          paymentPollRef.current = null;
          setPendingPayment(null);
          setError(res.data?.reason || 'Payment was declined. Please try again.');
          setStep(4);
        }
      } catch (_) { /* keep polling on network errors */ }
      finally { checking = false; }
    }, 5000);
    paymentPollRef.current = timer;
  };

  // Cleanup polling on unmount
  useEffect(() => {
    return () => {
      if (paymentPollRef.current) clearInterval(paymentPollRef.current);
      paymentPollRef.current = null;
    };
  }, []);

  const handleBook = async () => {
    if (!user) { router.push('/login?redirect=/delivery'); return; }
    if (!/^(?:(?:\+|00)?237)?6\d{8}$/.test(form.momo_phone.replace(/[()\s-]/g, ''))) {
      setError('Enter a valid Cameroon Mobile Money number.');
      return;
    }
    if (form.scheduled && new Date(form.scheduled_date) <= new Date()) {
      setError('Pickup time has passed. Edit the package to choose a new time.');
      return;
    }
    setError('');
    setLoading(true);
    try {

      const otherPfx = direction === 'send' ? 'dropoff' : 'pickup';

      const payload = {
        direction,
        provider_id: selectedQuote?.provider_id,
        quoted_price:selectedQuote?.price,
        extra_stops:form.extra_stops,
        require_pickup_pin:form.require_pickup_pin,
        pickup_address: {
          name: form.pickup_name, phone: form.pickup_phone, email: form.pickup_email,
          street: form.pickup_street, city: form.pickup_city,
          quartier: form.pickup_quartier, zone_id: form.pickup_zone_id,
          ...(form.pickup_location && { location: form.pickup_location }),
          ...(form.pickup_landmark && { landmark: form.pickup_landmark }),
        },
        dropoff_address: {
          name: form.dropoff_name, phone: form.dropoff_phone, email: form.dropoff_email,
          street: form.dropoff_street, city: form.dropoff_city,
          quartier: form.dropoff_quartier, zone_id: form.dropoff_zone_id,
          ...(form.dropoff_location && { location: form.dropoff_location }),
          ...(form.dropoff_landmark && { landmark: form.dropoff_landmark }),
        },
        package_details: {
          category: form.category, preferred_vehicle: form.preferred_vehicle || undefined, weight_tier: form.weight_tier,
          declared_value: Number(form.declared_value) || 0,
          description: form.description,
          prohibited_items_confirmed: true,
        },
        other_party: {
          user_id: form.other_user_id,
          name: form[`${otherPfx}_name`],
          phone: form[`${otherPfx}_phone`],
          email: form[`${otherPfx}_email`],
        },
        scheduled_pickup: form.scheduled ? new Date(form.scheduled_date).toISOString() : null,
        payment_method: (await resolveConfiguredCameroonMobileMoneyGateway(form.momo_phone)).gateway,
        momo_phone: form.momo_phone || undefined,
      };

      const fingerprint = JSON.stringify([user?._id, payload]);
      if (attempt.current?.fingerprint !== fingerprint) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        attempt.current = { fingerprint, key: Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('') };
      }
      const res = await api.post('/p2p/book', {...payload, booking_key: attempt.current.key});
      if (res.data?.success) {
        const { shipment: shipmentData, payment, payment_error } = res.data.data;
        if (payment?.reference) {
          // MoMo payment initiated — show waiting screen and poll for confirmation
          setSuccess({ ...shipmentData, gross_amount: payment.gross_amount });
          setPendingPayment(payment);
          setStep(5);
          startPaymentPolling(payment.gateway, payment.reference, shipmentData.tracking_code);
        } else if (payment_error) {
          setError(`Shipment booked but payment failed: ${payment_error}. Please try paying from your deliveries.`);
        } else {
          setError('Payment could not be verified. Check My deliveries before trying again.');
        }
      } else {
        setError(res.data?.message || 'Booking failed');
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to book delivery');
    }
    setLoading(false);
  };

  // One side of the trip. Pickup is always the sender, delivery the recipient.
  // Filled sides (your own, or an Auradime user you found) fold into a summary with Edit.
  const renderAddressBox = (prefix, isMyBox) => {
    const isOther = !isMyBox;
    const isPickup = prefix === 'pickup';
    const person = isPickup ? 'Sender' : 'Recipient';
    const otherHasLookup = isOther && lookupResult && user;
    const editing = isMyBox ? editingMyBox : editingOtherBox;
    const setEditing = isMyBox ? setEditingMyBox : setEditingOtherBox;
    const hasPlace = Boolean(form[prefix + "_zone_id"] && form[prefix + "_location"]);
    const canSummarise = ((isMyBox && user) || otherHasLookup) && hasPlace && !missingStop(form, prefix).length;
    const showSummary = canSummarise && !editing;
    const placeLine = [form[`${prefix}_street`], form[`${prefix}_quartier`], form[`${prefix}_city`]].filter((v, i, a) => v && a.indexOf(v) === i).join(', ');
    const who = isMyBox && user ? 'You' : otherHasLookup ? lookupResult.name?.split(' ')[0] : null;

    const clearLookup = () => {
      setLookupResult(null); setLookupResults([]); setLookupQuery(''); setLookupMsg(''); setEditingOtherBox(false); setFindOpen(false);
      setForm(p => ({
        ...p, other_user_id: null,
        [`${prefix}_name`]: '', [`${prefix}_phone`]: '', [`${prefix}_email`]: '',
        [`${prefix}_street`]: '', [`${prefix}_city`]: '', [`${prefix}_district`]: '',
        [`${prefix}_quartier`]: '', [`${prefix}_zone_id`]: '', [`${prefix}_location`]: null, [`${prefix}_landmark`]: '', [`${prefix}_address_id`]: '',
      }));
    };

    return (
      // No heading: the progress line above already names the step.
      <section aria-label={isPickup ? 'Pickup' : 'Delivery'} className={CARD}>

        {showSummary ? (
          // The saved details, one per line so they are easy to check before continuing.
          <div className="space-y-3 rounded-2xl bg-[var(--bg-secondary)] p-4">
            <div className="flex items-center gap-3">
              {otherHasLookup && lookupResult.avatar
                ? <img src={lookupResult.avatar} className="size-11 shrink-0 rounded-full object-cover" alt="" />
                : <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/10 text-fs-15 font-bold text-[var(--accent)]">{(form[`${prefix}_name`] || '?')[0]}</span>}
              <div className="min-w-0 flex-1">
                <p className="truncate text-fs-15 font-semibold">{form[`${prefix}_name`]}</p>
                <p className="text-fs-12 text-[var(--text-secondary)]">{who === 'You' ? `You · ${person.toLowerCase()}` : person}{otherHasLookup && lookupResult.username ? ` · @${lookupResult.username}` : ''}</p>
              </div>
              <div className="flex shrink-0 gap-1">
                <button type="button" onClick={() => setEditing(true)} aria-label={`Edit ${isPickup ? 'pickup' : 'delivery'}`} className={`${SMALL_BUTTON} justify-center`}><Pencil className="size-4" /> Edit</button>
                {otherHasLookup && <button type="button" onClick={clearLookup} aria-label="Remove this person" className={`${SMALL_BUTTON} justify-center text-rose-500`}><X className="size-4" /></button>}
              </div>
            </div>
            <dl className="space-y-2 border-t border-[var(--glass-border)] pt-3 text-fs-13">
              {form[`${prefix}_phone`] && (
                <div className="flex items-start gap-2.5"><dt className="sr-only">Phone</dt><Phone className="mt-0.5 size-4 shrink-0 text-[var(--accent)]" aria-hidden="true" /><dd className="tabular-nums">{form[`${prefix}_phone`]}</dd></div>
              )}
              {form[`${prefix}_email`] && (
                <div className="flex items-start gap-2.5"><dt className="sr-only">Email</dt><Mail className="mt-0.5 size-4 shrink-0 text-[var(--accent)]" aria-hidden="true" /><dd className="min-w-0 break-words">{form[`${prefix}_email`]}</dd></div>
              )}
              <div className="flex items-start gap-2.5"><dt className="sr-only">Place</dt><MapPin className="mt-0.5 size-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                <dd className="min-w-0">
                  <span className="block">{placeLine || '—'}</span>
                  <span className={`block text-fs-12 ${form[`${prefix}_location`] ? 'text-emerald-600' : 'text-amber-600'}`}>{form[`${prefix}_location`] ? 'Address selected' : 'Search for an address'}</span>
                </dd>
              </div>
              {form[`${prefix}_landmark`] && (
                <div className="flex items-start gap-2.5"><dt className="sr-only">Description</dt><Info className="mt-0.5 size-4 shrink-0 text-[var(--accent)]" aria-hidden="true" /><dd className="min-w-0 italic">“{form[`${prefix}_landmark`]}”</dd></div>
              )}
            </dl>
          </div>
        ) : (
          <>
            {/* Send to (or collect from) someone on Auradime: fills their details in one go. */}
            {isOther && user && !lookupResult && (
              findOpen || lookupResults.length > 0 ? (
                <div className="space-y-2 rounded-2xl border border-[var(--glass-border)] p-3">
                  <div className="flex gap-2">
                    <input value={lookupQuery} onChange={e => setLookupQuery(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleLookup()}
                      className={`${FIELD} min-w-0`} placeholder="Username, phone or email" aria-label="Find an Auradime user" autoFocus />
                    <button type="button" onClick={handleLookup} disabled={lookupLoading || lookupQuery.length < 3} className={`${SMALL_BUTTON} shrink-0`}>
                      {lookupLoading ? <Loader2 className="size-4 animate-spin" /> : 'Find'}
                    </button>
                  </div>
                  {lookupMsg && <p className="text-fs-12 text-rose-500">{lookupMsg}</p>}
                  {lookupResults.length > 1 && (
                    <div className="space-y-1.5">
                      <p className="text-fs-12 text-[var(--text-secondary)]">Several accounts match. Choose one:</p>
                      {lookupResults.map(u => (
                        <button key={u._id} type="button" onClick={() => selectLookupUser(u)} className="flex w-full items-center gap-3 rounded-2xl border border-[var(--glass-border)] p-2.5 text-left hover:border-[var(--accent)]/40">
                          {u.avatar ? <img src={u.avatar} className="size-9 rounded-full object-cover" alt="" /> : <span className="flex size-9 items-center justify-center rounded-full bg-[var(--accent)]/10 text-fs-13 font-bold text-[var(--accent)]">{u.name?.[0]}</span>}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-fs-13 font-semibold">{u.name}</span>
                            <span className="block truncate text-fs-11 text-[var(--text-secondary)]">{[u.username && `@${u.username}`, [u.address?.quartier, u.address?.city].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  <button type="button" onClick={() => { setFindOpen(false); setLookupResults([]); setLookupMsg(''); }} className={SMALL_BUTTON}>Cancel</button>
                </div>
              ) : (
                <button type="button" onClick={() => setFindOpen(true)} className={SMALL_BUTTON}>
                  <UserIcon className="size-4 text-[var(--accent)]" /> Find the {person.toLowerCase()} on Auradime
                </button>
              )
            )}
            {otherHasLookup && (
              <p className="flex items-center gap-2 rounded-2xl bg-[var(--accent)]/5 px-3 py-2 text-fs-12 text-[var(--text-secondary)]">
                <UserIcon className="size-4 text-[var(--accent)]" /> Linked to {lookupResult.name}
              </p>
            )}

            <div className="space-y-5">
              <h3 className={LABEL}>Where</h3>
                <AddressField
                  key={prefix + direction}
                  showSaved={Boolean(user)}
                  label={isPickup ? 'Pickup place' : 'Delivery place'}
                  value={{ address_id: form[`${prefix}_address_id`] || '', zone_id: form[`${prefix}_zone_id`], quartier: form[`${prefix}_quartier`], district: form[`${prefix}_district`], city: form[`${prefix}_city`], location: form[`${prefix}_location`] || null, place_name: form[`${prefix}_street`] || '', landmark: form[`${prefix}_landmark`] || '' }}
                  onChange={(v) => { editedStop.current[prefix] = true; setForm(p => ({
                    ...p,
                    [`${prefix}_address_id`]: v.address_id || '',
                    [`${prefix}_zone_id`]: v.zone_id || '', [`${prefix}_quartier`]: v.quartier || '', [`${prefix}_district`]: v.district || '',
                    [`${prefix}_city`]: v.city || '', [`${prefix}_location`]: v.location || null,
                    [`${prefix}_street`]: v.place_name || '', [`${prefix}_landmark`]: v.landmark || '',
                    // A saved address brings its contact when the fields are still empty.
                    ...(v.address_id ? { [`${prefix}_name`]: p[`${prefix}_name`] || v.recipient_name || '', [`${prefix}_phone`]: p[`${prefix}_phone`] || v.contact_phone || '' } : {}),
                  })); }}
                />
            </div>
            <div className="space-y-5">
              <h3 className={LABEL}>Who</h3>
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                <div><label className={LABEL} htmlFor={`${prefix}-name`}>{person}&apos;s name</label><input id={`${prefix}-name`} value={form[`${prefix}_name`]} onChange={e => setForm(p => ({ ...p, [`${prefix}_name`]: e.target.value }))} className={FIELD} placeholder="Full name" autoComplete="off" /></div>
                <div><label className={LABEL} htmlFor={`${prefix}-phone`}>Phone</label><input id={`${prefix}-phone`} type="tel" inputMode="tel" value={form[`${prefix}_phone`]} onChange={e => setForm(p => ({ ...p, [`${prefix}_phone`]: e.target.value }))} className={`${FIELD} tabular-nums`} placeholder="677 12 34 56" autoComplete="off" /></div>
              </div>
              <details open={Boolean(form[`${prefix}_email`])}>
                <summary className="cursor-pointer list-none text-fs-12 font-semibold text-[var(--accent)]">+ Add email (optional)</summary>
                <input type="email" value={form[`${prefix}_email`]} onChange={e => setForm(p => ({ ...p, [`${prefix}_email`]: e.target.value }))} className={`${FIELD} mt-2`} placeholder="email@example.com" aria-label={`${person}'s email`} />
              </details>

            </div>

            {canSummarise && editing && (
              <button type="button" onClick={() => setEditing(false)} className={`${SMALL_BUTTON} w-full justify-center`}><Check className="size-4 text-emerald-600" /> Done</button>
            )}
          </>
        )}
      </section>
    );
  };

  // ── Payment strategy ──────────────────────────────────────────────
  const rates = useMobileMoneyFeeRates();
  const provider = detectPawaPayProvider(form.momo_phone);
  const gateway = provider === 'ORANGE_MONEY_CMR' && !rates.pawapay_orange_enabled ? 'payunit' : 'pawapay';
  const estimate = estimateMobileMoneyFee(selectedQuote?.price, gateway, { provider, rates });
  const STEPS = ['Pickup', 'Delivery', 'Package', 'Courier & payment', 'Done'];
  const patchStop = (index,patch) => setForm(prev=>({...prev,extra_stops:prev.extra_stops.map((x,i)=>index===i ? {...x,...patch} : x)}));
  const packageSummary = [WEIGHT_TIERS.find(o => o.value === form.weight_tier)?.label, form.description.trim(), form.scheduled ? form.scheduled_date.replace('T', ' ') : 'As soon as possible'].filter(Boolean).join(' \u00b7 ');
  const errorNote = error ? (
    <div role="alert" className="flex items-start gap-3 rounded-2xl border border-rose-500/25 bg-rose-500/5 p-3.5">
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-rose-500" />
      <p className="flex-1 text-fs-13 text-rose-600">{paymentMessage(error)}</p>
      <button type="button" onClick={() => setError('')} aria-label="Dismiss" className="shrink-0 rounded-lg p-1 text-rose-400 hover:bg-rose-500/10"><X className="size-4" /></button>
    </div>
  ) : null;

  return (
    <div className="min-h-screen bg-[var(--bg-secondary)] pb-32 pt-4 sm:pt-6">
      <div ref={formTopRef} className="mx-auto w-full max-w-[720px] scroll-mt-24 space-y-4 px-3 sm:px-4">
        {/* Header with quick links */}
        <header className="flex items-center gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent)] text-white"><Truck className="size-5" /></span>
          <div className="min-w-0 flex-1">
            <h1 className="text-fs-18 font-bold leading-tight">Package delivery</h1>
            <p className="text-fs-12 text-[var(--text-secondary)]">Door-to-door courier service</p>
          </div>
          <Link href="/delivery/track" className={`${SMALL_BUTTON} shrink-0`}><Search className="size-4 text-[var(--accent)]" /> Track</Link>
        </header>

        {step === 1 && <div className="space-y-5">
            <div role="radiogroup" aria-label="What do you want to do?" className="grid grid-cols-2 gap-1 rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)] p-1">
              {[['send', 'Send a package', Send], ['request_pickup', 'Request a pickup', ArrowDownToLine]].map(([value, label, Icon]) => (
                <button key={value} type="button" role="radio" aria-checked={direction === value} onClick={() => { if (direction !== value) reverseTrip(); }}
                  className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl text-fs-13 font-semibold transition-colors ${direction === value ? 'bg-[var(--bg-primary)] text-[var(--accent)] shadow-sm' : 'text-[var(--text-secondary)]'}`}>
                  <Icon className="size-4" /> {label}
                </button>
              ))}
            </div>
            <p className="-mt-2 text-fs-12 text-[var(--text-secondary)]">
              {direction === 'send' ? 'A rider collects from you and delivers to someone.' : 'A rider collects from someone and brings it to you.'}
            </p>

        </div>}

        {step < 5 && (
          <DeliveryRoute form={form} account={user?._id} estimate={step <= 3}
            restore={stops => {
              editedStop.current = {pickup:true,dropoff:true};
              setForm(prev => ({...prev,...stops,pickup_address_id:'',dropoff_address_id:'',
                [direction === 'send' ? 'dropoff_name':'pickup_name']:'',
                [direction === 'send' ? 'dropoff_phone':'pickup_phone']:'',
                [direction === 'send' ? 'dropoff_email':'pickup_email']:''}));
              goToStep(1);
              setEditingOtherBox(true);
            }} disabled={loading} reverse={reverseTrip}
            edit={next => {
              goToStep(next);
              const mine = (next === 1) === (direction === 'send');
              if (mine) setEditingMyBox(true);
              else setEditingOtherBox(true);
            }} />
        )}
        <div className="flex items-center gap-3" aria-live="polite">
          <span className="flex gap-1" aria-hidden="true">
            {[1, 2, 3].map(n => <span key={n} className={'h-1.5 w-6 rounded-full ' + (n <= Math.max(1, step - 1) ? 'bg-[var(--accent)]' : 'bg-[var(--glass-border)]')} />)}
          </span>
          <h2 className="text-fs-14 font-semibold">{step < 5 ? 'Step ' + Math.max(1,step-1) + ' of 3 · ' : ''}{STEPS[step-1]}</h2>
        </div>
        {step === 4 && <button type="button" disabled={loading} onClick={() => goToStep(3)}
          className="flex w-full items-center gap-3 rounded-2xl bg-[var(--bg-primary)] p-4 text-left text-fs-13">
          <Package className="size-5 shrink-0 text-[var(--accent)]" /><span className="min-w-0 flex-1 break-words">{packageSummary}</span><Pencil className="size-4" />Edit
        </button>}

        {/* Steps 1-3: one set of details at a time */}
        {step <= 3 && (
          <div className="space-y-6">
            {step === 1 && renderAddressBox('pickup', direction === 'send')}
            {step === 2 && renderAddressBox('dropoff', direction === 'request_pickup')}

            {step === 3 && <section aria-label="Package" className={CARD}>
              {<div className="space-y-3">
                <h3 className="font-semibold">Additional drop-offs</h3>
                <p className={HINT}>These stops come before the final destination. Each leg is priced separately and paid together.</p>
                {form.extra_stops.map((s,i)=><div key={s.key} className="space-y-2 rounded-2xl border border-[var(--glass-border)] p-3">
                  <div className="flex justify-between"><strong>Stop {i+1}</strong>
                    <button type="button" onClick={()=>setForm(p=>({...p,extra_stops:p.extra_stops.filter((_,j)=>j!==i)}))}>Remove</button>
                  </div>
                  <AddressField label={'Stop '+(i+1)} value={s} onChange={v=>patchStop(i,v)} />
                  <input className={FIELD} aria-label={'Recipient '+(i+1)} placeholder="Recipient name" value={s.contact||''} onChange={e=>patchStop(i,{contact:e.target.value})} />
                  <input className={FIELD} type="tel" aria-label={'Stop phone '+(i+1)} placeholder="Phone" value={s.phone||''} onChange={e=>patchStop(i,{phone:e.target.value})} />
                </div>)}
                {form.extra_stops.length<2 && <button type="button" className={SMALL_BUTTON} onClick={()=>{const key=Date.now();setForm(p=>({...p,extra_stops:[...p.extra_stops,{key}]}));}}>+ Add drop-off</button>}
              </div>}
              <label className="flex items-start gap-3 text-fs-13">
                <input type="checkbox" className="size-5 shrink-0" checked={form.require_pickup_pin} onChange={e=>setForm(p=>({...p,require_pickup_pin:e.target.checked}))} />
                Require a pickup PIN. After payment, open tracking and give the code to the person handing over the parcel.
              </label>
              <div>
                <label className={LABEL} htmlFor="vehicle-choice">Preferred vehicle</label>
                <select id="vehicle-choice" className={FIELD} value={form.preferred_vehicle} onChange={e => setForm(p => ({...p, preferred_vehicle:e.target.value}))}>
                  <option value="">Best available</option>
                  <option value="motorcycle">Motorbike</option>
                  <option value="car">Car</option>
                  <option value="van">Van</option>
                  <option value="truck">Truck</option>
                </select>
                <p className={HINT}>Your courier may send another vehicle depending on availability.</p>
              </div>
              <Chips label="Compare couriers by" options={[{value:'price',label:'Lowest price'},{value:'fast',label:'Fastest estimate'}]} value={form.priority} onChange={priority => setForm(p => ({...p,priority}))} />
              <div>
                <label className={LABEL} htmlFor="pkg-weight">Weight</label>
                <select id="pkg-weight" value={form.weight_tier} onChange={e => setForm(p => ({ ...p, weight_tier: e.target.value }))} className={FIELD}>
                  {WEIGHT_TIERS.map(w => <option key={w.value} value={w.value}>{w.label}</option>)}
                </select>
              </div>
              <div>
                <label className={LABEL} htmlFor="pkg-desc">Description <span className="font-normal text-[var(--text-secondary)]">(optional)</span></label>
                <textarea id="pkg-desc" rows={2} value={form.description} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} className={`${FIELD} resize-none py-3`} placeholder="e.g. Shoes" />
              </div>
              <label className="flex cursor-pointer items-start gap-3 rounded-2xl bg-[var(--bg-secondary)] p-3.5">
                <input type="checkbox" checked={form.prohibited_confirmed} onChange={e => setForm(p => ({ ...p, prohibited_confirmed: e.target.checked }))} className="mt-0.5 size-5 shrink-0 accent-[var(--accent)]" />
                <span className="min-w-0 flex-1 text-fs-13 leading-snug text-[var(--text-primary)]">No prohibited items inside (weapons, drugs, dangerous or illegal goods).</span>
              </label>
              <div className="space-y-5 border-t border-[var(--glass-border)] pt-5">
                <h3 className={LABEL}>Pickup time</h3>
                <Chips label="When" options={[{ value: 'now', label: 'As soon as possible' }, { value: 'later', label: 'Schedule' }]} value={form.scheduled ? 'later' : 'now'}
                  onChange={(v) => setForm(p => ({ ...p, scheduled: v === 'later' }))} />
                {(form.scheduled || error?.includes('not currently available')) && (
                  <label className={`${LABEL} relative block`}>
                    <span className="sr-only">Pickup date and time</span>
                    <input type="datetime-local" value={form.scheduled_date} onChange={e => setForm(p => ({ ...p, scheduled_date: e.target.value }))}
                      min={minPickupDateTime()} className={`${FIELD} appearance-none`} style={form.scheduled_date ? undefined : { color: 'transparent' }} />
                    {/* iOS Safari / Android WebView draw an empty datetime field as a blank box: show our own prompt */}
                    {!form.scheduled_date && (
                      <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center gap-2 text-fs-13 text-[var(--text-secondary)]">
                        <Clock className="size-4 text-[var(--accent)]" /> Tap to choose the date and time
                      </span>
                    )}
                  </label>
                )}
              </div>
            </section>}

            {errorNote}

            <div className="flex flex-col-reverse gap-3 sm:flex-row">
            <button type="button" hidden={step === 1} disabled={step === 1} onClick={() => goToStep(step - 1)} className={`${SMALL_BUTTON} min-h-12 justify-center`}>Back</button>
            <button type="button" onClick={handleContinue} disabled={loading}
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] text-fs-14 font-semibold text-white disabled:opacity-50">
              {loading ? <Loader2 className="size-4 animate-spin" /> : null} {step === 3 ? "Compare couriers" : step === 1 && missingStop(form, "dropoff").length ? "Choose destination" : "Continue"} <ChevronRight className="size-4" />
            </button>
            </div>
            {user && <Link href="/delivery/history" className="block text-center text-fs-12 font-semibold text-[var(--accent)]">My deliveries</Link>}
          </div>
        )}

        {/* Step 4: courier and payment */}
        {step === 4 && (
          <div className="space-y-6">
            <section aria-labelledby="courier-title" className={CARD}>
              <p id="courier-title" className="text-fs-13 text-[var(--text-secondary)]">{loading ? 'Finding couriers for your trip...' : `${quotes.length} courier${quotes.length === 1 ? '' : 's'} available for this trip`}</p>
              {loading && <p role="status" className={HINT}>Loading quotes...</p>}
              {!loading && !quotes.length && <button type="button" className={SMALL_BUTTON} onClick={() => handleGetQuote(true)}>Retry quotes</button>}
              <div role="radiogroup" aria-labelledby="courier-title" className="space-y-2">
                {quotes.length > 1 && <div className="mb-3 flex gap-2">
                  {[['price','Lowest price'],['fast','Fastest']].map(([id,label]) => (
                    <button type="button" key={id} aria-pressed={sortMode === id} onClick={() => setSortMode(id)}
                      className="rounded-full bg-[var(--bg-secondary)] px-4 py-2 text-fs-12 font-semibold aria-pressed:bg-[var(--accent)] aria-pressed:text-white">{label}</button>
                  ))}
                </div>}
                {sortQuotes(quotes, sortMode).map(q => (
                  <Choice key={q.provider_id} selected={selectedQuote?.provider_id === q.provider_id} onClick={() => setSelectedQuote(q)}
                    leading={q.provider_logo ? <img src={q.provider_logo} className="size-10 rounded-xl object-cover" alt="" /> : null}
                    icon={Truck} title={q.provider_name}
                    sub={[Number.isFinite(q.distance_km) && (q.approx ? 'About ' : '') + q.distance_km.toFixed(1) + ' km', Number.isFinite(Number(q.estimated_delivery_minutes)) && Number(q.estimated_delivery_minutes) >= 1 && Number(q.estimated_delivery_minutes) <= 600 && `~${q.estimated_delivery_minutes} min`, q.provider_rating > 0 && `★ ${q.provider_rating.toFixed(1)}`].filter(Boolean).join(' · ') || 'Delivery partner'}
                    right={<span className="shrink-0 text-fs-14 font-bold tabular-nums">{q.price?.toLocaleString()} <span className="text-fs-11 font-semibold text-[var(--text-secondary)]">XAF</span></span>} />
                ))}
              </div>
              <div className="space-y-5 border-t border-[var(--glass-border)] pt-5">
                <h3 id="pay-title" className={LABEL}>Payment</h3>
                <div className="flex items-center gap-3">
                  <Smartphone className="size-6 text-[var(--accent)]" />
                  <div><p className="text-fs-15 font-semibold">Mobile Money</p>
                    <p className={HINT}>MTN MoMo or Orange Money · Approve the prompt on your phone.</p></div>
                </div>
                  <div className="space-y-5 rounded-2xl bg-[var(--bg-secondary)] p-4">
                    <div><label className={LABEL} htmlFor="momo-phone">Mobile Money number</label>
                      <div className="relative"><input id="momo-phone" type="tel" inputMode="tel" value={form.momo_phone} onChange={e => setForm(prev => ({ ...prev, momo_phone: e.target.value }))} placeholder="6XX XXX XXX" className={`${FIELD} pr-14 tabular-nums`} /><NetworkLogo phone={form.momo_phone} /></div></div>
                    {selectedQuote && <dl className="space-y-2 text-fs-13 tabular-nums">
                      <div className="flex justify-between"><dt>Courier</dt><dd>{estimate.netAmount.toLocaleString()} XAF</dd></div>
                      <div className="flex justify-between"><dt>Estimated MoMo fee</dt><dd>{estimate.fee.toLocaleString()} XAF</dd></div>
                      <div className="flex justify-between border-t border-[var(--glass-border)] pt-3 font-bold"><dt>Estimated total</dt><dd>{estimate.grossAmount.toLocaleString()} XAF</dd></div>
                    </dl>}
                  </div>
              </div>
            </section>

            {errorNote}

            <div className="flex flex-col-reverse gap-3 sm:grid sm:grid-cols-[1fr_2fr]">
              <button type="button" disabled={loading} onClick={() => goToStep(3)} className="min-h-12 rounded-2xl border border-[var(--glass-border)] text-fs-14 font-semibold">Back</button>
              <button type="button" onClick={handleBook} disabled={loading || !selectedQuote}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] text-fs-14 font-semibold text-white disabled:opacity-50">
                {loading ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />} {user ? 'Confirm & pay with MoMo' : 'Sign in to pay'}
              </button>
            </div>
          </div>
        )}

        {/* Step 5: booked, or waiting for Mobile Money approval */}
        {step === 5 && success && (
          <div className="space-y-6">
            {pendingPayment && !pendingPayment.timedOut && (
              <section aria-labelledby="done-title" className={`${CARD} text-center`}>
                <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-amber-500 text-white"><Loader2 className="size-7 animate-spin" /></span>
                <h2 id="done-title" className="text-fs-16 font-semibold">Approve the payment on your phone</h2>
                <p className="text-fs-13 text-[var(--text-secondary)]">A Mobile Money prompt was sent. Enter your PIN to confirm.</p>
                <p className="text-fs-22 font-bold tabular-nums text-amber-600">{(pendingPayment.gross_amount || success.price)?.toLocaleString()} XAF</p>
                {pendingPayment.collection_fee > 0 && <p className="text-fs-11 text-[var(--text-secondary)]">Includes {pendingPayment.collection_fee?.toLocaleString()} XAF Mobile Money fee</p>}
              </section>
            )}
            {pendingPayment?.timedOut && (
              <section aria-labelledby="done-title" className={`${CARD} text-center`}>
                <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-rose-500 text-white"><AlertCircle className="size-7" /></span>
                <h2 id="done-title" className="text-fs-16 font-semibold">{pendingPayment.cancelled ? 'Delivery cancelled' : 'Payment not confirmed yet'}</h2>
                <p className="text-fs-13 text-[var(--text-secondary)]">{pendingPayment.cancelled ? 'Payment received after cancellation. Check your refund status with support.' : 'Your payment may still go through. Check its status before starting another booking.'}</p>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => router.push(`/delivery/track?code=${success.tracking_code}`)} className="min-h-12 rounded-2xl bg-[var(--accent)] text-fs-14 font-semibold text-white">Track</button>
                  <button type="button" onClick={() => { setPendingPayment({ ...pendingPayment, timedOut: false }); startPaymentPolling(pendingPayment.gateway, pendingPayment.reference, success.tracking_code); }} className="min-h-12 rounded-2xl border border-[var(--glass-border)] text-fs-14 font-semibold">Check again</button>
                </div>
              </section>
            )}
            {!pendingPayment && (
              <section aria-labelledby="done-title" className={`${CARD} text-center`}>
                <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-emerald-600 text-white"><CheckCircle2 className="size-7" /></span>
                <h2 id="done-title" className="text-fs-16 font-semibold">Payment confirmed</h2>
                <p className="text-fs-13 text-[var(--text-secondary)]">{(success.gross_amount || success.price)?.toLocaleString()} XAF paid · your delivery is booked</p>
                <div className="rounded-2xl bg-[var(--bg-secondary)] p-3.5">
                  <p className="text-fs-11 text-[var(--text-secondary)]">Tracking code</p>
                  <p className="font-mono text-fs-18 font-bold tracking-wider text-[var(--accent)]">{success.tracking_code}</p>
                </div>
              </section>
            )}
            <div className="grid grid-cols-2 gap-2 text-fs-13">
              <div className="rounded-2xl border border-[var(--glass-border)] p-3.5"><p className="text-fs-11 text-[var(--text-secondary)]">{pendingPayment && !pendingPayment.cancelled ? 'Amount due' : 'Amount paid'}</p><p className="mt-0.5 text-fs-16 font-bold tabular-nums">{(success.gross_amount || success.price)?.toLocaleString()} XAF</p></div>
              <div className="rounded-2xl border border-[var(--glass-border)] p-3.5"><p className="text-fs-11 text-[var(--text-secondary)]">Payment</p>
                <span className={`mt-1 inline-block rounded-full px-2.5 py-0.5 text-fs-12 font-semibold ${success.payment_status === 'paid' ? 'bg-emerald-500/15 text-emerald-700' : 'bg-amber-500/15 text-amber-700'}`}>{pendingPayment?.cancelled ? 'Under review' : success.payment_status === 'paid' ? 'Paid' : 'Pending'}</span></div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => router.push(`/delivery/track?code=${success.tracking_code}`)} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] text-fs-14 font-semibold text-white"><Package className="size-4" /> Track it</button>
              <button type="button" disabled={Boolean(pendingPayment && !pendingPayment.cancelled)} onClick={() => { attempt.current = null; goToStep(1); setSuccess(null); setPendingPayment(null); if (paymentPollRef.current) clearInterval(paymentPollRef.current); paymentPollRef.current = null; setQuotes([]); setSelectedQuote(null); }} className="min-h-12 rounded-2xl border border-[var(--glass-border)] text-fs-14 font-semibold">Book another</button>
            </div>
          </div>
        )}
        <WhatsAppSupport inline />
      </div>
    </div>
  );
}
