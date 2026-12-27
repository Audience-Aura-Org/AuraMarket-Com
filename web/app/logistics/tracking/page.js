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

const COLOR_STYLES = {
  amber:   { badge: 'bg-amber-500/10 text-amber-600 border-amber-500/20', dot: 'bg-amber-500' },
  blue:    { badge: 'bg-blue-500/10 text-blue-600 border-blue-500/20', dot: 'bg-blue-500' },
  indigo:  { badge: 'bg-indigo-500/10 text-indigo-600 border-indigo-500/20', dot: 'bg-indigo-500' },
  violet:  { badge: 'bg-violet-500/10 text-violet-600 border-violet-500/20', dot: 'bg-violet-500' },
  emerald: { badge: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20', dot: 'bg-emerald-500' },
  rose:    { badge: 'bg-rose-500/10 text-rose-600 border-rose-500/20', dot: 'bg-rose-500' },
  gray:    { badge: 'bg-gray-500/10 text-gray-600 border-gray-500/20', dot: 'bg-gray-500' },
};

/* ─── Progress Bar ─── */
function ProgressBar({ status }) {
  const idx = STATUS_FLOW.indexOf(status);
  const isFinal = ['delivered', 'failed', 'cancelled'].includes(status);
  const pct = status === 'delivered' ? 100 : isFinal ? 0 : Math.round((Math.max(0, idx) / (STATUS_FLOW.length - 1)) * 100);
  return (
    <div className="space-y-2">
      <div className="relative h-1.5 rounded-full bg-[var(--glass-border)]/40 overflow-hidden">
        <div className={`absolute inset-y-0 left-0 rounded-full transition-all duration-700 ${
          status === 'delivered' ? 'bg-emerald-500' : status === 'failed' ? 'bg-rose-500' : status === 'cancelled' ? 'bg-gray-400' : 'bg-[var(--accent)]'
        }`} style={{ width: `${pct}%` }} />
      </div>
      <div className="flex justify-between">
        {STATUS_FLOW.map((s, i) => {
          const reached = i <= idx && !['failed', 'cancelled'].includes(status);
          return (
            <div key={s} className="flex flex-col items-center gap-1">
              <div className={`size-2 rounded-full transition-all ${reached ? 'bg-[var(--accent)]' : 'bg-[var(--glass-border)]/50'}`} />
              <span className={`text-fs-10 font-bold tracking-tight ${reached ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}>
                {STEP_LABEL[s]}
              </span>
            </div>
          );
        })}
      </div>
    </div>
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

  const config = STATUS_CONFIG[shipment.status] || STATUS_CONFIG.pending;
  const colors = COLOR_STYLES[config.color] || COLOR_STYLES.blue;
  const transitions = ALLOWED_TRANSITIONS[shipment.status] || [];
  const isTerminal = ['delivered', 'cancelled', 'failed'].includes(shipment.status);
  const isP2P = shipment.type === 'p2p';
  const order = shipment.order_id;
  const addr = (a) => [a?.street, a?.quartier, a?.city].filter(Boolean).join(', ');

  return (
    <div className="space-y-3 pb-8">
      {/* Back + Header */}
      <div className="flex items-center gap-3 mb-2">
        <button onClick={onBack} className="size-10 rounded-xl bg-[var(--bg-secondary)] border border-[var(--glass-border)]/50 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--accent)] active:scale-95 transition-all shrink-0">
          <ArrowLeft className="size-4" />
        </button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <button onClick={copyCode} className="flex items-center gap-1.5 font-mono text-fs-15 font-bold text-[var(--accent)] active:scale-95">
              {shipment.tracking_code}
              {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3 opacity-40" />}
            </button>
            
          </div>
          <p className="text-fs-12 text-[var(--text-secondary)] mt-0.5">{isP2P ? 'Customer delivery' : shipment.type === 'agency' ? 'Agency package' : 'Marketplace order'}</p>
        </div>
        <button onClick={() => { fetchShipment(); fetchMessages(); }} className="size-10 rounded-xl border border-[var(--glass-border)]/50 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--accent)] active:scale-95 transition-all shrink-0">
          <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Status Card */}
      <div className="rounded-2xl bg-[var(--bg-primary)] shadow-sm p-4">
        <div className="flex items-center gap-3 mb-3">
          <div className={`size-10 rounded-xl ${colors.badge} border flex items-center justify-center shrink-0`}>
            <config.icon className="size-5" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-fs-17 font-bold text-[var(--text-primary)]">{statusInfo(shipment.status).label}</p>
            <p className="text-fs-12 text-[var(--text-secondary)]">Since {new Date(shipment.shipment_logs?.[shipment.shipment_logs.length - 1]?.timestamp || shipment.updatedAt).toLocaleString()}</p>
          </div>
          <div className="text-right shrink-0">
            <p className="text-fs-15 font-bold text-[var(--text-primary)]">{shipment.price?.toLocaleString()} XAF</p>
            <span className={`text-fs-11 font-bold px-1.5 py-0.5 rounded-md inline-block mt-0.5 ${
              shipment.payment_status === 'paid' ? 'bg-emerald-500/10 text-emerald-600' : 'bg-amber-500/10 text-amber-600'
            }`}>{shipment.payment_status === 'paid' ? 'Paid' : 'Unpaid'}</span>
          </div>
        </div>
        <ProgressBar status={shipment.status} />
      </div>

      {/* Who is delivering it: offer it to a rider, see the offer or the rider on it. */}
      <AssignRiderPanel shipment={shipment} onChanged={fetchShipment} inline />

      {/* ─── STATUS UPDATE ACTIONS ─── */}
      {transitions.length > 0 && (
        <div className="rounded-2xl border border-[var(--accent)]/20 bg-[var(--accent)]/5 p-4 space-y-3">
          <h4 className="text-fs-13 font-bold text-[var(--text-primary)] flex items-center gap-2">
            <Truck className="size-4 text-[var(--accent)]" />
            Update status
          </h4>

          {/* Quick action buttons */}
          {!pendingStatus && (
            <div className="flex flex-wrap gap-2">
              {transitions.map(t => {
                const tc = STATUS_CONFIG[t] || STATUS_CONFIG.pending;
                const tColors = COLOR_STYLES[tc.color] || COLOR_STYLES.blue;
                const needsConfirm = ['delivered', 'failed', 'cancelled'].includes(t);
                return (
                  <button
                    key={t}
                    onClick={() => needsConfirm ? setPendingStatus(t) : updateStatus(t)}
                    disabled={updating}
                    className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-fs-13 font-bold transition-all active:scale-95 disabled:opacity-40 ${tColors.badge} hover:opacity-80`}
                  >
                    <tc.icon className="size-4" />
                    {ACTION_LABEL[t] || tc.label}
                  </button>
                );
              })}
            </div>
          )}

          {/* Confirmation form for delivered/failed/cancelled */}
          {pendingStatus && (
            <div className="space-y-2.5 rounded-xl bg-[var(--bg-primary)] border border-[var(--glass-border)]/30 p-3.5">
              <p className="text-fs-13 font-bold text-[var(--text-primary)]">
                {ACTION_LABEL[pendingStatus] || pendingStatus.replace(/_/g, ' ')}?
              </p>

              {pendingStatus === 'delivered' && (
                <input
                  value={receiverName}
                  onChange={e => setReceiverName(e.target.value)}
                  placeholder="Receiver's name"
                  className="w-full rounded-lg border border-[var(--glass-border)] bg-[var(--bg-secondary)] px-3 py-2 text-fs-13 outline-none focus:border-[var(--accent)]"
                />
              )}

              {pendingStatus === 'failed' && (
                <input
                  value={failureReason}
                  onChange={e => setFailureReason(e.target.value)}
                  placeholder="Reason for failure *"
                  className="w-full rounded-lg border border-rose-500/30 bg-[var(--bg-secondary)] px-3 py-2 text-fs-13 outline-none focus:border-rose-500"
                />
              )}

              <input
                value={statusNote}
                onChange={e => setStatusNote(e.target.value)}
                placeholder={pendingStatus === 'delivered' ? 'Delivery note / proof *' : 'Additional note (optional)'}
                className="w-full rounded-lg border border-[var(--glass-border)] bg-[var(--bg-secondary)] px-3 py-2 text-fs-13 outline-none focus:border-[var(--accent)]"
              />

              <div className="flex gap-2">
                <button
                  onClick={() => { setPendingStatus(null); setStatusNote(''); setFailureReason(''); setReceiverName(''); }}
                  className="flex-1 rounded-lg border border-[var(--glass-border)] py-2 text-fs-13 font-bold text-[var(--text-secondary)] active:scale-95"
                >
                  Cancel
                </button>
                <button
                  onClick={() => updateStatus(pendingStatus)}
                  disabled={updating}
                  className="flex-1 rounded-lg bg-[var(--accent)] py-2 text-fs-13 font-bold text-white active:scale-95 disabled:opacity-40 flex items-center justify-center gap-1.5"
                >
                  {updating ? <Loader2 className="size-3 animate-spin" /> : <CheckCircle2 className="size-3" />}
                  Confirm
                </button>
              </div>
            </div>
          )}

        </div>
      )}

      {/* Where to pick up and drop off: exact spot or quartier centre, the description
          the customer or store wrote, directions, phone, the road route and the rider. */}
      <ShipmentPlan shipmentId={shipment._id} url={`/logistics/shipments/${shipment._id}/plan`} title="Pickup & drop-off" />

      {/* Order / Package Info */}
      <div className="rounded-2xl bg-[var(--bg-primary)] shadow-sm p-4">
        <div className="flex items-center gap-2 mb-2.5">
          <Package className="size-4 text-[var(--accent)]" />
          <h4 className="text-fs-13 font-bold text-[var(--text-primary)]">{isP2P ? 'Package' : 'Order'}</h4>
        </div>
        {isP2P && shipment.package_details ? (
          <div className="flex flex-wrap gap-2">
            <span className="text-fs-12 font-semibold bg-[var(--bg-primary)] border border-[var(--glass-border)]/30 rounded-lg px-2.5 py-1.5 capitalize">{shipment.package_details.category}</span>
            {shipment.package_details.weight_tier && <span className="text-fs-12 font-semibold bg-[var(--bg-primary)] border border-[var(--glass-border)]/30 rounded-lg px-2.5 py-1.5">{({ light: 'Small', medium: 'Medium', heavy: 'Large', extra_heavy: 'XL' })[shipment.package_details.weight_tier] || shipment.package_details.weight_tier.replace(/_/g, ' ')}</span>}
            {shipment.package_details.declared_value > 0 && (
              <span className="text-fs-12 font-semibold bg-[var(--bg-primary)] border border-[var(--glass-border)]/30 rounded-lg px-2.5 py-1.5">{shipment.package_details.declared_value?.toLocaleString()} XAF</span>
            )}
            {shipment.package_details.description && (
              <p className="w-full text-fs-12 text-[var(--text-secondary)] mt-1">{shipment.package_details.description}</p>
            )}
          </div>
        ) : order ? (
          <div className="space-y-1.5">
            <p className="text-fs-13 text-[var(--text-secondary)]">{summarizeLineItems(order)}</p>
            <div className="flex flex-wrap gap-3 text-fs-12">
              {order.total_amount && <span className="font-semibold">Total: {order.total_amount?.toLocaleString()} XAF</span>}
              {order.shipping_fee && <span className="text-[var(--text-secondary)]">Shipping: {order.shipping_fee?.toLocaleString()} XAF</span>}
            </div>
          </div>
        ) : (
          <p className="text-fs-13 text-[var(--text-secondary)]">No details available</p>
        )}
      </div>

      {/* Parties (P2P) */}
      {isP2P && (
        <div className="grid grid-cols-2 gap-2.5">
          <div className="rounded-xl bg-[var(--bg-primary)] shadow-sm p-3">
            <p className="text-fs-11 font-bold text-emerald-600 mb-1.5">Sender</p>
            {(shipment.booked_by || shipment.guest_booker) ? (
              <>
                <p className="text-fs-13 font-bold text-[var(--text-primary)] truncate">{(shipment.booked_by || shipment.guest_booker)?.name || '—'}</p>
                {(shipment.booked_by || shipment.guest_booker)?.phone && (
                  <p className="text-fs-12 text-[var(--text-secondary)] truncate mt-0.5">{(shipment.booked_by || shipment.guest_booker).phone}</p>
                )}
              </>
            ) : <p className="text-fs-13 text-[var(--text-secondary)]">—</p>}
          </div>
          <div className="rounded-xl bg-[var(--bg-primary)] shadow-sm p-3">
            <p className="text-fs-11 font-bold text-rose-600 mb-1.5">Recipient</p>
            {shipment.other_party?.name ? (
              <>
                <p className="text-fs-13 font-bold text-[var(--text-primary)] truncate">{shipment.other_party.name}</p>
                {shipment.other_party.phone && (
                  <p className="text-fs-12 text-[var(--text-secondary)] truncate mt-0.5">{shipment.other_party.phone}</p>
                )}
              </>
            ) : <p className="text-fs-13 text-[var(--text-secondary)]">—</p>}
          </div>
        </div>
      )}

      {/* Vendor (marketplace) */}
      {!isP2P && shipment.vendor_id && (
        <div className="rounded-xl bg-[var(--bg-primary)] shadow-sm p-3 flex items-center gap-3">
          {shipment.vendor_id.branding?.logo && (
            <img src={shipment.vendor_id.branding.logo} className="size-9 rounded-xl object-cover" alt="" />
          )}
          <div className="min-w-0 flex-1">
            <p className="text-fs-13 font-bold text-[var(--text-primary)] truncate">{shipment.vendor_id.store_name}</p>
            {shipment.vendor_id.phone && <p className="text-fs-12 text-[var(--text-secondary)]">{shipment.vendor_id.phone}</p>}
          </div>
          <span className="text-fs-11 font-bold px-1.5 py-0.5 rounded-md bg-blue-500/10 text-blue-600">Vendor</span>
        </div>
      )}

      {/* ─── MESSAGES ─── */}
      <div className="rounded-2xl bg-[var(--bg-primary)] shadow-sm overflow-hidden">
        <button
          onClick={() => setShowMessages(!showMessages)}
          className="w-full flex items-center justify-between p-4 active:bg-white/[0.02] transition-colors"
        >
          <div className="flex items-center gap-2">
            <MessageCircle className="size-4 text-[var(--accent)]" />
            <h4 className="text-fs-13 font-bold text-[var(--text-primary)]">Messages</h4>
            {messages.length > 0 && (
              <span className="size-5 rounded-full bg-[var(--accent)]/10 text-[var(--accent)] text-fs-12 font-bold flex items-center justify-center">{messages.length}</span>
            )}
          </div>
          <ChevronDown className={`size-4 text-[var(--text-secondary)] transition-transform ${showMessages ? 'rotate-180' : ''}`} />
        </button>
        {showMessages && (
          <div className="px-4 pb-4 border-t border-[var(--glass-border)]/20">
            <div className="space-y-2 mb-3 max-h-72 overflow-y-auto pt-3">
              {messages.length === 0 ? (
                <p className="text-fs-13 text-[var(--text-secondary)] text-center py-6">No messages yet — start the conversation</p>
              ) : messages.map((msg, i) => (
                <div key={i} className="rounded-xl bg-[var(--bg-primary)] p-3">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <p className="text-fs-12 font-bold text-[var(--text-primary)]">{msg.sender_name || 'Unknown'}</p>
                    <p className="text-fs-11 text-[var(--text-secondary)] shrink-0">{new Date(msg.timestamp).toLocaleString()}</p>
                  </div>
                  <p className="text-fs-13 text-[var(--text-secondary)] leading-relaxed break-words">{msg.text}</p>
                </div>
              ))}
              <div ref={messagesEndRef} />
            </div>
            <div className="flex gap-2">
              <input
                value={messageInput}
                onChange={e => setMessageInput(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), sendMessage())}
                placeholder="Type a message..."
                className="flex-1 rounded-xl border border-[var(--glass-border)] bg-[var(--bg-primary)] px-3 py-2 text-fs-13 outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/20 placeholder:text-[var(--text-secondary)]"
              />
              <button
                onClick={sendMessage}
                disabled={!messageInput.trim()}
                className="size-9 shrink-0 rounded-xl bg-[var(--accent)] text-white disabled:opacity-30 flex items-center justify-center active:scale-95 transition-all"
              >
                <Send className="size-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Timeline - Collapsible */}
      {shipment.shipment_logs?.length > 0 && (
        <div className="rounded-2xl bg-[var(--bg-primary)] shadow-sm overflow-hidden">
          <button
            onClick={() => setShowTimeline(!showTimeline)}
            className="w-full flex items-center justify-between p-4 active:bg-white/[0.02] transition-colors"
          >
            <div className="flex items-center gap-2">
              <Clock className="size-4 text-[var(--accent)]" />
              <h4 className="text-fs-13 font-bold text-[var(--text-primary)]">Timeline</h4>
              <span className="text-fs-12 text-[var(--text-secondary)]">{shipment.shipment_logs.length} events</span>
            </div>
            <ChevronDown className={`size-4 text-[var(--text-secondary)] transition-transform ${showTimeline ? 'rotate-180' : ''}`} />
          </button>
          {showTimeline && (
            <div className="px-4 pb-4 border-t border-[var(--glass-border)]/20 pt-3">
              {[...shipment.shipment_logs].reverse().map((log, i, arr) => {
                const lc = STATUS_CONFIG[log.status] || STATUS_CONFIG.pending;
                const lColors = COLOR_STYLES[lc.color] || COLOR_STYLES.blue;
                const isFirst = i === 0;
                return (
                  <div key={i} className="flex items-start gap-3">
                    <div className="flex flex-col items-center shrink-0">
                      <div className={`size-2.5 rounded-full ${isFirst ? lColors.dot : 'bg-[var(--glass-border)]/50'}`} />
                      {i < arr.length - 1 && <div className="w-px h-7 bg-[var(--glass-border)]/30" />}
                    </div>
                    <div className="flex-1 min-w-0 pb-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className={`text-fs-12 font-bold capitalize ${isFirst ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}>
                          {log.status?.replace(/_/g, ' ')}
                        </p>
                        <p className="text-fs-11 text-[var(--text-secondary)] shrink-0">{new Date(log.timestamp).toLocaleString()}</p>
                      </div>
                      {log.note && <p className="text-fs-11 text-[var(--text-secondary)] mt-0.5">{log.note}</p>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Proof of delivery */}
      {shipment.proof_of_delivery?.timestamp && (
        <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-4">
          <div className="flex items-center gap-2 mb-2">
            <CheckCircle2 className="size-4 text-emerald-500" />
            <h4 className="text-fs-13 font-bold text-emerald-600">Proof of delivery</h4>
          </div>
          <div className="space-y-1 text-fs-13">
            {shipment.proof_of_delivery.receiver_name && <p className="text-[var(--text-secondary)]">Received by: <strong className="text-[var(--text-primary)]">{shipment.proof_of_delivery.receiver_name}</strong></p>}
            {shipment.proof_of_delivery.note && <p className="text-[var(--text-secondary)]">Note: {shipment.proof_of_delivery.note}</p>}
            <p className="text-emerald-600 font-semibold">{new Date(shipment.proof_of_delivery.timestamp).toLocaleString()}</p>
            {shipment.proof_of_delivery.image_url && <img src={shipment.proof_of_delivery.image_url} alt="Proof" className="mt-2 rounded-xl max-h-40 object-cover w-full" />}
          </div>
        </div>
      )}

      {/* Failure info */}
      {shipment.failure_reason && (
        <div className="rounded-2xl border border-rose-500/20 bg-rose-500/5 p-4">
          <div className="flex items-center gap-2 mb-1">
            <AlertTriangle className="size-4 text-rose-500" />
            <h4 className="text-fs-13 font-bold text-rose-600">What went wrong</h4>
          </div>
          <p className="text-fs-13 text-rose-600">{shipment.failure_reason}</p>
        </div>
      )}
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
      <div className="mx-auto w-full max-w-3xl px-4 py-4 md:px-8">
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
