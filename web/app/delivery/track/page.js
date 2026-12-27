'use client';

import { useState, useEffect, Suspense, useRef, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import api from '@/services/api';
import { useFeatureFlag } from '@/lib/featureFlags';
import LiveRiderCard from '@/components/delivery/LiveRiderCard';
import {
  Package, MapPin, Clock, CheckCircle2, XCircle, Truck, AlertTriangle,
  Search, Loader2, User, MessageCircle, Send, Copy, Check,
  ArrowLeft, Navigation, Phone, Shield, ChevronDown,
  Banknote, ArrowDownToLine, ClipboardList, Timer, Share2, History, X,
} from 'lucide-react';
import Link from 'next/link';

const STATUS_FLOW = ['pending', 'assigned', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered'];
const STATUS_META = {
  pending:          { color: 'text-amber-600',   bg: 'bg-amber-500/10',   dot: 'bg-amber-500',   border: 'border-amber-500/20',   icon: Clock,         label: 'Pending',          sub: 'Awaiting courier assignment' },
  assigned:         { color: 'text-blue-600',    bg: 'bg-blue-500/10',    dot: 'bg-blue-500',    border: 'border-blue-500/20',    icon: Truck,         label: 'Assigned',         sub: 'Courier assigned to pickup' },
  picked_up:        { color: 'text-indigo-600',  bg: 'bg-indigo-500/10',  dot: 'bg-indigo-500',  border: 'border-indigo-500/20',  icon: Package,       label: 'Picked Up',        sub: 'Package collected from sender' },
  in_transit:       { color: 'text-blue-600',    bg: 'bg-blue-500/10',    dot: 'bg-blue-500',    border: 'border-blue-500/20',    icon: Truck,         label: 'In Transit',       sub: 'On the way to destination' },
  out_for_delivery: { color: 'text-violet-600',  bg: 'bg-violet-500/10',  dot: 'bg-violet-500',  border: 'border-violet-500/20',  icon: Navigation,    label: 'Out for Delivery', sub: 'Courier is near drop-off' },
  delivered:        { color: 'text-emerald-600', bg: 'bg-emerald-500/10', dot: 'bg-emerald-500', border: 'border-emerald-500/20', icon: CheckCircle2,  label: 'Delivered',        sub: 'Successfully delivered' },
  failed:           { color: 'text-rose-600',    bg: 'bg-rose-500/10',    dot: 'bg-rose-500',    border: 'border-rose-500/20',    icon: AlertTriangle, label: 'Failed',           sub: 'Delivery attempt failed' },
  cancelled:        { color: 'text-gray-600',    bg: 'bg-gray-500/10',    dot: 'bg-gray-500',    border: 'border-gray-500/20',    icon: XCircle,       label: 'Cancelled',        sub: 'Shipment was cancelled' },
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

/* ── Countdown helper ────────────────────────────────────────────── */
function countdown(eta) {
  if (!eta) return null;
  const diff = new Date(eta).getTime() - Date.now();
  if (diff <= 0) return { text: 'Overdue', overdue: true };
  const totalSec = Math.floor(diff / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const totalHr = Math.floor(totalMin / 60);
  const hr = totalHr % 24;
  const d = Math.floor(totalHr / 24);
  if (d > 0) return { text: `${d}d ${hr}h ${min}m`, overdue: false };
  if (hr > 0) return { text: `${hr}h ${min}m ${s.toString().padStart(2, '0')}s`, overdue: false };
  if (min > 0) return { text: `${min}m ${s.toString().padStart(2, '0')}s`, overdue: false };
  return { text: `${s}s`, overdue: false };
}

/* ── Live Timer Hook (ticks every second for live countdown) ─────── */
function useLiveClock(active) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const iv = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(iv);
  }, [active]);
}

/* ── Compact horizontal progress ──────────────────────────────────── */
const PROGRESS_STEPS = [
  { key: 'pending',          icon: Clock,         label: 'Pending' },
  { key: 'assigned',         icon: Truck,         label: 'Assigned' },
  { key: 'picked_up',        icon: Package,       label: 'Picked Up' },
  { key: 'in_transit',       icon: Truck,         label: 'In Transit' },
  { key: 'out_for_delivery', icon: Navigation,    label: 'Out for Delivery' },
  { key: 'delivered',        icon: CheckCircle2,  label: 'Delivered' },
];

function StatusStepper({ status, showLabel = true }) {
  const currentIdx = STATUS_FLOW.indexOf(status);
  const isFail = ['failed', 'cancelled'].includes(status);
  const failMeta = isFail ? STATUS_META[status] : null;

  return (
    <div className="space-y-4">
      {/* Horizontal step bar */}
      <div className="flex items-center gap-0">
        {PROGRESS_STEPS.map((step, i) => {
          const StepIcon = step.icon;
          const reached = !isFail && i <= currentIdx;
          const isCurrent = !isFail && i === currentIdx;
          const isLast = i === PROGRESS_STEPS.length - 1;

          return (
            <div key={step.key} className="flex items-center flex-1 last:flex-none">
              {/* Icon circle */}
              <div className="flex flex-col items-center">
                <div className={`size-9 rounded-full flex items-center justify-center transition-all ${
                  isCurrent
                    ? 'bg-[var(--accent)] text-white shadow-md shadow-[var(--accent)]/30'
                    : reached
                      ? 'bg-[var(--accent)] text-white'
                      : 'bg-[var(--bg-secondary)] border border-[var(--glass-border)]/30 text-[var(--text-secondary)]'
                }`}>
                  {reached && !isCurrent
                    ? <CheckCircle2 className="size-4" />
                    : isCurrent
                      ? <StepIcon className="size-4" />
                      : <StepIcon className="size-3.5" />
                  }
                </div>
              </div>
              {/* Connecting line */}
              {!isLast && (
                <div className={`flex-1 h-[2px] mx-0.5 rounded-full transition-all ${
                  !isFail && i < currentIdx
                    ? 'bg-[var(--accent)]'
                    : 'bg-[var(--glass-border)]/15'
                }`} />
              )}
            </div>
          );
        })}
      </div>

      {/* Current status label (the status card above already says it) */}
      {showLabel && <div className="text-center">
        <p className={`text-sm font-bold ${isFail ? failMeta?.color || 'text-rose-500' : 'text-[var(--text-primary)]'}`}>
          {isFail ? failMeta?.label : (STATUS_META[status]?.label || status)}
        </p>
        <p className={`text-fs-11 font-medium mt-0.5 ${isFail ? 'text-rose-500/50' : 'text-[var(--text-secondary)] opacity-50'}`}>
          {isFail ? failMeta?.sub : (STATUS_META[status]?.sub || '')}
        </p>
      </div>}
    </div>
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
    const iv = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 30000);
    const onShow = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onShow); };
  }, [activeId, activeCode, tokenParam, fetchShipment, fetchByToken, fetchMsgs]);

  const waiting = shipment?.status === 'assigned' && shipment.has_rider === false;
  const scheduled = waiting && new Date(shipment.scheduled_pickup).getTime() > Date.now();
  const m = waiting ? {
    ...STATUS_META.assigned,
    label: scheduled ? 'Pickup scheduled' : 'Waiting for a rider',
    sub: scheduled ? new Date(shipment.scheduled_pickup).toLocaleString() : 'Your courier is arranging pickup',
  } : shipment?.status === 'assigned' && shipment.has_rider ? {
    ...STATUS_META.assigned, label:'Rider confirmed', sub:'Your rider has accepted the pickup',
  } : shipment ? STATUS_META[shipment.status] || STATUS_META.pending : null;
  const isTerminal = shipment && ['delivered', 'cancelled', 'failed'].includes(shipment.status);
  // The second-by-second clock only matters while the countdown is on screen.
  useLiveClock(Boolean(shipment?.estimated_delivery && shipment.status === 'pending'));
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
  const eta = shipment?.estimated_delivery;
  const noteBlock = shipment?.delivery_description || null;

  return (
    <div className="min-h-screen bg-[var(--bg-primary)] pb-32">
      {/* ── Sticky Header ─────────────────────────────────────────── */}
      {/* Sticks under the app's top bar (not behind it). Plain background: no blur on phones. */}
      <div className="sticky top-[var(--top-nav-height,calc(56px+env(safe-area-inset-top,0px)))] z-30 border-b border-[var(--glass-border)]/40 bg-[var(--bg-primary)] md:top-[var(--top-nav-height-lg,calc(60px+env(safe-area-inset-top,0px)))]">
        <div className="mx-auto max-w-2xl px-4 py-3 space-y-3">
          <div className="flex items-center gap-3">
            <Link href="/delivery" aria-label="Back to deliveries" className="size-9 rounded-xl bg-[var(--bg-secondary)] border border-[var(--glass-border)]/40 flex items-center justify-center text-[var(--text-secondary)] active:scale-95 transition-all shrink-0">
              <ArrowLeft className="size-4" />
            </Link>
            <h1 className="text-fs-16 font-bold text-[var(--text-primary)] tracking-tight flex-1">Track a delivery</h1>
          </div>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); fetchShipment(code); }}>
            <div className="flex-1 relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-[var(--text-secondary)] pointer-events-none" aria-hidden="true" />
              <input
                value={code}
                onChange={e => setCode(e.target.value.toUpperCase())}
                aria-label="Tracking code"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                inputMode="text"
                className="w-full rounded-xl border border-[var(--glass-border)] bg-[var(--bg-secondary)] pl-10 pr-4 py-2.5 text-fs-16 font-mono font-bold outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/15 placeholder:font-sans placeholder:font-normal placeholder:text-fs-13 placeholder:text-[var(--text-secondary)] min-h-[44px] md:text-sm"
                placeholder="Tracking code, e.g. AURA-K7Q2M9XP"
              />
            </div>
            <button type="submit" disabled={loading || !code.trim()}
              className="shrink-0 rounded-xl bg-[var(--accent)] px-5 py-2.5 text-white font-bold text-xs disabled:opacity-40 flex items-center gap-2 active:scale-95 transition-all min-h-[44px]">
              {loading ? <Loader2 className="size-4 animate-spin" /> : 'Track'}
            </button>
          </form>
        </div>
      </div>

      <div className="mx-auto max-w-2xl px-4 pt-5">
        {/* Error */}
        {error && (
          <div className="rounded-xl border border-rose-500/20 bg-rose-500/5 p-3.5 flex items-center gap-3">
            <AlertTriangle className="size-4 text-rose-500 shrink-0" />
            <p className="text-rose-600 text-xs font-semibold">{error}</p>
          </div>
        )}

        {/* Empty state */}
        {!shipment && !loading && (
          <div className="py-12 text-center space-y-6">
            {!error && (
              <div>
                <div className="size-16 rounded-2xl bg-[var(--accent)]/10 mx-auto flex items-center justify-center mb-4">
                  <Package className="size-7 text-[var(--accent)]" />
                </div>
                <p className="text-sm font-bold text-[var(--text-primary)] mb-1">Enter your tracking code</p>
                <p className="text-fs-12 text-[var(--text-secondary)]">It starts with AURA- and is in your order, your WhatsApp or SMS message, or the agency&apos;s receipt.</p>
              </div>
            )}
            {recent.length > 0 && (
              <div className="text-left">
                <p className="mb-2 flex items-center gap-1.5 text-fs-12 font-semibold text-[var(--text-primary)]"><History className="size-4 text-[var(--accent)]" /> Tracked on this device</p>
                <div className="flex flex-wrap gap-2">
                  {recent.map((c) => (
                    <button key={c} type="button" onClick={() => { setCode(c); fetchShipment(c); }}
                      className="min-h-10 rounded-xl border border-[var(--glass-border)] bg-[var(--bg-secondary)] px-3.5 font-mono text-fs-12 font-bold text-[var(--text-primary)] hover:border-[var(--accent)]/40">{c}</button>
                  ))}
                  <button type="button" aria-label="Clear this list" onClick={() => { try { localStorage.removeItem(RECENT_KEY); } catch { /* ignore */ } setRecent([]); }}
                    className="flex size-10 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"><X className="size-4" /></button>
                </div>
              </div>
            )}
            <Link href="/delivery/history" className="inline-flex text-fs-12 font-semibold text-[var(--accent)]">See all my deliveries</Link>
          </div>
        )}

        {/* Loading state */}
        {loading && !shipment && (
          <div className="py-24 flex flex-col items-center gap-3">
            <Loader2 className="size-7 animate-spin text-[var(--accent)]" />
            <p className="text-fs-11 text-[var(--text-secondary)] font-semibold">Looking up shipment...</p>
          </div>
        )}

        {/* ── Shipment detail ──────────────────────────────────────── */}
        {shipment && m && (
          <div className="space-y-6">

            {/* ── ETA Countdown (top) ─────────────────────────────── */}
            {/* Rough estimate only until a rider accepts; then the live route gives the real time. */}
            {eta && shipment.status === 'pending' && (() => {
              const cd = countdown(eta);
              const isOverdue = cd?.overdue;
              const parts = cd && !isOverdue ? cd.text.split(' ') : [];
              return (
                <div className={`rounded-2xl border p-5 ${
                  isOverdue
                    ? 'border-rose-500/20 bg-rose-500/[0.04]'
                    : 'border-[var(--accent)]/15 bg-[var(--accent)]/[0.04]'
                }`}>
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <div className={`size-11 rounded-xl flex items-center justify-center ${
                        isOverdue ? 'bg-rose-500/10 text-rose-500' : 'bg-[var(--accent)]/10 text-[var(--accent)]'
                      }`}>
                        <Timer className={`size-5 ${!isOverdue ? 'animate-pulse' : ''}`} />
                      </div>
                      <div>
                        <p className={`text-fs-10 font-bold uppercase tracking-widest ${isOverdue ? 'text-rose-500/60' : 'text-[var(--text-secondary)] opacity-40'}`}>
                          {isOverdue ? 'Past Due' : 'Arriving In'}
                        </p>
                        <p className={`text-fs-11 font-medium ${isOverdue ? 'text-rose-500/50' : 'text-[var(--text-secondary)] opacity-50'}`}>
                          {new Date(eta).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {isOverdue ? (
                        <span className="text-lg font-black text-rose-500 tracking-tight">Overdue</span>
                      ) : parts.map((p, i) => {
                        const num = p.replace(/[^\d]/g, '');
                        const unit = p.replace(/[\d]/g, '');
                        return (
                          <div key={i} className="flex items-baseline">
                            <span className="text-2xl font-black tabular-nums text-[var(--accent)] tracking-tight">{num}</span>
                            <span className="text-fs-10 font-bold text-[var(--accent)]/50 ml-0.5">{unit}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* ── Header: Tracking Code ───────────────────────────── */}
            {/* Where it is now, at a glance: status, last update, code, share. */}
            <div className={`rounded-2xl border ${m.border} ${m.bg} p-4`}>
              <div className="flex items-start gap-3">
                <span className={`flex size-11 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-primary)] ${m.color}`}><m.icon className="size-5" /></span>
                <div className="min-w-0 flex-1">
                  <p className={`text-fs-17 font-bold leading-tight ${m.color} ${waiting && !scheduled ? "motion-safe:animate-pulse" : ""}`}>{m.label}</p>
                  <p className="text-fs-12 text-[var(--text-secondary)]">{m.sub}{lastLog?.timestamp ? ` · updated ${timeAgo(lastLog.timestamp)}` : ''}</p>
                </div>
                <button type="button" onClick={share} aria-label="Share this tracking page" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--accent)]">
                  <Share2 className="size-4" />
                </button>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--glass-border)]/40 pt-3">
                <button type="button" onClick={copyCode} aria-label="Copy tracking code" className="inline-flex items-center gap-1.5 font-mono text-fs-14 font-bold text-[var(--text-primary)]">
                  {shipment.tracking_code}
                  {copied ? <Check className="size-4 text-emerald-500" /> : <Copy className="size-4 text-[var(--text-secondary)]" />}
                </button>
                <span className="text-fs-11 text-[var(--text-secondary)]">
                  Created {new Date(shipment.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                </span>
              </div>
            </div>

            {/* ── Step-by-step Status Progress ─────────────────────── */}
            <StatusStepper status={shipment.status} showLabel={false} />

            {/* ── Live rider position (link holders and signed-in parties) ── */}
            {shipment.pickup_pin && <section className="rounded-2xl bg-emerald-500/10 p-4">
              <h3 className="font-semibold">Pickup PIN</h3>
              <p className="my-2 text-2xl font-bold tracking-widest">{shipment.pickup_pin}</p>
              <p className="text-fs-12">Share with the rider only when handing over the parcel. Never share a Mobile Money PIN.</p>
            </section>}
            {shipment.extra_stops?.map((s,i)=><p key={s._id} className="rounded-xl bg-[var(--bg-secondary)] p-3 text-fs-13">
              Stop {i+1} &middot; {s.place_name || s.quartier} &middot; {s.completed_at ? 'Delivered' : 'Pending'}
            </p>)}
            {liveTracking && !isTerminal && (tokenParam || !shipment.redacted) && (
              <LiveRiderCard token={tokenParam || null} code={shipment.tracking_code} destination={shipment.delivery_address?.location} />
            )}

            {/* ── Quick Info Row (price + carrier + payment) ──────── */}
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)]/20 p-3">
                <p className="text-fs-10 font-bold uppercase tracking-wider text-[var(--text-secondary)]">Price</p>
                <p className="mt-1 text-sm font-black text-[var(--text-primary)]">{(shipment.price ?? 0).toLocaleString()} <span className="text-fs-10 font-bold text-[var(--text-secondary)]">XAF</span></p>
              </div>
              <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)]/20 p-3">
                <p className="text-fs-10 font-bold uppercase tracking-wider text-[var(--text-secondary)]">Carrier</p>
                <p className="mt-1 text-fs-12 font-bold text-[var(--text-primary)] truncate">{shipment.logistics_id?.company_name || '—'}</p>
              </div>
              <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)]/20 p-3">
                <p className="text-fs-10 font-bold uppercase tracking-wider text-[var(--text-secondary)]">Payment</p>
                <span className={`inline-flex mt-1 px-2 py-0.5 rounded-full text-fs-10 font-bold ${
                  shipment.payment_status === 'paid' ? 'bg-emerald-500/10 text-emerald-600' : 'bg-amber-500/10 text-amber-600'
                }`}>{shipment.payment_status === 'paid' ? 'Paid' : 'Pending'}</span>
              </div>
            </div>

            {/* ── Route Timeline ───────────────────────────────────── */}
            <div className="relative space-y-6 before:absolute before:left-[11px] before:top-2 before:h-[calc(100%-16px)] before:w-px before:bg-gradient-to-b before:from-[var(--accent)] before:to-[var(--accent)]/10">
              {/* Pickup */}
              <div className="relative pl-8">
                <div className="absolute left-0 top-1 size-[23px] rounded-full bg-[var(--bg-primary)] border-2 border-[var(--accent)] shadow-[0_0_12px_rgba(var(--accent-rgb),0.3)] flex items-center justify-center">
                  <div className="size-1.5 rounded-full bg-[var(--accent)]" />
                </div>
                <div className="space-y-1">
                  <p className="text-fs-10 font-bold uppercase tracking-wider text-[var(--accent)]">Pickup Location</p>
                  <p className="text-fs-13 font-medium leading-relaxed text-[var(--text-primary)]">
                    {pickup.lines.join(', ')}
                  </p>
                  {pickup.phone && (
                    <a href={`tel:${pickup.phone}`} className="inline-flex items-center gap-1.5 text-fs-11 font-semibold text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors">
                      <Phone className="size-3 opacity-60" />
                      {pickup.phone}
                    </a>
                  )}
                </div>
              </div>

              {/* Delivery */}
              <div className="relative pl-8">
                <div className="absolute left-0 top-1 size-[23px] rounded-full bg-[var(--bg-primary)] border-2 border-[var(--text-secondary)]/30 flex items-center justify-center">
                  <MapPin className="size-3 text-[var(--text-secondary)] opacity-60" />
                </div>
                <div className="space-y-1">
                  <p className="text-fs-10 font-bold uppercase tracking-wider text-[var(--text-secondary)] opacity-60">Delivery Destination</p>
                  <p className="text-fs-13 font-medium leading-relaxed text-[var(--text-primary)]">
                    {drop.lines.join(', ')}
                  </p>
                  {drop.phone && (
                    <a href={`tel:${drop.phone}`} className="inline-flex items-center gap-1.5 text-fs-11 font-semibold text-[var(--accent)]">
                      <Phone className="size-3" />
                      {drop.phone}
                    </a>
                  )}
                </div>
              </div>
            </div>

            {shipment.redacted && (
              <p className="rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)] px-4 py-3 text-fs-11 text-[var(--text-secondary)]">
                Contact details are partly hidden. Sign in as the sender or recipient to see them in full.
              </p>
            )}

            {/* ── Sender & Recipient ───────────────────────────────── */}
            <div className="grid gap-4 sm:grid-cols-2">
              {/* Sender */}
              <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.03] p-5 space-y-3">
                <div className="flex items-center gap-2 text-emerald-600">
                  <Send className="size-3.5" />
                  <span className="text-fs-10 font-bold uppercase tracking-wider">Sender</span>
                </div>
                <div>
                  <p className="text-sm font-bold text-[var(--text-primary)]">{senderObj?.name || '—'}</p>
                  {senderObj?.phone && (
                    shipment.redacted ? (
                      <p className="flex items-center gap-1.5 text-fs-11 text-[var(--text-secondary)] opacity-70 mt-1.5 tabular-nums">
                        <Phone className="size-3" />
                        <span className="text-fs-11">{senderObj.phone}</span>
                      </p>
                    ) : (
                      <a href={`tel:${senderObj.phone}`} className="flex items-center gap-1.5 text-fs-11 text-[var(--text-secondary)] opacity-70 mt-1.5 hover:text-[var(--accent)] transition-colors">
                        <Phone className="size-3" />
                        {senderObj.phone}
                      </a>
                    )
                  )}
                  {senderObj?.email && (
                    <p className="text-fs-11 text-[var(--text-secondary)] mt-1">{senderObj.email}</p>
                  )}
                </div>
              </div>

              {/* Recipient */}
              <div className="rounded-2xl border border-rose-500/20 bg-rose-500/[0.03] p-5 space-y-3">
                <div className="flex items-center gap-2 text-rose-600">
                  <ArrowDownToLine className="size-3.5" />
                  <span className="text-fs-10 font-bold uppercase tracking-wider">Recipient</span>
                </div>
                <div>
                  <p className="text-sm font-bold text-[var(--text-primary)]">{recipientObj?.name || '—'}</p>
                  {recipientObj?.phone && (
                    shipment.redacted ? (
                      <p className="flex items-center gap-1.5 text-fs-11 text-[var(--text-secondary)] opacity-70 mt-1.5 tabular-nums">
                        <Phone className="size-3" />
                        <span className="text-fs-11">{recipientObj.phone}</span>
                      </p>
                    ) : (
                      <a href={`tel:${recipientObj.phone}`} className="flex items-center gap-1.5 text-fs-11 text-[var(--text-secondary)] opacity-70 mt-1.5 hover:text-[var(--accent)] transition-colors">
                        <Phone className="size-3" />
                        {recipientObj.phone}
                      </a>
                    )
                  )}
                  {recipientObj?.email && (
                    <p className="text-fs-11 text-[var(--text-secondary)] mt-1">{recipientObj.email}</p>
                  )}
                </div>
              </div>
            </div>

            {/* ── Delivery Notes ────────────────────────────────────── */}
            {noteBlock && (
              <div className="rounded-2xl border border-[var(--accent)]/10 bg-[var(--accent)]/[0.03] p-5 space-y-3">
                <div className="flex items-center gap-2 text-[var(--accent)]/60">
                  <ClipboardList className="size-3.5" />
                  <span className="text-fs-10 font-bold uppercase tracking-wider">Delivery Notes</span>
                </div>
                <p className="text-fs-12 leading-relaxed text-[var(--text-primary)] italic">{noteBlock}</p>
              </div>
            )}

            {/* ── Package Details ───────────────────────────────────── */}
            {pkg && (
              <div className="space-y-3">
                <div className="flex items-center gap-2 opacity-60">
                  <Package className="size-4" />
                  <span className="text-fs-10 font-bold uppercase tracking-wider">Package Details</span>
                </div>
                <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)]/20 p-4 space-y-3">
                  <div className="flex flex-wrap gap-2">
                    {pkg.category && (
                      <span className="rounded-lg border border-[var(--glass-border)] bg-[var(--bg-primary)] px-3 py-1.5 text-fs-11 font-bold capitalize text-[var(--text-primary)]">
                        {pkg.category}
                      </span>
                    )}
                    {pkg.weight_tier && (
                      <span className="rounded-lg border border-[var(--glass-border)] bg-[var(--bg-primary)] px-3 py-1.5 text-fs-11 font-bold capitalize text-[var(--text-primary)]">
                        {pkg.weight_tier.replace('_', ' ')}
                      </span>
                    )}
                    {pkg.declared_value > 0 && (
                      <span className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-1.5 text-fs-11 font-bold text-amber-600">
                        Value: {pkg.declared_value.toLocaleString()} XAF
                      </span>
                    )}
                  </div>
                  {pkg.description && (
                    <p className="text-fs-12 leading-relaxed text-[var(--text-secondary)] pt-2 border-t border-[var(--glass-border)]/50">
                      {pkg.description}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* ── Shipment Messages ─────────────────────────────────── */}
            {/* Messages need a signed-in sender or recipient; link holders only see progress. */}
            {!shipment.redacted && (<div className="space-y-3">
              <div className="flex items-center gap-2 opacity-60">
                <MessageCircle className="size-4" />
                <span className="text-fs-10 font-bold uppercase tracking-wider">
                  Shipment Messages {messages.length > 0 && `(${messages.length})`}
                </span>
              </div>
              <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)]/10 overflow-hidden">
                <div className="max-h-[300px] overflow-y-auto p-4 space-y-3">
                  {messages.length === 0 ? (
                    <p className="text-center text-fs-11 text-[var(--text-secondary)] py-6">
                      No messages yet. Start the conversation below.
                    </p>
                  ) : messages.map((msg, i) => {
                    const isMe = msg.sender_role === 'shipper';
                    const roleColors = { shipper: 'text-blue-600', recipient: 'text-rose-600', logistics: 'text-violet-600', admin: 'text-amber-600' };
                    return (
                      <div key={msg._id || i} className={`flex ${isMe ? 'justify-end' : 'justify-start'}`}>
                        <div className={`max-w-[80%] rounded-2xl px-3.5 py-2.5 ${
                          isMe
                            ? 'bg-[var(--accent)] text-white rounded-br-md'
                            : 'bg-[var(--bg-secondary)] border border-[var(--glass-border)]/50 text-[var(--text-primary)] rounded-bl-md'
                        }`}>
                          <div className="flex items-center gap-2 mb-1">
                            <span className={`text-fs-10 font-bold uppercase ${isMe ? 'text-white/70' : (roleColors[msg.sender_role] || 'text-[var(--text-secondary)] opacity-50')}`}>
                              {msg.sender_name || msg.sender_role}
                            </span>
                            <span className={`text-fs-10 ${isMe ? 'text-white/70' : 'text-[var(--text-secondary)]'}`}>
                              {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <p className="text-fs-12 leading-relaxed break-words">{msg.text}</p>
                        </div>
                      </div>
                    );
                  })}
                  <div ref={msgEnd} />
                </div>
                <form onSubmit={e => { e.preventDefault(); sendMsg(); }} className="flex items-center gap-2 border-t border-[var(--glass-border)]/30 p-3">
                  <input value={msgInput} onChange={e => setMsgInput(e.target.value)}
                    placeholder="Type a message..."
                    className="flex-1 rounded-xl border border-[var(--glass-border)] bg-[var(--bg-primary)] px-3.5 py-2.5 text-fs-12 font-medium outline-none focus:border-[var(--accent)]/30 transition-colors placeholder:text-[var(--text-secondary)] min-h-[40px]" />
                  <button type="submit" disabled={!msgInput.trim() || sendingMsg}
                    className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent)] text-white transition-all active:scale-95 disabled:opacity-30">
                    {sendingMsg ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                  </button>
                </form>
              </div>
            </div>)}

            {/* ── Timeline ──────────────────────────────────────────── */}
            {shipment.shipment_logs?.length > 0 && (
              <div className="space-y-3">
                <button type="button" onClick={() => setShowTimeline(!showTimeline)} className="flex items-center gap-2 w-full">
                  <Clock className="size-4 opacity-60" />
                  <span className="text-fs-10 font-bold uppercase tracking-wider opacity-60 flex-1 text-left">
                    Timeline ({shipment.shipment_logs.length} events)
                  </span>
                  <ChevronDown className={`size-4 text-[var(--text-secondary)] transition-transform ${showTimeline ? 'rotate-180' : ''}`} />
                </button>
                {showTimeline && (
                  <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)]/10 p-4 space-y-0">
                    {[...shipment.shipment_logs].reverse().map((log, i, arr) => {
                      const lm = STATUS_META[log.status] || STATUS_META.pending;
                      const first = i === 0;
                      return (
                        <div key={i} className="flex items-start gap-3">
                          <div className="flex flex-col items-center shrink-0">
                            <div className={`size-2.5 rounded-full ${first ? lm.bg.replace('/10', '') || 'bg-[var(--accent)]' : 'bg-[var(--glass-border)]/30'} ${first ? 'ring-[3px] ring-[var(--accent)]/10' : ''}`} />
                            {i < arr.length - 1 && <div className="w-px h-8 bg-[var(--glass-border)]/15" />}
                          </div>
                          <div className="flex-1 min-w-0 pb-1">
                            <div className="flex items-center justify-between gap-2">
                              <p className={`text-fs-10 font-bold capitalize ${first ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}>
                                {log.status?.replace(/_/g, ' ')}
                              </p>
                              <p className="text-fs-10 text-[var(--text-secondary)] shrink-0">{new Date(log.timestamp).toLocaleString()}</p>
                            </div>
                            {log.note && <p className="text-fs-10 text-[var(--text-secondary)] mt-0.5">{log.note}</p>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* ── Proof of Delivery ─────────────────────────────────── */}
            {shipment.proof_of_delivery?.timestamp && (
              <div className="rounded-2xl border border-emerald-500/15 bg-emerald-500/[0.03] p-5">
                <div className="flex items-center gap-2 mb-3">
                  <Shield className="size-4 text-emerald-500" />
                  <h3 className="text-fs-11 font-bold text-emerald-600 uppercase tracking-wider">Proof of Delivery</h3>
                </div>
                <div className="space-y-1.5 text-fs-11">
                  {shipment.proof_of_delivery.receiver_name && (
                    <p className="text-[var(--text-secondary)]/50">Received by: <strong className="text-[var(--text-primary)]">{shipment.proof_of_delivery.receiver_name}</strong></p>
                  )}
                  {shipment.proof_of_delivery.note && (
                    <p className="text-[var(--text-secondary)]/50">Note: <span className="text-[var(--text-primary)]">{shipment.proof_of_delivery.note}</span></p>
                  )}
                  <p className="text-emerald-600 font-semibold">{new Date(shipment.proof_of_delivery.timestamp).toLocaleString()}</p>
                  {shipment.proof_of_delivery.image_url && (
                    <img src={shipment.proof_of_delivery.image_url} alt="Proof" className="mt-2 rounded-xl max-h-40 object-cover w-full" />
                  )}
                </div>
              </div>
            )}

          </div>
        )}

        {/* Bottom CTA */}
        <div className="pt-6 flex gap-2.5">
          <Link href="/delivery" className="flex-1 rounded-xl bg-[var(--accent)] py-3 text-white font-bold text-xs text-center active:scale-95 transition-all min-h-[44px] flex items-center justify-center gap-2">
            <Send className="size-3.5" /> Book Delivery
          </Link>
          <Link href="/delivery/history" className="flex-1 rounded-xl border border-[var(--glass-border)]/20 bg-[var(--bg-secondary)]/30 py-3 text-[var(--text-primary)] font-bold text-xs text-center active:scale-95 transition-all min-h-[44px] flex items-center justify-center gap-2">
            <Package className="size-3.5" /> My Deliveries
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function TrackDeliveryPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-[var(--bg-primary)] flex items-center justify-center">
        <Loader2 className="size-6 animate-spin text-[var(--accent)]" />
      </div>
    }>
      <TrackContent />
    </Suspense>
  );
}
