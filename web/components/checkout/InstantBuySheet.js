'use client';
/**
 * Instant Buy Now: pay by Mobile Money first, give the delivery details after.
 *
 *   pay      area (prices the delivery) · delivery · total · MoMo number · Pay
 *   waiting  approve the prompt on the phone (polls like checkout)
 *   details  guests: name, phone, exact spot · signed-in: confirm saved address
 *   done     order number; guests are invited to create an account
 *
 * Visitors without an account get a hidden guest session (lib/guestSession);
 * the order and payment use the normal checkout endpoints.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, Check, CheckCircle2, ChevronDown, Loader2, Lock, MapPin, Smartphone, Truck, X } from 'lucide-react';
import api from '@/services/api';
import { useAuthStore } from '@/hooks/useAuth';
import { clearGuestSession, ensureGuestSession } from '@/lib/guestSession';
import { authConfigFor, failInstantOrder, placeInstantOrder, sendDeliveryDetails } from '@/lib/instantBuy';
import { initiateSmartCameroonCollection, pollTransactionStatus } from '@/services/paymentProvider';
import { detectPawaPayProvider, estimateMobileMoneyFee, useMobileMoneyFeeRates } from '@/lib/mobileMoneyFees';
import AddressField, { loadSavedAddresses, spotFromSaved } from '@/components/location/AddressField';
import NetworkLogo from '@/components/wallet/NetworkLogo';
import { FIELD, LABEL } from '@/lib/formStyles';

const SELLER = 'vendor_managed';
const fmt = (n) => Number(n || 0).toLocaleString('fr-CM');
// "Bépanda" matches "bepanda": lower case, accents dropped.
const fold = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const BUTTON = 'flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-4 text-fs-15 font-semibold text-white transition-opacity disabled:opacity-40';

export default function InstantBuySheet({ open, item, quantity = 1, variant, selectedOptions = [], fulfilmentType = null, onClose }) {
  const user = useAuthStore((s) => s.user);
  const feeRates = useMobileMoneyFeeRates();
  const needsAddress = !['pickup', 'dine_in'].includes(fulfilmentType);

  const [step, setStep] = useState('pay');
  const [zones, setZones] = useState([]);
  const [zoneId, setZoneId] = useState('');
  const [areaQuery, setAreaQuery] = useState('');
  const [pickingArea, setPickingArea] = useState(false);
  const [firms, setFirms] = useState([]);
  const [intercity, setIntercity] = useState(false);
  const [firmId, setFirmId] = useState(SELLER);
  const [choosing, setChoosing] = useState(false);
  const [phone, setPhone] = useState(user?.phone || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [orderIds, setOrderIds] = useState([]);
  const [paid, setPaid] = useState(0);
  const [details, setDetails] = useState({ full_name: user?.name || '', phone: '', spot: {} });
  const [confirmCancel, setConfirmCancel] = useState(false);
  const stopPolling = useRef(null);
  const configRef = useRef({});

  useEffect(() => () => stopPolling.current?.(), []);

  // Areas, and the saved default address for signed-in buyers.
  useEffect(() => {
    if (!open || !needsAddress) return;
    let active = true;
    api.get('/logistics/zones').then((res) => {
      if (!active) return;
      const list = (res?.data?.data?.zones || []).filter((z) => z.type === 'quartier');
      setZones(list);
      if (!user) return;
      loadSavedAddresses().then((saved) => {
        if (!active) return;
        const def = saved.find((a) => a.isDefault) || saved[0];
        if (!def) return;
        const match = list.find((z) => z.name.toLowerCase() === String(def.quartier || '').toLowerCase());
        if (match) setZoneId(match._id);
        setDetails((d) => ({ ...d, full_name: def.recipient_name || d.full_name, phone: def.contact_phone || d.phone, spot: spotFromSaved(def) }));
      });
    }).catch(() => {});
    return () => { active = false; };
  }, [open, needsAddress, user]);

  const zone = zones.find((z) => z._id === zoneId) || null;
  const [areaOpen, setAreaOpen] = useState(false);
  // Dropdown: every area when opened, narrowed as the buyer types.
  const areaMatches = useMemo(() => {
    const q = fold(areaQuery);
    const list = q ? zones.filter((z) => fold(z.name).includes(q) || fold(z.parent_id?.name).includes(q)) : zones;
    return [...list].sort((a, b) => a.name.localeCompare(b.name));
  }, [zones, areaQuery]);
  const showAreaList = areaOpen && areaMatches.length > 0;
  const pickArea = (id) => { setZoneId(id); setAreaQuery(''); setAreaOpen(false); setPickingArea(false); };

  // Delivery companies for the area. Distance-priced ones need the exact spot, so they stay in full checkout.
  useEffect(() => {
    if (!zone) return;
    let active = true;
    const params = new URLSearchParams({ vendor_ids: String(item?.vendorId || ''), quartier: zone.name, zone_id: zone._id });
    api.get(`/logistics/compatible-firms?${params}`).then((res) => {
      if (!active) return;
      const data = res?.data?.data || {};
      setIntercity(Boolean(data.is_intercity));
      // A delivery company first (cheapest); the seller ships only when none covers the area.
      const usable = (data.firms || [])
        .filter((f) => f.pricing_mode !== 'distance' && f.fee_estimate != null)
        .sort((a, b) => Number(a.fee_estimate) - Number(b.fee_estimate));
      setFirms(usable);
      setFirmId(usable[0]?._id || SELLER);
    }).catch(() => { if (active) setFirms([]); });
    return () => { active = false; };
  }, [zone, item?.vendorId]);

  const firm = firms.find((f) => f._id === firmId) || null;
  const subtotal = Number(item?.price || 0) * quantity;
  const delivery = firm ? Number(firm.fee_estimate || 0) : 0;
  const provider = detectPawaPayProvider(phone);
  const gateway = provider === 'ORANGE_MONEY_CMR' && !feeRates.pawapay_orange_enabled ? 'payunit' : 'pawapay';
  const total = useMemo(
    () => estimateMobileMoneyFee(subtotal + delivery, gateway, { provider, rates: feeRates }).grossAmount,
    [subtotal, delivery, gateway, provider, feeRates],
  );
  const canPay = phone.replace(/\D/g, '').length >= 9 && (!needsAddress || zone) && !intercity && !busy;

  const pay = async () => {
    setBusy(true);
    setError('');
    try {
      const order = {
        productId: item.productId, quantity, variant, selected_options: selectedOptions,
        area: zone ? { quartier: zone.name, zone_id: zone._id } : {}, logisticsCompanyId: firmId, phone,
        fulfilment_type: fulfilmentType || undefined,
      };
      const place = async () => {
        if (!user) await ensureGuestSession();
        configRef.current = authConfigFor(user);
        return placeInstantOrder(order, configRef.current);
      };
      let placed;
      try {
        placed = await place();
      } catch (err) {
        // A guest session the server no longer knows (expired, cleaned up): start a new one, once.
        if (user || err?.response?.status !== 401) throw err;
        clearGuestSession();
        placed = await place();
      }
      const ids = placed.orderIds;
      const config = configRef.current;
      setOrderIds(ids);
      const res = await initiateSmartCameroonCollection({ amount: total, currency: 'XAF', phone, country: 'CM', order_ids: ids }, config);
      const reference = res?.data?.reference || res?.data?.transaction_id;
      if (!res?.success || !reference) throw new Error(res?.message || 'The payment could not start.');
      setPaid(Number(res.data?.gross_amount) || total);
      setDetails((d) => ({ ...d, phone: d.phone || phone }));
      setStep('waiting');
      stopPolling.current = pollTransactionStatus(res.gateway || gateway, reference, {
        onSuccess: () => setStep(needsAddress ? 'details' : 'done'),
        onFailed: ({ reason } = {}) => fail(ids, reason || 'The payment was declined.'),
        onTimeout: () => fail(ids, 'The payment was not approved in time.'),
      }, 5000, 300000, config);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'The payment could not start.');
      setStep('pay');
    } finally {
      setBusy(false);
    }
  };

  // Stop waiting and close. The payment is NOT marked failed here: if the buyer
  // approves the prompt anyway, the money must still settle the order (a cancelled
  // payment would ignore that late approval). Unapproved prompts expire at the
  // provider and the server's stale-payment job cancels the order.
  const cancelWaiting = () => {
    stopPolling.current?.();
    stopPolling.current = null;
    setConfirmCancel(false);
    onClose?.();
  };

  const fail = (ids, reason) => {
    failInstantOrder(ids, reason, configRef.current);
    setError(reason);
    setStep('failed');
  };

  const sendDetails = async () => {
    setBusy(true);
    setError('');
    try {
      const { spot } = details;
      await sendDeliveryDetails(orderIds[0], {
        full_name: details.full_name.trim() || undefined,
        phone: details.phone.trim(),
        landmark: spot.landmark || undefined,
        place_name: spot.place_name || undefined,
        location: spot.location || undefined,
      }, configRef.current);
      setStep('done');
    } catch (err) {
      setError(err?.response?.data?.message || 'Could not save the address. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  if (!open || !item) return null;
  const canClose = step !== 'waiting' && !busy;
  const orderRef = orderIds[0] ? `#${String(orderIds[0]).slice(-6).toUpperCase()}` : '';

  return (
    <div className="fixed inset-0 z-[9500] flex items-end justify-center bg-black/60 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Buy now">
      <div className="absolute inset-0" onClick={() => canClose && onClose?.()} />
      <div className="relative flex max-h-[94%] w-full flex-col overflow-hidden rounded-t-[2rem] border border-[var(--glass-border)] bg-[var(--bg-primary)] font-poppins text-[var(--text-primary)] shadow-2xl sm:max-w-lg sm:rounded-[2rem] lg:max-w-xl">
        <header className="shrink-0 border-b border-[var(--glass-border)] px-5 pb-4 pt-3">
          <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--glass-border)] sm:hidden" aria-hidden="true" />
          <div className="flex items-center gap-3">
            {item.image && <img src={item.image} alt="" className="size-14 shrink-0 rounded-2xl object-cover ring-1 ring-[var(--glass-border)]" />}
            <div className="min-w-0 flex-1">
              <p className="truncate text-fs-15 font-semibold">{item.name}</p>
              <p className="text-fs-12 text-[var(--text-secondary)] tabular-nums">{quantity} × {fmt(item.price)} XAF</p>
            </div>
            {canClose && (
              <button type="button" onClick={onClose} aria-label="Close" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                <X className="size-5" />
              </button>
            )}
          </div>
          <Steps step={step} needsAddress={needsAddress} />
        </header>

        {step === 'pay' && (
          <>
            <div className={BODY}>
              <div className="divide-y divide-[var(--glass-border)] rounded-3xl border border-[var(--glass-border)]">
                {needsAddress && (
                  <Row icon={MapPin}>
                    {zone && !pickingArea ? (
                      // Saved or chosen area: shown, not asked again.
                      <div className="flex min-h-11 items-center justify-between gap-2">
                        <span className="min-w-0"><span className="block text-fs-11 text-[var(--text-secondary)]">Delivering to</span> <span className="block truncate text-fs-14 font-semibold">{zone.name}</span></span>
                        <button type="button" onClick={() => setPickingArea(true)} aria-label="Change area" className={CHANGE}>Change</button>
                      </div>
                    ) : (
                      <>
                        <label htmlFor="ib-area" className={LABEL}>Delivery area</label>
                        <div className="relative">
                          <input id="ib-area" type="text" value={areaQuery} onChange={(e) => { setAreaQuery(e.target.value); setAreaOpen(true); }} onFocus={() => setAreaOpen(true)} onClick={() => setAreaOpen(true)}
                            onKeyDown={(e) => { if (e.key === 'Escape') setAreaOpen(false); if (e.key === 'Enter' && areaMatches[0]) pickArea(areaMatches[0]._id); }}
                            placeholder="Choose or search your area" autoComplete="off" className={`${FIELD} pr-11`} role="combobox" aria-expanded={showAreaList} aria-controls="ib-area-list" />
                          <button type="button" tabIndex={-1} aria-label="Show areas" onClick={() => setAreaOpen((v) => !v)} className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-[var(--text-secondary)]">
                            <ChevronDown className={`size-4 transition-transform ${showAreaList ? 'rotate-180' : ''}`} />
                          </button>
                        </div>
                        {showAreaList && (
                          <div id="ib-area-list" role="listbox" aria-label="Areas" className="mt-2 max-h-56 overflow-y-auto overscroll-contain rounded-2xl border border-[var(--glass-border)] p-1">
                            {areaMatches.map((z) => (
                              <button key={z._id} type="button" role="option" aria-selected={z._id === zoneId} aria-label={z.name} onClick={() => pickArea(z._id)}
                                className={`flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3 text-left text-fs-13 hover:bg-[var(--bg-secondary)] ${z._id === zoneId ? 'bg-[var(--accent)]/10' : ''}`}>
                                <span className="font-medium">{z.name}</span>
                                {z.parent_id?.name && <span className="text-fs-11 text-[var(--text-secondary)]">{z.parent_id.name}</span>}
                              </button>
                            ))}
                          </div>
                        )}
                        {areaQuery.trim() && zones.length > 0 && areaMatches.length === 0 && (
                          <p className="mt-1.5 text-fs-12 text-[var(--text-secondary)]">No area found. Try another spelling.</p>
                        )}
                      </>
                    )}
                  </Row>
                )}

                {needsAddress && zone && !intercity && (
                  <Row icon={Truck}>
                    <div className="flex min-h-11 items-center justify-between gap-2">
                      <span className="min-w-0"><span className="block text-fs-11 text-[var(--text-secondary)]">Delivered by</span><span className="block text-fs-14 font-semibold">{firm ? `${firm.company_name} · ${fmt(delivery)} XAF` : 'Seller delivers'}</span></span>
                      {firms.length > 0 && <button type="button" onClick={() => setChoosing((v) => !v)} aria-expanded={choosing} className={CHANGE}>Change</button>}
                    </div>
                    {choosing && (
                      <div className="mt-2 space-y-2" role="radiogroup" aria-label="Delivery">
                        {[...firms, { _id: SELLER, company_name: 'Seller delivers', fee_estimate: 0 }].map((f) => (
                          <label key={f._id} className={`flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-2xl border px-3 text-fs-13 ${firmId === f._id ? 'border-[var(--accent)] bg-[var(--accent)]/5' : 'border-[var(--glass-border)]'}`}>
                            <span className="flex min-w-0 items-center gap-2.5 font-medium">
                              <input type="radio" name="ib-firm" checked={firmId === f._id} onChange={() => { setFirmId(f._id); setChoosing(false); }} aria-label={`${f.company_name} ${fmt(f.fee_estimate)} XAF`} className="size-4 shrink-0 accent-[var(--accent)]" />
                              <span className="truncate">{f.company_name}</span>
                            </span>
                            <span className="shrink-0 text-fs-12 tabular-nums text-[var(--text-secondary)]">{f._id === SELLER ? 'No agency fee' : `${fmt(f.fee_estimate)} XAF`}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </Row>
                )}

                <Row icon={Smartphone}>
                  <label htmlFor="ib-phone" className={LABEL}>Mobile Money number</label>
                  <div className="relative">
                    <input id="ib-phone" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="6XX XX XX XX" className={`${FIELD} pr-14 tabular-nums`} />
                    <NetworkLogo phone={phone} />
                  </div>
                </Row>
              </div>

              {intercity && (
                <p className="rounded-2xl bg-amber-500/10 p-3.5 text-fs-13 text-amber-700 dark:text-amber-400">
                  This area is in another city.{' '}
                  <Link href={`/checkout?productId=${item.productId}&quantity=${quantity}`} className="font-semibold underline">Continue in checkout</Link>
                </p>
              )}

              <dl className="space-y-2 rounded-3xl bg-[var(--bg-secondary)] p-4 text-fs-13 tabular-nums">
                <Line label={`Items (${quantity})`} value={`${fmt(subtotal)} XAF`} />
                {firm && <Line label="Delivery fee" value={`${fmt(delivery)} XAF`} />}
                {total > subtotal + delivery && <Line label="Mobile Money fee" value={`${fmt(total - subtotal - delivery)} XAF`} />}
                <div className="flex items-baseline justify-between gap-3 border-t border-[var(--glass-border)] pt-2.5">
                  <dt className="font-semibold">Total</dt>
                  <dd className="text-fs-18 font-bold">{fmt(total)} XAF</dd>
                </div>
              </dl>
            </div>
            <footer className={FOOTER}>
              {error && <p className={ERROR} role="alert">{error}</p>}
              <button type="button" onClick={pay} disabled={!canPay} className={BUTTON}>
                {busy ? <Loader2 className="size-5 animate-spin" /> : <><Lock className="size-4" aria-hidden="true" />{`Pay ${fmt(total)} XAF`}</>}
              </button>
              <p className="mt-2.5 text-center text-fs-11 text-[var(--text-secondary)]">
                {needsAddress ? 'You give the exact spot right after paying.' : 'Mobile Money fee included.'}{' '}
                <Link href={`/checkout?productId=${item.productId}&quantity=${quantity}`} className="whitespace-nowrap font-semibold text-[var(--accent)]">More payment options</Link>
              </p>
            </footer>
          </>
        )}

        {step === 'waiting' && (
          <div className={`${BODY} items-center py-10 text-center`}>
            <span className="relative mx-auto flex size-20 items-center justify-center rounded-full bg-[var(--accent)]/10 text-[var(--accent)]">
              <span className="absolute inset-0 animate-spin rounded-full border-2 border-transparent border-t-[var(--accent)] motion-reduce:animate-none" aria-hidden="true" />
              <Smartphone className="size-9" />
            </span>
            <div role="status">
              <p className="text-fs-17 font-semibold">Approve the prompt on your phone</p>
              <p className="mt-1 text-fs-13 text-[var(--text-secondary)] tabular-nums">{fmt(paid)} XAF to {phone}</p>
            </div>
            <p className="mx-auto max-w-xs rounded-2xl bg-[var(--bg-secondary)] px-4 py-3 text-fs-12 text-[var(--text-secondary)]">Enter your Mobile Money PIN on your phone. Keep this page open.</p>
          </div>
        )}
        {step === 'waiting' && (
          <footer className={FOOTER}>
            {confirmCancel ? (
              <div role="alertdialog" aria-label="Cancel payment" className="space-y-3">
                <p className="text-center text-fs-13"><span className="font-semibold">Cancel this payment?</span> Do not approve the prompt on your phone. If you already did, your payment still goes through and the order is placed.</p>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => setConfirmCancel(false)} className="min-h-12 rounded-2xl border border-[var(--glass-border)] text-fs-13 font-semibold">Keep waiting</button>
                  <button type="button" onClick={cancelWaiting} className="min-h-12 rounded-2xl bg-red-500/10 text-fs-13 font-semibold text-red-600 dark:text-red-400">Yes, cancel</button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmCancel(true)} className="min-h-12 w-full rounded-2xl border border-[var(--glass-border)] text-fs-13 font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]">Cancel</button>
            )}
          </footer>
        )}

        {step === 'failed' && (
          <>
            <div className={`${BODY} py-10 text-center`}>
              <span className="mx-auto flex size-20 items-center justify-center rounded-full bg-red-500/10 text-red-500"><AlertCircle className="size-9" /></span>
              <div>
                <p className="text-fs-17 font-semibold">Payment not completed</p>
                <p className="mt-1 text-fs-13 font-medium text-red-500" role="alert">{error}</p>
              </div>
            </div>
            <footer className={FOOTER}>
              <button type="button" onClick={() => { setError(''); setStep('pay'); }} className={BUTTON}>Try again</button>
            </footer>
          </>
        )}

        {step === 'details' && (
          <>
            <div className={BODY}>
              <p className="flex items-center gap-2.5 rounded-2xl bg-emerald-500/10 px-4 py-3 text-fs-13 font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
                <CheckCircle2 className="size-5 shrink-0" /> Payment confirmed · {fmt(paid)} XAF
              </p>
              <p className="text-fs-16 font-semibold">{user ? 'Check where we deliver.' : 'Where should we deliver?'}</p>
              <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
                <div>
                  <label htmlFor="ib-name" className={LABEL}>Your name</label>
                  <input id="ib-name" value={details.full_name} onChange={(e) => setDetails((d) => ({ ...d, full_name: e.target.value }))} className={FIELD} autoComplete="name" />
                </div>
                <div>
                  <label htmlFor="ib-contact" className={LABEL}>Phone</label>
                  <input id="ib-contact" type="tel" value={details.phone} onChange={(e) => setDetails((d) => ({ ...d, phone: e.target.value }))} className={FIELD} autoComplete="tel" />
                </div>
              </div>
              <AddressField label="Exact spot" value={details.spot} showSaved={Boolean(user)} onChange={(spot) => setDetails((d) => ({ ...d, spot }))} />
            </div>
            <footer className={FOOTER}>
              {error && <p className={ERROR} role="alert">{error}</p>}
              <button type="button" onClick={sendDetails} disabled={busy || !details.phone.trim()} className={BUTTON}>
                {busy ? <Loader2 className="size-5 animate-spin" /> : user ? 'Confirm address' : 'Send delivery details'}
              </button>
            </footer>
          </>
        )}

        {step === 'done' && (
          <>
            <div className={`${BODY} py-10 text-center`}>
              <span className="mx-auto flex size-20 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-500"><CheckCircle2 className="size-10" /></span>
              <div>
                <p className="text-fs-20 font-semibold">Order placed</p>
                <p className="mt-1 text-fs-13 text-[var(--text-secondary)]">Order {orderRef} · the seller has been told.</p>
              </div>
            </div>
            <footer className={FOOTER}>
              {user ? (
                <Link href={`/orders/${orderIds[0]}`} className={BUTTON}>View order</Link>
              ) : (
                <Link href="/login" className={BUTTON}>Create an account to keep your orders</Link>
              )}
              <button type="button" onClick={onClose} className="mt-1 min-h-11 w-full text-fs-13 font-semibold text-[var(--text-secondary)]">Close</button>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}

const BODY = 'flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-5';
const FOOTER = 'shrink-0 border-t border-[var(--glass-border)] px-5 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-4';
const CHANGE = 'min-h-11 shrink-0 px-2 text-fs-12 font-semibold text-[var(--accent)]';
const ERROR = 'mb-3 rounded-2xl bg-red-500/10 px-3.5 py-2.5 text-fs-12 font-medium text-red-600 dark:text-red-400';

/** Pay → Approve → Delivery (or Done when nothing is delivered). */
function Steps({ step, needsAddress }) {
  const labels = ['Pay', 'Approve', needsAddress ? 'Delivery' : 'Done'];
  const current = { pay: 0, failed: 1, waiting: 1, details: 2, done: 3 }[step];
  return (
    <ol className="mt-4 flex gap-2" aria-label="Progress">
      {labels.map((label, i) => (
        <li key={label} aria-current={i === current ? 'step' : undefined} className="flex-1">
          <span className={`block h-1 rounded-full ${step === 'failed' && i === 1 ? 'bg-red-500' : i <= current ? 'bg-[var(--accent)]' : 'bg-[var(--glass-border)]'}`} />
          <span className={`mt-1.5 flex items-center gap-1 text-fs-11 ${i === current ? 'font-semibold' : 'text-[var(--text-secondary)]'}`}>
            {i < current && <Check className="size-3.5 text-[var(--accent)]" aria-hidden="true" />}{label}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Row({ icon: Icon, children }) {
  return (
    <div className="flex gap-3 p-4">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent)]/10 text-[var(--accent)]"><Icon className="size-5" /></span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function Line({ label, value }) {
  return <div className="flex justify-between gap-3"><dt className="text-[var(--text-secondary)]">{label}</dt><dd className="font-medium">{value}</dd></div>;
}
