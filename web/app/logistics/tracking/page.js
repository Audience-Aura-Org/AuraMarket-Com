"use client";

export const dynamic = "force-dynamic";

import { useEffect, useState, useCallback, useRef, Suspense } from "react";
import {
  Loader2, MapPin, RefreshCw, ChevronRight, ChevronLeft,
  LayoutDashboard, List, LineChart, Package, Clock, Truck,
  CheckCircle2, XCircle, AlertTriangle, Send, MessageCircle,
  ArrowLeft, Copy, Check, Navigation, User, Phone, ChevronDown,
  Camera, FileText,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import api from "@/services/api";
import { toast } from "react-hot-toast";
import { useAuthStore } from "@/hooks/useAuth";
import { summarizeLineItems } from "@/lib/logistics";
import { statusInfo } from "@/lib/shipmentView";
import AssignRiderPanel from "@/components/logistics/AssignRiderPanel";
import ShipmentPlan from "@/components/admin/ShipmentPlan";

const STATUS_CONFIG = {
  pending:          { color: 'amber',   icon: Clock,         label: 'Pending' },
  assigned:         { color: 'blue',    icon: Truck,         label: 'Assigned' },
  picked_up:        { color: 'indigo',  icon: Package,       label: 'Picked Up' },
  in_transit:       { color: 'blue',    icon: Truck,         label: 'In Transit' },
  out_for_delivery: { color: 'violet',  icon: Navigation,    label: 'Out for Delivery' },
  delivered:        { color: 'emerald', icon: CheckCircle2,  label: 'Delivered' },
  failed:           { color: 'rose',    icon: AlertTriangle, label: 'Failed' },
  cancelled:        { color: 'gray',    icon: XCircle,       label: 'Cancelled' },
};

const ALLOWED_TRANSITIONS = {
  pending:          ['assigned', 'cancelled'],
  assigned:         ['picked_up', 'failed', 'cancelled'],
  picked_up:        ['in_transit', 'failed', 'cancelled'],
  in_transit:       ['out_for_delivery', 'failed'],
  out_for_delivery: ['delivered', 'failed'],
  failed:           ['assigned', 'cancelled'],
  delivered:        [],
  cancelled:        [],
};

const ACTION_LABEL = {
  assigned: 'Mark assigned', picked_up: 'Mark picked up', in_transit: 'Mark on the road',
  out_for_delivery: 'Out for delivery', delivered: 'Mark delivered', failed: 'Report a problem', cancelled: 'Cancel delivery',
};

const STEP_LABEL = { pending: 'Booked', assigned: 'Rider', picked_up: 'Picked up', in_transit: 'On road', out_for_delivery: 'Arriving', delivered: 'Done' };

const STATUS_FLOW = ['pending', 'assigned', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered'];

const TONE_DOT = { amber: 'bg-amber-500', blue: 'bg-sky-500', green: 'bg-emerald-500', red: 'bg-rose-500', gray: 'bg-slate-400' };
const SIZE_LABEL = { light: 'Small · under 5 kg', medium: 'Medium · 5–15 kg', heavy: 'Large · 15–30 kg', extra_heavy: 'XL · 30 kg +' };
const FIELD_CLS = 'h-12 w-full rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-secondary)] px-4 text-fs-14 outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/20';
// wa.me wants the number with its country code; local Cameroon numbers get 237.
const waLink = (phone) => {
  const digits = String(phone || '').replace(/\D/g, '');
  return `https://wa.me/${digits.length === 9 ? `237${digits}` : digits}`;
};

/* ─── Progress: one dot per stage, ticked once passed ─── */
function Stepper({ status }) {
  const idx = STATUS_FLOW.indexOf(status);
  const stopped = ['failed', 'cancelled'].includes(status);
  return (
    <ol className="mt-5 grid grid-cols-6 gap-1" aria-label="Progress">
      {STATUS_FLOW.map((s, i) => {
        const done = !stopped && i < idx || status === 'delivered';
        const now = !stopped && i === idx && status !== 'delivered';
        return (
          <li key={s} className="flex flex-col items-center gap-1.5 text-center">
            <div className="flex w-full items-center">
              <span className={`h-0.5 flex-1 ${i === 0 ? 'opacity-0' : done || now ? 'bg-[var(--accent)]' : 'bg-[var(--glass-border)]'}`} />
              <span className={`grid size-6 shrink-0 place-items-center rounded-full ${done ? 'bg-[var(--accent)] text-white' : now ? 'border-2 border-[var(--accent)] bg-[var(--bg-primary)]' : 'border-2 border-[var(--glass-border)] bg-[var(--bg-primary)]'}`}>
                {done ? <Check className="size-3.5" /> : now ? <span className="size-2 rounded-full bg-[var(--accent)]" /> : null}
              </span>
              <span className={`h-0.5 flex-1 ${i === STATUS_FLOW.length - 1 ? 'opacity-0' : done ? 'bg-[var(--accent)]' : 'bg-[var(--glass-border)]'}`} />
            </div>
            <span className={`text-fs-11 leading-tight ${done || now ? 'font-semibold' : 'text-[var(--text-secondary)]'}`}>{STEP_LABEL[s]}</span>
          </li>
        );
      })}
    </ol>
  );
}

/* ─── Shipment Detail View ─── */
function ShipmentDetail({ shipmentId, onBack }) {
  const [shipment, setShipment] = useState(null);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [messages, setMessages] = useState([]);
  const [messageInput, setMessageInput] = useState('');
  const [showMessages, setShowMessages] = useState(true);
  const [showTimeline, setShowTimeline] = useState(false);
  const [copied, setCopied] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [failureReason, setFailureReason] = useState('');
  const [receiverName, setReceiverName] = useState('');
  const [pendingStatus, setPendingStatus] = useState(null);
  const messagesEndRef = useRef(null);

  const fetchShipment = useCallback(async () => {
    try {
      setLoading(true);
      const res = await api.get(`/logistics/shipments/${shipmentId}`);
      if (res.data.success) setShipment(res.data.data.shipment);
    } catch (err) {
      toast.error('Failed to load shipment');
    } finally {
      setLoading(false);
    }
  }, [shipmentId]);

  const fetchMessages = useCallback(async () => {
    try {
      const res = await api.get(`/messages/shipment/${shipmentId}`);
      if (res.data?.success) setMessages(res.data.data?.messages || []);
    } catch {}
  }, [shipmentId]);

  const sendMessage = async () => {
    if (!messageInput.trim()) return;
    try {
      const res = await api.post(`/messages/shipment/${shipmentId}`, { text: messageInput.trim() });
      if (res.data?.success) {
        setMessageInput('');
        setMessages(prev => [...prev, res.data.data.message]);
        setTimeout(() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
      }
    } catch {
      toast.error('Failed to send message');
    }
  };

  const updateStatus = async (newStatus) => {
    if (newStatus === 'failed' && !failureReason.trim()) {
      toast.error('Please provide a reason for failure');
      return;
    }
    if (newStatus === 'delivered' && !statusNote.trim()) {
      toast.error('Please provide proof of delivery note');
      return;
    }

    setUpdating(true);
    try {
      const body = {
        status: newStatus,
        note: statusNote || `Status updated to ${newStatus.replace(/_/g, ' ')}`,
      };
      if (newStatus === 'failed') body.failure_reason = failureReason;
      if (newStatus === 'delivered') {
        body.receiver_name = receiverName;
      }

      const res = await api.patch(`/logistics/shipments/${shipmentId}/status`, body);
      if (res.data?.success) {
        toast.success(`Status updated to ${newStatus.replace(/_/g, ' ')}`);
        setShipment(res.data.data.shipment);
        setPendingStatus(null);
        setStatusNote('');
        setFailureReason('');
        setReceiverName('');
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update status');
    } finally {
      setUpdating(false);
    }
  };

  const copyCode = () => {
    navigator.clipboard?.writeText(shipment?.tracking_code || '');
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  useEffect(() => { fetchShipment(); }, [fetchShipment]);
  useEffect(() => { fetchMessages(); }, [fetchMessages]);
  // Auto-refresh
  useEffect(() => {
    if (!shipment || ['delivered', 'cancelled', 'failed'].includes(shipment.status)) return;
    const iv = setInterval(() => { fetchShipment(); fetchMessages(); }, 30000);
    return () => clearInterval(iv);
  }, [shipment, fetchShipment, fetchMessages]);

  if (loading && !shipment) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="size-8 animate-spin text-[var(--accent)] opacity-50" />
      </div>
    );
  }
  if (!shipment) {
    return (
      <div className="py-20 text-center">
        <p className="text-fs-15 text-[var(--text-secondary)]">Shipment not found</p>
        <button onClick={onBack} className="mt-4 text-[var(--accent)] text-fs-13 font-bold">Go back</button>
      </div>
    );
  }

  const info = statusInfo(shipment.status);
  const config = STATUS_CONFIG[shipment.status] || STATUS_CONFIG.pending;
  const transitions = ALLOWED_TRANSITIONS[shipment.status] || [];
  const forward = transitions.filter((t) => !['failed', 'cancelled'].includes(t));
  const sideways = transitions.filter((t) => ['failed', 'cancelled'].includes(t));
  const isP2P = shipment.type === 'p2p';
  const order = shipment.order_id;
  const logs = shipment.shipment_logs || [];
  const since = logs[logs.length - 1]?.timestamp || shipment.updatedAt;
  const paid = shipment.payment_status === 'paid';
  const pick = (t) => (['delivered', 'failed', 'cancelled'].includes(t) ? setPendingStatus(t) : updateStatus(t));
  const pkg = shipment.package_details;
  const sender = shipment.booked_by || shipment.guest_booker;
  const people = [
    isP2P && sender && { role: 'Sender', name: sender.name, phone: sender.phone },
    isP2P && shipment.other_party?.name && { role: 'Recipient', name: shipment.other_party.name, phone: shipment.other_party.phone },
    !isP2P && shipment.vendor_id && { role: 'Store', name: shipment.vendor_id.store_name, phone: shipment.vendor_id.phone, logo: shipment.vendor_id.branding?.logo },
    !isP2P && order?.customer_id?.name && { role: 'Customer', name: order.customer_id.name, phone: order.customer_id.phone },
  ].filter(Boolean);
  const card = 'rounded-3xl bg-[var(--bg-primary)] p-5 shadow-sm';
  const nextStep = transitions.length > 0 && (
            <section className={card}>
              <h3 className="text-fs-15 font-bold">Next step</h3>
              {!pendingStatus ? (
                <div className="mt-3 space-y-2">
                  {forward.map((t, i) => {
                    const Icon = (STATUS_CONFIG[t] || config).icon;
                    return (
                      <button key={t} type="button" onClick={() => pick(t)} disabled={updating}
                        className={`inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl text-fs-15 font-semibold transition active:scale-[0.98] disabled:opacity-50 ${i === 0 ? 'bg-[var(--accent)] text-white' : 'bg-[var(--bg-secondary)]'}`}>
                        {updating && i === 0 ? <Loader2 className="size-4 animate-spin" /> : <Icon className="size-5" />} {ACTION_LABEL[t] || t}
                      </button>
                    );
                  })}
                  {sideways.length > 0 && (
                    <div className="flex flex-wrap justify-center gap-x-5 gap-y-1 pt-1">
                      {sideways.map((t) => (
                        <button key={t} type="button" onClick={() => pick(t)} disabled={updating} className={`min-h-10 text-fs-13 font-semibold disabled:opacity-50 ${t === 'failed' ? 'text-rose-600' : 'text-[var(--text-secondary)]'}`}>
                          {ACTION_LABEL[t] || t}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="mt-3 space-y-2.5">
                  <p className="text-fs-14 font-semibold">{ACTION_LABEL[pendingStatus] || pendingStatus.replace(/_/g, ' ')}?</p>
                  {pendingStatus === 'delivered' && (
                    <input value={receiverName} onChange={(e) => setReceiverName(e.target.value)} placeholder="Who received it?" aria-label="Receiver's name" className={FIELD_CLS} />
                  )}
                  {pendingStatus === 'failed' && (
                    <input value={failureReason} onChange={(e) => setFailureReason(e.target.value)} placeholder="What went wrong? *" aria-label="Reason" className={FIELD_CLS} />
                  )}
                  <input value={statusNote} onChange={(e) => setStatusNote(e.target.value)} aria-label="Note"
                    placeholder={pendingStatus === 'delivered' ? 'Delivery note, e.g. left with the guard *' : 'Note (optional)'} className={FIELD_CLS} />
                  <div className="flex gap-2">
                    <button type="button" onClick={() => { setPendingStatus(null); setStatusNote(''); setFailureReason(''); setReceiverName(''); }}
                      className="min-h-12 flex-1 rounded-2xl bg-[var(--bg-secondary)] text-fs-14 font-semibold">Back</button>
                    <button type="button" onClick={() => updateStatus(pendingStatus)} disabled={updating}
                      className={`inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl text-fs-14 font-semibold text-white disabled:opacity-50 ${pendingStatus === 'delivered' ? 'bg-[var(--accent)]' : 'bg-rose-600'}`}>
                      {updating ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />} Confirm
                    </button>
                  </div>
                </div>
              )}
            </section>
  );

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button onClick={onBack} aria-label="Back" className="grid size-11 shrink-0 place-items-center rounded-full bg-[var(--bg-primary)] shadow-sm active:scale-95">
          <ArrowLeft className="size-5" />
        </button>
        <div className="min-w-0 flex-1">
          <button onClick={copyCode} className="flex items-center gap-2 font-mono text-fs-20 font-bold tracking-tight active:scale-95" aria-label="Copy tracking code">
            {shipment.tracking_code}
            {copied ? <Check className="size-4 text-emerald-500" /> : <Copy className="size-4 opacity-40" />}
          </button>
          <p className="text-fs-13 text-[var(--text-secondary)]">{isP2P ? 'Customer delivery' : shipment.type === 'agency' ? 'Agency package' : 'Marketplace order'} · booked {new Date(shipment.createdAt || logs[0]?.timestamp || since).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</p>
        </div>
        <button onClick={() => { fetchShipment(); fetchMessages(); }} aria-label="Refresh" className="grid size-11 shrink-0 place-items-center rounded-full bg-[var(--bg-primary)] text-[var(--text-secondary)] shadow-sm active:scale-95">
          <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        {/* Left: where it is and how it got there */}
        <div className="space-y-4">
          <section className={card}>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-fs-13 font-semibold text-[var(--text-secondary)]"><span className={`size-2.5 rounded-full ${TONE_DOT[info.tone]}`} />Status</p>
                <h2 className="mt-1 text-fs-28 font-bold leading-tight tracking-tight">{info.label}</h2>
                <p className="mt-1 text-fs-13 text-[var(--text-secondary)]">Since {new Date(since).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</p>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-fs-22 font-bold tabular-nums">{shipment.price?.toLocaleString()} <span className="text-fs-13 font-semibold text-[var(--text-secondary)]">XAF</span></p>
                <span className={`mt-1 inline-block rounded-full px-2.5 py-0.5 text-fs-12 font-semibold ${paid ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400' : 'bg-amber-500/12 text-amber-700 dark:text-amber-400'}`}>{paid ? 'Paid' : 'Not paid yet'}</span>
              </div>
            </div>
            <Stepper status={shipment.status} />
            {shipment.failure_reason && (
              <div className="mt-4 flex gap-2 rounded-2xl bg-rose-500/10 p-3 text-fs-13 text-rose-700 dark:text-rose-300">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" /><span><b>What went wrong:</b> {shipment.failure_reason}</span>
              </div>
            )}
            {shipment.proof_of_delivery?.timestamp && (
              <div className="mt-4 rounded-2xl bg-emerald-500/10 p-3 text-fs-13">
                <p className="flex items-center gap-2 font-semibold text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="size-4" /> Delivered {new Date(shipment.proof_of_delivery.timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</p>
                {shipment.proof_of_delivery.receiver_name && <p className="mt-1">Received by <b>{shipment.proof_of_delivery.receiver_name}</b></p>}
                {shipment.proof_of_delivery.note && <p className="mt-0.5 text-[var(--text-secondary)]">{shipment.proof_of_delivery.note}</p>}
                {shipment.proof_of_delivery.image_url && <img src={shipment.proof_of_delivery.image_url} alt="Proof of delivery" className="mt-2 max-h-48 w-full rounded-xl object-cover" />}
              </div>
            )}
          </section>

          <div className="lg:hidden">{nextStep}</div>

          {/* Map, stops and route */}
          <ShipmentPlan shipmentId={shipment._id} url={`/logistics/shipments/${shipment._id}/plan`} title="Route" card />

          {/* What is inside */}
          <section className={card}>
            <h3 className="flex items-center gap-2 text-fs-15 font-bold"><Package className="size-4 text-[var(--accent)]" /> {isP2P ? 'Package' : 'Order'}</h3>
            {pkg ? (
              <div className="mt-3 space-y-2">
                {pkg.description && <p className="text-fs-15">{pkg.description}</p>}
                <div className="flex flex-wrap gap-2 text-fs-13">
                  {pkg.category && <span className="rounded-full bg-[var(--bg-secondary)] px-3 py-1 capitalize">{pkg.category}</span>}
                  {pkg.weight_tier && <span className="rounded-full bg-[var(--bg-secondary)] px-3 py-1">{SIZE_LABEL[pkg.weight_tier] || pkg.weight_tier.replace(/_/g, ' ')}</span>}
                  {pkg.declared_value > 0 && <span className="rounded-full bg-[var(--bg-secondary)] px-3 py-1">Worth {pkg.declared_value.toLocaleString()} XAF</span>}
                </div>
              </div>
            ) : order ? (
              <div className="mt-3 space-y-1 text-fs-14">
                <p>{summarizeLineItems(order)}</p>
                <p className="text-fs-13 text-[var(--text-secondary)]">
                  {order.total_amount ? `Order total ${order.total_amount.toLocaleString()} XAF` : ''}{order.shipping_fee ? ` · shipping ${order.shipping_fee.toLocaleString()} XAF` : ''}
                </p>
              </div>
            ) : <p className="mt-3 text-fs-13 text-[var(--text-secondary)]">No details given.</p>}
          </section>

          {/* History */}
          {logs.length > 0 && (
            <section className={card}>
              <h3 className="flex items-center gap-2 text-fs-15 font-bold"><Clock className="size-4 text-[var(--accent)]" /> History</h3>
              <ol className="mt-4">
                {[...logs].reverse().slice(0, showTimeline ? undefined : 4).map((log, i, arr) => (
                  <li key={i} className="flex gap-3">
                    <div className="flex flex-col items-center">
                      <span className={`mt-1.5 size-2.5 shrink-0 rounded-full ${i === 0 ? TONE_DOT[statusInfo(log.status).tone] : 'bg-[var(--glass-border)]'}`} />
                      {i < arr.length - 1 && <span className="my-1 w-px flex-1 bg-[var(--glass-border)]" />}
                    </div>
                    <div className="min-w-0 flex-1 pb-4">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                        <p className={`text-fs-14 ${i === 0 ? 'font-semibold' : 'text-[var(--text-secondary)]'}`}>{statusInfo(log.status).label}</p>
                        <p className="text-fs-12 tabular-nums text-[var(--text-secondary)]">{new Date(log.timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</p>
                      </div>
                      {log.note && <p className="mt-0.5 text-fs-13 text-[var(--text-secondary)]">{log.note}</p>}
                    </div>
                  </li>
                ))}
              </ol>
              {logs.length > 4 && (
                <button type="button" onClick={() => setShowTimeline(!showTimeline)} className="text-fs-13 font-semibold text-[var(--accent)]">
                  {showTimeline ? 'Show less' : `Show all ${logs.length} updates`}
                </button>
              )}
            </section>
          )}
        </div>

        {/* Right: what to do now, who is involved, messages */}
        <div className="space-y-4 lg:sticky lg:top-4">
          <div className="hidden lg:block">{nextStep}</div>

          {/* Who carries it */}
          <AssignRiderPanel shipment={shipment} onChanged={fetchShipment} inline />

          {people.length > 0 && (
            <section className={card}>
              <h3 className="text-fs-15 font-bold">People</h3>
              <ul className="mt-2 divide-y divide-[var(--glass-border)]">
                {people.map((p) => (
                  <li key={p.role} className="flex items-center gap-3 py-3">
                    {p.logo
                      ? <img src={p.logo} alt="" className="size-10 shrink-0 rounded-full object-cover" />
                      : <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[var(--bg-secondary)] text-fs-14 font-bold">{(p.name || '?').charAt(0).toUpperCase()}</span>}
                    <div className="min-w-0 flex-1">
                      <p className="text-fs-12 text-[var(--text-secondary)]">{p.role}</p>
                      <p className="truncate text-fs-14 font-semibold">{p.name || '—'}</p>
                    </div>
                    {p.phone && (
                      <div className="flex shrink-0 gap-1.5">
                        <a href={`tel:${p.phone}`} aria-label={`Call ${p.name}`} className="grid size-10 place-items-center rounded-full bg-[var(--bg-secondary)] text-[var(--accent)]"><Phone className="size-4" /></a>
                        <a href={waLink(p.phone)} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${p.name}`} className="grid size-10 place-items-center rounded-full bg-[#25D366]/12 text-[#128C7E]"><MessageCircle className="size-4" /></a>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Messages on this delivery */}
          <section className={card}>
            <h3 className="flex items-center gap-2 text-fs-15 font-bold">
              Messages
              {messages.length > 0 && <span className="rounded-full bg-[var(--accent)]/12 px-2 text-fs-12 text-[var(--accent)]">{messages.length}</span>}
            </h3>
            <div className="mt-3 max-h-72 space-y-2 overflow-y-auto">
              {messages.length === 0
                ? <p className="py-4 text-center text-fs-13 text-[var(--text-secondary)]">No messages yet.</p>
                : messages.map((msg, i) => (
                  <div key={i} className="rounded-2xl bg-[var(--bg-secondary)] px-3.5 py-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="text-fs-12 font-semibold">{msg.sender_name || 'Unknown'}</p>
                      <p className="shrink-0 text-fs-11 text-[var(--text-secondary)]">{new Date(msg.timestamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</p>
                    </div>
                    <p className="mt-0.5 break-words text-fs-14">{msg.text}</p>
                  </div>
                ))}
              <div ref={messagesEndRef} />
            </div>
            <div className="mt-3 flex gap-2">
              <input value={messageInput} onChange={(e) => setMessageInput(e.target.value)} aria-label="Message"
                onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), sendMessage())}
                placeholder="Write a message" className={`${FIELD_CLS} flex-1`} />
              <button onClick={sendMessage} disabled={!messageInput.trim()} aria-label="Send"
                className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[var(--accent)] text-white disabled:opacity-30 active:scale-95">
                <Send className="size-4" />
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

/* ─── Main Page ─── */
function TrackingContent() {
  const user = useAuthStore((s) => s.user);
  const router = useRouter();
  const shipmentId = useSearchParams().get('shipment');

  // The shipment list lives on the dashboard; this page shows one shipment.
  useEffect(() => {
    if (user?.role === 'logistics' && !shipmentId) router.replace('/logistics/dashboard');
  }, [user?.role, shipmentId, router]);

  if (user?.role !== "logistics" || !shipmentId) return null;
  return (
    <div className="w-full min-w-0 bg-[var(--bg-secondary)] pb-[max(6rem,env(safe-area-inset-bottom,1.25rem))] text-[var(--text-primary)] lg:pb-12">
      <div className="mx-auto w-full max-w-6xl px-4 py-4 md:px-8 md:py-6">
        <ShipmentDetail shipmentId={shipmentId} onBack={() => router.push('/logistics/dashboard')} />
      </div>
    </div>
  );
}

export default function LogisticsTrackingPage() {
  return (
    <Suspense fallback={
      <div className="flex w-full min-h-screen items-center justify-center bg-[var(--bg-primary)]">
        <Loader2 className="size-8 animate-spin text-[var(--accent)] opacity-50" />
      </div>
    }>
      <TrackingContent />
    </Suspense>
  );
}
