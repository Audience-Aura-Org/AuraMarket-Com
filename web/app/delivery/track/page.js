'use client';

import { useState, useEffect, Suspense, useRef, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import api from '@/services/api';
import { useFeatureFlag } from '@/lib/featureFlags';
import LiveRiderCard from '@/components/delivery/LiveRiderCard';
import ArrivalCard from '@/components/delivery/ArrivalCard';
import PayNow from '@/components/delivery/PayNow';
import { Notice, PlainList, PlainRow, PlainSection, PrimaryButton, QuietButton, StatusDot } from '@/components/plain';
import {
  Package, Clock, CheckCircle2, XCircle, Truck, AlertTriangle,
  Search, Loader2, Send, Copy, Check,
  ArrowLeft, Navigation, Phone, Shield, ChevronDown,
  ArrowDownToLine, Share2, History, X,
} from 'lucide-react';
import Link from 'next/link';

const STATUS_FLOW = ['pending', 'assigned', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered'];
const STATUS_META = {
  pending:          { tone: 'amber', color: 'text-amber-600',   bg: 'bg-amber-500/10',   dot: 'bg-amber-500',   border: 'border-amber-500/20',   icon: Clock,         label: 'Pending',          sub: 'Awaiting courier assignment' },
  assigned:         { tone: 'blue', color: 'text-blue-600',    bg: 'bg-blue-500/10',    dot: 'bg-blue-500',    border: 'border-blue-500/20',    icon: Truck,         label: 'Assigned',         sub: 'Courier assigned to pickup' },
  picked_up:        { tone: 'blue', color: 'text-indigo-600',  bg: 'bg-indigo-500/10',  dot: 'bg-indigo-500',  border: 'border-indigo-500/20',  icon: Package,       label: 'Picked Up',        sub: 'Package collected from sender' },
  in_transit:       { tone: 'blue', color: 'text-blue-600',    bg: 'bg-blue-500/10',    dot: 'bg-blue-500',    border: 'border-blue-500/20',    icon: Truck,         label: 'In Transit',       sub: 'On the way to destination' },
  out_for_delivery: { tone: 'blue', color: 'text-violet-600',  bg: 'bg-violet-500/10',  dot: 'bg-violet-500',  border: 'border-violet-500/20',  icon: Navigation,    label: 'Out for Delivery', sub: 'Courier is near drop-off' },
  delivered:        { tone: 'green', color: 'text-emerald-600', bg: 'bg-emerald-500/10', dot: 'bg-emerald-500', border: 'border-emerald-500/20', icon: CheckCircle2,  label: 'Delivered',        sub: 'Successfully delivered' },
  failed:           { tone: 'red', color: 'text-rose-600',    bg: 'bg-rose-500/10',    dot: 'bg-rose-500',    border: 'border-rose-500/20',    icon: AlertTriangle, label: 'Failed',           sub: 'Delivery attempt failed' },
  cancelled:        { tone: 'gray', color: 'text-gray-600',    bg: 'bg-gray-500/10',    dot: 'bg-gray-500',    border: 'border-gray-500/20',    icon: XCircle,       label: 'Cancelled',        sub: 'Shipment was cancelled' },
};

/* ── Elapsed time helper ──────────────────────────────────────────── */
function timeAgo(date) {
  if (!date) return '';
  const s = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m ago`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h ago`;
}

function elapsed(from, to) {
  if (!from) return '';
  const s = Math.floor(((to ? new Date(to) : new Date()).getTime() - new Date(from).getTime()) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

/* The fresher of two arrival answers (page refresh vs live card). */
const newerArrival = (a, b) => (!b ? a : !a ? b : Date.parse(b.updated_at) > Date.parse(a.updated_at) ? b : a);

/* ── Compact horizontal progress ──────────────────────────────────── */
const PROGRESS_STEPS = [
  { key: 'pending',          icon: Clock,         label: 'Pending' },
  { key: 'assigned',         icon: Truck,         label: 'Assigned' },
  { key: 'picked_up',        icon: Package,       label: 'Picked Up' },
  { key: 'in_transit',       icon: Truck,         label: 'In Transit' },
  { key: 'out_for_delivery', icon: Navigation,    label: 'Out for Delivery' },
  { key: 'delivered',        icon: CheckCircle2,  label: 'Delivered' },
];

function StatusStepper({ status }) {
  const currentIdx = STATUS_FLOW.indexOf(status);
  const isFail = ['failed', 'cancelled'].includes(status);
  // A thin line of dots: filled up to where the delivery is now.
  return (
    <ol aria-label="Progress" className="flex items-center">
      {PROGRESS_STEPS.map((step, i) => {
        const reached = !isFail && i <= currentIdx;
        const isLast = i === PROGRESS_STEPS.length - 1;
        return (
          <li key={step.key} className="flex flex-1 items-center last:flex-none" aria-current={!isFail && i === currentIdx ? 'step' : undefined}>
            <span title={step.label} className={`size-2.5 shrink-0 rounded-full ${reached ? 'bg-[var(--text-primary)]' : 'bg-[var(--glass-border)]'} ${!isFail && i === currentIdx ? 'ring-4 ring-[var(--text-primary)]/10' : ''}`}>
              <span className="sr-only">{step.label}{reached ? ' (done)' : ''}</span>
            </span>
            {!isLast && <span className={`mx-1 h-0.5 flex-1 rounded-full ${!isFail && i < currentIdx ? 'bg-[var(--text-primary)]' : 'bg-[var(--glass-border)]'}`} />}
          </li>
        );
      })}
    </ol>
  );
}

// Codes tracked on this device, newest first, for one-tap tracking next time.
const RECENT_KEY = 'aura-recent-tracking';
const readRecent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]').slice(0, 5); } catch { return []; } };
const saveRecent = (code) => {
  const next = [code, ...readRecent().filter((c) => c !== code)].slice(0, 5);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* private mode */ }
  return next;
};

function formatAddress(addr) {
  if (!addr || typeof addr !== 'object') return { lines: [], phone: null };
  const parts = [addr.landmark, addr.street, addr.quartier, addr.city].filter((v, i, a) => v && a.indexOf(v) === i);
  return { lines: parts.length ? parts : ['—'], phone: addr.phone || null };
}

/* ── Main content ──────────────────────────────────────────────────── */
function TrackContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const codeParam = searchParams.get('code') || '';
  // Secure share links (?t=<token>) from agencies, e.g. sent over WhatsApp.
  const tokenParam = searchParams.get('t') || '';

  const [code, setCode] = useState(codeParam);
  const [shipment, setShipment] = useState(null);
  const [loading, setLoading] = useState(!!codeParam || !!tokenParam);
  const [error, setError] = useState('');
  const [messages, setMessages] = useState([]);
  const [msgInput, setMsgInput] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showTimeline, setShowTimeline] = useState(false);
  // The live card refreshes every few seconds; its arrival is fresher than the page's.
  const [liveArrival, setLiveArrival] = useState(null);
  const msgEnd = useRef(null);
  const liveTracking = useFeatureFlag('live_tracking');
  const [recent, setRecent] = useState([]);
  useEffect(() => { setRecent(readRecent()); }, []);

  const fetchShipment = useCallback(async (tc, background = false) => {
    const clean = String(tc || '').trim().toUpperCase();
    if (!clean) return;
    if (!background) { setLoading(true); setError(''); }
    try {
      const res = await api.get(`/p2p/track/${encodeURIComponent(clean)}`, {skipClientCache:true});
      if (res.data?.success) {
        setShipment(res.data.data.shipment);
        if (!background) {
          setRecent(saveRecent(clean));
          // Keep the code in the address bar: refresh and sharing show the same delivery.
          if (searchParams.get('code') !== clean) router.replace(`/delivery/track?code=${encodeURIComponent(clean)}`, { scroll: false });
        }
      } else if (!background) { setError('Shipment not found'); setShipment(null); }
    } catch (err) { if (!background) { setError(err.response?.data?.message || 'We could not find this code. Check it and try again.'); setShipment(null); } }
    if (!background) setLoading(false);
  }, [router, searchParams]);

  const fetchMsgs = useCallback(async (id) => {
    try {
      const res = await api.get(`/messages/shipment/${id}`);
      if (res.data?.success) setMessages(res.data.data?.messages || []);
    } catch {}
  }, []);

  const sendMsg = async () => {
    if (!msgInput.trim() || !shipment || sendingMsg) return;
    setSendingMsg(true);
    try {
      const res = await api.post(`/messages/shipment/${shipment._id}`, { text: msgInput.trim() });
      if (res.data?.success) {
        setMsgInput('');
        setMessages(prev => [...prev, res.data.data.message]);
        setTimeout(() => msgEnd.current?.scrollIntoView({ behavior: 'smooth' }), 50);
      }
    } catch {}
    setSendingMsg(false);
  };

  const copyCode = () => {
    navigator.clipboard?.writeText(shipment?.tracking_code || '');
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const fetchByToken = useCallback(async (token, background = false) => {
    if (!background) { setLoading(true); setError(''); }
    try {
      const res = await api.get(`/track/${encodeURIComponent(token)}`);
      if (res.data?.success) { setShipment(res.data.data.shipment); if (!background) setCode(res.data.data.shipment?.tracking_code || ''); }
      else if (!background) { setError('This tracking link is not valid.'); setShipment(null); }
    } catch (err) { if (!background) { setError(err.response?.data?.message || 'This tracking link is not valid.'); setShipment(null); } }
    if (!background) setLoading(false);
  }, []);

  // Load from the link once per code (a search that updates the URL already loaded it).
  const loadedFor = useRef('');
  useEffect(() => {
    const key = tokenParam ? `t:${tokenParam}` : codeParam ? `c:${codeParam.toUpperCase()}` : '';
    if (!key || loadedFor.current === key || (shipment && !tokenParam && shipment.tracking_code === codeParam.toUpperCase())) return;
    loadedFor.current = key;
    if (tokenParam) fetchByToken(tokenParam);
    else fetchShipment(codeParam);
  }, [tokenParam, codeParam]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (shipment?._id) {
      fetchMsgs(shipment._id);
      // Mark thread as read
      api.patch(`/messages/shipment/${shipment._id}/read`).catch(() => {});
    }
  }, [shipment?._id, fetchMsgs]);
  const activeId = shipment && !['delivered', 'cancelled', 'failed'].includes(shipment.status) ? shipment._id : null;
  const activeCode = shipment?.tracking_code;
  useEffect(() => {
    if (!activeId) return undefined;
    // Link viewers refresh through the link: agency packages are not found by code.
    // Only while the page is visible; coming back to it refreshes at once.
    const refresh = () => { if (tokenParam) fetchByToken(tokenParam, true); else fetchShipment(activeCode, true); fetchMsgs(activeId); };
    const iv = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 20000);
    const onShow = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onShow); };
  }, [activeId, activeCode, tokenParam, fetchShipment, fetchByToken, fetchMsgs]);

  const waiting = shipment?.status === 'assigned' && shipment.has_rider === false;
  const awaitingPayment = Boolean(shipment?.awaiting_payment);
  const scheduled = waiting && new Date(shipment.scheduled_pickup).getTime() > Date.now();
  const m = awaitingPayment ? { ...STATUS_META.pending, label: 'Not paid yet', sub: 'Not sent to the courier yet' } : waiting ? {
    ...STATUS_META.assigned,
    label: scheduled ? 'Pickup scheduled' : 'Waiting for a rider',
    sub: scheduled ? new Date(shipment.scheduled_pickup).toLocaleString() : 'Your courier is arranging pickup',
  } : shipment?.status === 'assigned' && shipment.has_rider ? {
    ...STATUS_META.assigned, label:'Rider confirmed', sub:'Your rider has accepted the pickup',
  } : shipment ? STATUS_META[shipment.status] || STATUS_META.pending : null;
  const isTerminal = shipment && ['delivered', 'cancelled', 'failed'].includes(shipment.status);
  const lastLog = shipment?.shipment_logs?.[shipment.shipment_logs.length - 1];

  const share = async () => {
    const url = tokenParam ? window.location.href : `${window.location.origin}/delivery/track?code=${encodeURIComponent(shipment.tracking_code)}`;
    try {
      if (navigator.share) await navigator.share({ title: `Delivery ${shipment.tracking_code}`, url });
      else { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    } catch { /* closed the share sheet */ }
  };
  const pickup = shipment ? formatAddress(shipment.pickup_address) : { lines: [], phone: null };
  const drop = shipment ? formatAddress(shipment.delivery_address) : { lines: [], phone: null };
  // A masked number ("6•• ••• 654") cannot be dialled: drop the call buttons in the public view.
  if (shipment?.redacted) { pickup.phone = null; drop.phone = null; }
  const senderObj = shipment?.booked_by || shipment?.guest_booker;
  const recipientObj = shipment?.other_party;
  const pkg = shipment?.package_details;
  const noteBlock = shipment?.delivery_description || null;

  const contact = (person) => person?.phone && (shipment.redacted
    ? <span className="inline-flex items-center gap-1.5 tabular-nums"><Phone className="size-3.5" />{person.phone}</span>
    : <a href={`tel:${person.phone}`} className="inline-flex min-h-11 items-center gap-1.5 font-medium text-[var(--text-primary)] underline underline-offset-4"><Phone className="size-3.5" />{person.phone}</a>);

  return (
    <div className="min-h-screen bg-[var(--bg-primary)] pb-32 text-[var(--text-primary)]">
      {/* Sticks under the app's top bar. Plain background: no blur on phones. */}
      <div className="sticky top-[var(--top-nav-height,calc(56px+env(safe-area-inset-top,0px)))] z-30 border-b border-[var(--glass-border)] bg-[var(--bg-primary)] md:top-[var(--top-nav-height-lg,calc(60px+env(safe-area-inset-top,0px)))]">
        <div className="mx-auto max-w-[640px] space-y-2 px-4 py-3">
          <div className="flex items-center gap-2">
            <Link href="/delivery" aria-label="Back to deliveries" className="-ml-2 grid size-11 shrink-0 place-items-center rounded-full hover:bg-[var(--bg-secondary)]">
              <ArrowLeft className="size-5" />
            </Link>
            <h1 className="flex-1 text-fs-20 font-semibold tracking-tight">Track a delivery</h1>
          </div>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); fetchShipment(code); }}>
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" aria-hidden="true" />
              <input
                value={code}
                onChange={e => setCode(e.target.value.toUpperCase())}
                aria-label="Tracking code"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                inputMode="text"
                className="min-h-11 w-full rounded-full border border-[var(--glass-border)] bg-[var(--bg-secondary)] py-2.5 pl-10 pr-4 font-mono text-fs-16 font-semibold outline-none placeholder:font-sans placeholder:text-fs-13 placeholder:font-normal placeholder:text-[var(--text-secondary)] focus:ring-2 focus:ring-[var(--text-primary)]/15 md:text-sm"
                placeholder="Tracking code, e.g. AURA-K7Q2M9XP"
              />
            </div>
            <button type="submit" disabled={loading || !code.trim()}
              className="flex min-h-11 shrink-0 items-center gap-2 rounded-full bg-[var(--text-primary)] px-5 text-fs-13 font-semibold text-[var(--bg-primary)] transition active:scale-95 disabled:opacity-40">
              {loading ? <Loader2 className="size-4 animate-spin" /> : 'Track'}
            </button>
          </form>
        </div>
      </div>

      <div className="mx-auto max-w-[640px] px-4 pt-5">
        {error && <Notice tone="error" className="flex items-center gap-3"><AlertTriangle className="size-4 shrink-0" />{error}</Notice>}

        {/* Empty state */}
        {!shipment && !loading && (
          <div className="space-y-6 py-12 text-center">
            {!error && (
              <div>
                <Package className="mx-auto mb-3 size-8 text-[var(--text-secondary)] opacity-60" />
                <p className="mb-1 text-fs-16 font-semibold">Enter your tracking code</p>
                <p className="text-fs-13 text-[var(--text-secondary)]">It starts with AURA- and is in your order, your WhatsApp or SMS message, or the agency&apos;s receipt.</p>
              </div>
            )}
            {recent.length > 0 && (
              <div className="text-left">
                <p className="mb-2 flex items-center gap-1.5 text-fs-12 font-medium text-[var(--text-secondary)]"><History className="size-4" /> Tracked on this device</p>
                <div className="flex flex-wrap gap-2">
                  {recent.map((c) => (
                    <button key={c} type="button" onClick={() => { setCode(c); fetchShipment(c); }}
                      className="min-h-11 rounded-full border border-[var(--glass-border)] bg-[var(--bg-secondary)] px-4 font-mono text-fs-12 font-semibold">{c}</button>
                  ))}
                  <button type="button" aria-label="Clear this list" onClick={() => { try { localStorage.removeItem(RECENT_KEY); } catch { /* ignore */ } setRecent([]); }}
                    className="grid size-11 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"><X className="size-4" /></button>
                </div>
              </div>
            )}
            <Link href="/delivery/history" className="inline-flex min-h-11 items-center text-fs-13 font-medium underline underline-offset-4">See all my deliveries</Link>
          </div>
        )}

        {loading && !shipment && (
          <div className="flex flex-col items-center gap-3 py-24">
            <Loader2 className="size-6 animate-spin text-[var(--text-secondary)]" />
            <p className="text-fs-12 text-[var(--text-secondary)]">Looking up shipment…</p>
          </div>
        )}

        {/* ── Shipment ─────────────────────────────────────────────── */}
        {shipment && m && (
          <div>
            {/* Arrival time first: up to date from the server, live once a rider is on the way */}
            <ArrivalCard awaitingPayment={awaitingPayment} arrival={newerArrival(shipment.arrival, liveArrival?.code === shipment.tracking_code ? liveArrival.value : null)} />
            {/* The booker can still pay: a new Mobile Money prompt, or cash on delivery */}
            {shipment.can_pay && <PayNow shipment={shipment} onPaid={() => fetchShipment(shipment.tracking_code, true)} />}

            {/* Where it is now */}
            <PlainSection>
              <div className="flex items-start gap-3">
                <StatusDot tone={m.tone} className={`mt-2 ${waiting && !scheduled ? 'motion-safe:animate-pulse' : ''}`} />
                <div className="min-w-0 flex-1">
                  <p className="text-fs-17 font-semibold leading-tight">{m.label}</p>
                  <p className="text-fs-13 text-[var(--text-secondary)]">{m.sub}{lastLog?.timestamp ? ` · updated ${timeAgo(lastLog.timestamp)}` : ''}</p>
                </div>
                <button type="button" onClick={share} aria-label="Share this tracking page" className="grid size-11 shrink-0 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]">
                  <Share2 className="size-4" />
                </button>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 pl-5">
                <button type="button" onClick={copyCode} aria-label="Copy tracking code" className="inline-flex min-h-11 items-center gap-1.5 font-mono text-fs-14 font-semibold">
                  {shipment.tracking_code}
                  {copied ? <Check className="size-4 text-emerald-600" /> : <Copy className="size-4 text-[var(--text-secondary)]" />}
                </button>
                <span className="text-fs-12 text-[var(--text-secondary)]">
                  Created {new Date(shipment.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                </span>
              </div>
              <div className="mt-4"><StatusStepper status={shipment.status} /></div>
            </PlainSection>

            {shipment.pickup_pin && (
              <section className="mt-5 rounded-2xl bg-emerald-500/10 p-4">
                <h3 className="font-semibold">Pickup PIN</h3>
                <p className="my-2 text-2xl font-bold tracking-widest">{shipment.pickup_pin}</p>
                <p className="text-fs-12">Share with the rider only when handing over the parcel. Never share a Mobile Money PIN.</p>
              </section>
            )}

            {shipment.extra_stops?.length > 0 && (
              <PlainSection label="Stops" labelId="track-stops">
                <PlainList>
                  {shipment.extra_stops.map((s, i) => (
                    <PlainRow key={s._id || i} leading={<StatusDot tone={s.completed_at ? 'green' : 'gray'} />} title={[`Stop ${i + 1}`, s.place_name || s.quartier].filter(Boolean).join(' · ')} value={s.completed_at ? 'Delivered' : 'Pending'} />
                  ))}
                </PlainList>
              </PlainSection>
            )}

            {liveTracking && !isTerminal && (tokenParam || !shipment.redacted) && (
              <LiveRiderCard token={tokenParam || null} code={shipment.tracking_code} destination={shipment.delivery_address?.location}
                onArrival={(value) => setLiveArrival({ code: shipment.tracking_code, value })} />
            )}

            <PlainSection label="Details" labelId="track-details">
              <PlainList>
                <PlainRow title="Price" value={`${(shipment.price ?? 0).toLocaleString()} XAF`} />
                <PlainRow title="Carrier" value={shipment.logistics_id?.company_name || '—'} />
                <PlainRow title="Payment" value={<span className={shipment.payment_status === 'paid' ? 'text-emerald-600' : 'text-amber-600'}>{shipment.payment_status === 'paid' ? 'Paid' : shipment.payment_method === 'cash_on_delivery' ? `Cash at drop-off` : 'Not paid yet'}</span>} />
              </PlainList>
            </PlainSection>

            <PlainSection label="Route" labelId="track-route">
              <ol className="relative space-y-4">
                <span aria-hidden="true" className="absolute left-[5px] top-3 h-[calc(100%-1.5rem)] border-l-2 border-dotted border-[var(--glass-border)]" />
                <li className="relative flex gap-3">
                  <span className="relative z-[1] mt-1.5 size-3 shrink-0 rounded-full bg-[var(--text-primary)]" aria-hidden="true" />
                  <div className="min-w-0 text-fs-14">
                    <p className="text-fs-12 text-[var(--text-secondary)]">Pickup</p>
                    <p className="font-medium">{pickup.lines.join(', ')}</p>
                    {pickup.phone && <a href={`tel:${pickup.phone}`} className="inline-flex min-h-11 items-center gap-1.5 text-fs-13 font-medium underline underline-offset-4"><Phone className="size-3.5" />{pickup.phone}</a>}
                  </div>
                </li>
                <li className="relative flex gap-3">
                  <span className="relative z-[1] mt-1.5 size-3 shrink-0 rounded-full border-[3px] border-[var(--text-primary)] bg-[var(--bg-primary)]" aria-hidden="true" />
                  <div className="min-w-0 text-fs-14">
                    <p className="text-fs-12 text-[var(--text-secondary)]">Delivery</p>
                    <p className="font-medium">{drop.lines.join(', ')}</p>
                    {drop.phone && <a href={`tel:${drop.phone}`} className="inline-flex min-h-11 items-center gap-1.5 text-fs-13 font-medium underline underline-offset-4"><Phone className="size-3.5" />{drop.phone}</a>}
                  </div>
                </li>
              </ol>
              {shipment.redacted && <Notice className="mt-4">Contact details are partly hidden. Sign in as the sender or recipient to see them in full.</Notice>}
            </PlainSection>

            <PlainSection label="People" labelId="track-people">
              <PlainList>
                <PlainRow leading={<Send className="size-4 text-[var(--text-secondary)]" />} title={senderObj?.name || '—'} sub="Sender">
                  {(senderObj?.phone || senderObj?.email) && <span className="text-fs-12 text-[var(--text-secondary)]">{contact(senderObj)}{senderObj?.email && <span className="block break-all">{senderObj.email}</span>}</span>}
                </PlainRow>
                <PlainRow leading={<ArrowDownToLine className="size-4 text-[var(--text-secondary)]" />} title={recipientObj?.name || '—'} sub="Recipient">
                  {(recipientObj?.phone || recipientObj?.email) && <span className="text-fs-12 text-[var(--text-secondary)]">{contact(recipientObj)}{recipientObj?.email && <span className="block break-all">{recipientObj.email}</span>}</span>}
                </PlainRow>
              </PlainList>
            </PlainSection>

            {noteBlock && (
              <PlainSection label="Delivery notes" labelId="track-notes">
                <p className="text-fs-14 leading-relaxed">{noteBlock}</p>
              </PlainSection>
            )}

            {pkg && (
              <PlainSection label="Package" labelId="track-package">
                <PlainList>
                  {pkg.category && <PlainRow title="Category" value={<span className="capitalize">{pkg.category}</span>} />}
                  {pkg.weight_tier && <PlainRow title="Size" value={<span className="capitalize">{pkg.weight_tier.replace('_', ' ')}</span>} />}
                  {pkg.declared_value > 0 && <PlainRow title="Declared value" value={`${pkg.declared_value.toLocaleString()} XAF`} />}
                </PlainList>
                {pkg.description && <p className="mt-2 text-fs-13 leading-relaxed text-[var(--text-secondary)]">{pkg.description}</p>}
              </PlainSection>
            )}

            {/* Messages need a signed-in sender or recipient; link holders only see progress. */}
            {!shipment.redacted && (
              <PlainSection label={`Messages${messages.length > 0 ? ` (${messages.length})` : ''}`} labelId="track-messages">
                <div className="max-h-[300px] space-y-2 overflow-y-auto py-1">
                  {messages.length === 0 ? (
                    <p className="py-6 text-center text-fs-13 text-[var(--text-secondary)]">No messages yet. Start the conversation below.</p>
                  ) : messages.map((msg, i) => {
                    const isMe = msg.sender_role === 'shipper';
                    return (
                      <div key={msg._id || i} className={`flex ${isMe ? 'justify-end' : 'justify-start'}`}>
                        <div className={`max-w-[80%] rounded-2xl px-3.5 py-2 ${isMe ? 'rounded-br-md bg-[var(--text-primary)] text-[var(--bg-primary)]' : 'rounded-bl-md bg-[var(--bg-secondary)]'}`}>
                          <p className={`mb-0.5 text-fs-11 ${isMe ? 'opacity-70' : 'text-[var(--text-secondary)]'}`}>
                            {msg.sender_name || msg.sender_role} · {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </p>
                          <p className="break-words text-fs-13 leading-relaxed">{msg.text}</p>
                        </div>
                      </div>
                    );
                  })}
                  <div ref={msgEnd} />
                </div>
                <form onSubmit={e => { e.preventDefault(); sendMsg(); }} className="mt-2 flex items-center gap-2">
                  <input value={msgInput} onChange={e => setMsgInput(e.target.value)} placeholder="Type a message…" aria-label="Message"
                    className="min-h-11 flex-1 rounded-full border border-[var(--glass-border)] bg-[var(--bg-secondary)] px-4 text-fs-14 outline-none placeholder:text-[var(--text-secondary)] focus:ring-2 focus:ring-[var(--text-primary)]/15" />
                  <button type="submit" disabled={!msgInput.trim() || sendingMsg} aria-label="Send message"
                    className="grid size-11 shrink-0 place-items-center rounded-full bg-[var(--text-primary)] text-[var(--bg-primary)] transition active:scale-95 disabled:opacity-30">
                    {sendingMsg ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                  </button>
                </form>
              </PlainSection>
            )}

            {shipment.shipment_logs?.length > 0 && (
              <PlainSection>
                <button type="button" onClick={() => setShowTimeline(!showTimeline)} aria-expanded={showTimeline} className="flex min-h-11 w-full items-center gap-2 text-left">
                  <span className="flex-1 text-fs-12 font-medium text-[var(--text-secondary)]">History ({shipment.shipment_logs.length} events)</span>
                  <ChevronDown className={`size-4 text-[var(--text-secondary)] transition-transform ${showTimeline ? 'rotate-180' : ''}`} />
                </button>
                {showTimeline && (
                  <PlainList>
                    {[...shipment.shipment_logs].reverse().map((log, i) => (
                      <PlainRow key={i} leading={<StatusDot tone={i === 0 ? (STATUS_META[log.status] || STATUS_META.pending).tone : 'gray'} />}
                        title={<span className="capitalize">{log.status?.replace(/_/g, ' ')}</span>}
                        sub={new Date(log.timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}>
                        {log.note && <span className="mt-0.5 whitespace-normal break-words text-fs-13 text-[var(--text-secondary)]">{log.note}</span>}
                      </PlainRow>
                    ))}
                  </PlainList>
                )}
              </PlainSection>
            )}

            {shipment.proof_of_delivery?.timestamp && (
              <PlainSection label="Proof of delivery" labelId="track-proof">
                <div className="space-y-1.5 text-fs-13">
                  {shipment.proof_of_delivery.receiver_name && <p className="text-[var(--text-secondary)]">Received by <strong className="font-semibold text-[var(--text-primary)]">{shipment.proof_of_delivery.receiver_name}</strong></p>}
                  {shipment.proof_of_delivery.note && <p className="text-[var(--text-secondary)]">Note: <span className="text-[var(--text-primary)]">{shipment.proof_of_delivery.note}</span></p>}
                  <p className="flex items-center gap-1.5 font-medium text-emerald-600"><Shield className="size-4" />{new Date(shipment.proof_of_delivery.timestamp).toLocaleString()}</p>
                  {shipment.proof_of_delivery.image_url && <img src={shipment.proof_of_delivery.image_url} alt="Proof" className="mt-2 max-h-40 w-full rounded-xl object-cover" />}
                </div>
              </PlainSection>
            )}
          </div>
        )}

        <div className="mt-8 space-y-2 border-t border-[var(--glass-border)] pt-5">
          <PrimaryButton href="/delivery"><Send className="size-4" /> Book a delivery</PrimaryButton>
          <QuietButton href="/delivery/history" className="w-full"><Package className="size-4" /> My deliveries</QuietButton>
        </div>
      </div>
    </div>
  );
}


export default function TrackDeliveryPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-[var(--bg-primary)] flex items-center justify-center">
        <Loader2 className="size-6 animate-spin text-[var(--text-secondary)]" />
      </div>
    }>
      <TrackContent />
    </Suspense>
  );
}
