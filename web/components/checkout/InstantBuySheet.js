'use client';
/**
 * Instant Buy Now: one form, then pay by Mobile Money. The seller delivers;
 * buyers who want a delivery company use full checkout instead.
 *
 *   pay      where to deliver (saved place or search) · name · phone ·
 *            escrow switch · total · MoMo number · Pay
 *   waiting  approve the prompt on the phone (polls like checkout), can cancel
 *   done     order number; guests are invited to create an account
 *
 * Visitors without an account get a hidden guest session (lib/guestSession);
 * the order and payment use the normal checkout endpoints.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertCircle, Check, CheckCircle2, Loader2, Lock, ShieldCheck, Smartphone, Store, X } from 'lucide-react';
import { useAuthStore } from '@/hooks/useAuth';
import { clearGuestSession, ensureGuestSession } from '@/lib/guestSession';
import { authConfigFor, failInstantOrder, placeInstantOrder } from '@/lib/instantBuy';
import { initiateSmartCameroonCollection, pollTransactionStatus } from '@/services/paymentProvider';
import { detectPawaPayProvider, estimateMobileMoneyFee, useMobileMoneyFeeRates } from '@/lib/mobileMoneyFees';
import AddressField, { loadSavedAddresses, spotFromSaved } from '@/components/location/AddressField';
import NetworkLogo from '@/components/wallet/NetworkLogo';
import { FIELD, LABEL } from '@/lib/formStyles';

const fmt = (n) => Number(n || 0).toLocaleString('fr-CM');
const BUTTON = 'flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] px-4 text-fs-15 font-semibold text-white transition-opacity disabled:opacity-40';

export default function InstantBuySheet({ open, item, quantity = 1, variant, selectedOptions = [], fulfilmentType = null, onClose }) {
  const user = useAuthStore((s) => s.user);
  const feeRates = useMobileMoneyFeeRates();
  const needsAddress = !['pickup', 'dine_in'].includes(fulfilmentType);

  const [step, setStep] = useState('pay');
  const [phone, setPhone] = useState(user?.phone || '');
  const [spot, setSpot] = useState({});
  const [contact, setContact] = useState({ full_name: user?.name || '', phone: '' });
  const [escrow, setEscrow] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [orderIds, setOrderIds] = useState([]);
  const [paid, setPaid] = useState(0);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const edited = useRef(false);
  const stopPolling = useRef(null);
  const configRef = useRef({});

  useEffect(() => () => stopPolling.current?.(), []);

  // Signed-in buyers start from their default saved address.
  useEffect(() => {
    if (!open || !needsAddress || !user) return;
    let active = true;
    loadSavedAddresses().then((saved) => {
      if (!active || edited.current) return;
      const addresses = saved.filter(a=>a._id!=='vendor_pickup' && a.location?.lat!=null && a.location?.lng!=null && a.zone_id);
      const def = addresses.find(a=>a.isDefault) || addresses[0];
      if (!def) return;
      setSpot((s) => (s.quartier ? s : spotFromSaved(def)));
      setContact((c) => ({ full_name: c.full_name || def.recipient_name || '', phone: c.phone || def.contact_phone || '' }));
    });
    return () => { active = false; };
  }, [open, needsAddress, user]);

  const subtotal = Number(item?.price || 0) * quantity;
  const provider = detectPawaPayProvider(phone);
  const gateway = provider === 'ORANGE_MONEY_CMR' && !feeRates.pawapay_orange_enabled ? 'payunit' : 'pawapay';
  const total = useMemo(
    () => estimateMobileMoneyFee(subtotal, gateway, { provider, rates: feeRates }).grossAmount,
    [subtotal, gateway, provider, feeRates],
  );
  const contactPhone = contact.phone.trim() || phone.trim();
  const canPay = phone.replace(/\D/g, '').length >= 9 && (!needsAddress || Boolean(spot.quartier && spot.zone_id && spot.location)) && !busy;

  const pay = async () => {
    setBusy(true);
    setError('');
    try {
      const order = {
        productId: item.productId, quantity, variant, selected_options: selectedOptions,
        phone, escrow, fulfilment_type: fulfilmentType || undefined,
        address: needsAddress ? {
          quartier: spot.quartier, city: spot.city || undefined, zone_id: spot.zone_id || undefined,
          place_name: spot.place_name || undefined, landmark: spot.landmark || undefined, location: spot.location || undefined,
          full_name: contact.full_name.trim() || undefined, phone: contactPhone,
        } : null,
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
      setStep('waiting');
      stopPolling.current = pollTransactionStatus(res.gateway || gateway, reference, {
        onSuccess: () => setStep('done'),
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

  if (!open || !item) return null;
  const canClose = step !== 'waiting' && !busy;
  const orderRef = orderIds[0] ? `#${String(orderIds[0]).slice(-6).toUpperCase()}` : '';
  const checkoutHref = `/checkout?productId=${item.productId}&quantity=${quantity}`;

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
          <Steps step={step} />
        </header>

        {step === 'pay' && (
          <>
            <div className={BODY}>
              {needsAddress && (
                <section className="space-y-3 rounded-3xl border border-[var(--glass-border)] p-4">
                  <AddressField compact label="Delivery address" value={spot} showSaved={Boolean(user)}
                    onSearchStart={()=>{edited.current=true;}}
                    onChange={value=>{
                      edited.current=true;
                      setSpot(value);
                      if(value.address_id || spot.address_id) {
                        setContact({full_name:value.recipient_name || user?.name || '',phone:value.contact_phone || ''});
                      }
                    }} />
                  <details>
                    <summary className="cursor-pointer text-fs-12 font-semibold text-[var(--accent)]">
                      {contact.phone ? [contact.full_name,contact.phone].filter(Boolean).join(' / ') : 'Add recipient details (optional)'}
                    </summary>
                  <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
                    <div>
                      <label htmlFor="ib-name" className={LABEL}>Your name</label>
                      <input id="ib-name" value={contact.full_name} onChange={(e) => setContact((c) => ({ ...c, full_name: e.target.value }))} className={FIELD} autoComplete="name" />
                    </div>
                    <div>
                      <label htmlFor="ib-contact" className={LABEL}>Phone</label>
                      <input id="ib-contact" type="tel" inputMode="tel" value={contact.phone} onChange={(e) => setContact((c) => ({ ...c, phone: e.target.value }))} placeholder={phone || '6XX XX XX XX'} className={FIELD} autoComplete="tel" />
                    </div>
                  </div>
                  </details>
                  <p className="flex items-start gap-2 rounded-2xl bg-[var(--bg-secondary)] px-3 py-2.5 text-fs-12 text-[var(--text-secondary)]">
                    <Store className="mt-0.5 size-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <span><span className="font-semibold text-[var(--text-primary)]">Seller delivers.</span> Want a delivery company instead?{' '}
                      <Link href={checkoutHref} className="whitespace-nowrap font-semibold text-[var(--accent)]">Go to checkout</Link></span>
                  </p>
                </section>
              )}

              <button type="button" role="switch" aria-checked={escrow} onClick={() => setEscrow((v) => !v)}
                className={`flex w-full items-center gap-3 rounded-3xl border p-4 text-left transition-colors ${escrow ? 'border-[var(--accent)] bg-[var(--accent)]/5' : 'border-[var(--glass-border)]'}`}>
                <span className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${escrow ? 'bg-[var(--accent)] text-white' : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)]'}`}><ShieldCheck className="size-4" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-fs-14 font-semibold">Protect with escrow</span>
                  <span className="block text-fs-12 text-[var(--text-secondary)]">{escrow ? 'We hold your money until you confirm delivery.' : 'The seller is paid as soon as you pay.'}</span>
                </span>
                <span className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${escrow ? 'bg-[var(--accent)]' : 'bg-[var(--glass-border)]'}`} aria-hidden="true">
                  <span className={`size-5 rounded-full bg-white shadow transition-transform ${escrow ? 'translate-x-5' : ''}`} />
                </span>
              </button>

              <div className="rounded-3xl border border-[var(--glass-border)] p-4">
                <div className="flex gap-3">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent)]/10 text-[var(--accent)]"><Smartphone className="size-4" /></span>
                  <div className="min-w-0 flex-1">
                    <label htmlFor="ib-phone" className={LABEL}>Mobile Money number</label>
                    <div className="relative">
                      <input id="ib-phone" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="6XX XX XX XX" className={`${FIELD} pr-14 tabular-nums`} />
                      <NetworkLogo phone={phone} />
                    </div>
                  </div>
                </div>
              </div>

              <dl className="space-y-2 rounded-3xl bg-[var(--bg-secondary)] p-4 text-fs-13 tabular-nums">
                <Line label={`Items (${quantity})`} value={`${fmt(subtotal)} XAF`} />
                {needsAddress && <Line label="Delivery" value="Arranged by the seller" />}
                {total > subtotal && <Line label="Mobile Money fee" value={`${fmt(total - subtotal)} XAF`} />}
                <div className="flex items-baseline justify-between gap-3 border-t border-[var(--glass-border)] pt-2.5">
                  <dt className="font-semibold">Total</dt>
                  <dd className="text-fs-18 font-bold">{fmt(total)} XAF</dd>
                </div>
              </dl>
            </div>
            <footer className={FOOTER}>
              {error && <p className={ERROR} role="alert">{error}</p>}
              {needsAddress && (!spot.quartier || !spot.zone_id || !spot.location) && <p className="mb-2.5 text-center text-fs-12 text-[var(--text-secondary)]">Choose where to deliver to continue.</p>}
              <button type="button" onClick={pay} disabled={!canPay} className={BUTTON}>
                {busy ? <Loader2 className="size-5 animate-spin" /> : <><Lock className="size-4" aria-hidden="true" />{`Pay ${fmt(total)} XAF`}</>}
              </button>
              <p className="mt-2.5 text-center text-fs-11 text-[var(--text-secondary)]">
                Mobile Money fee included.{' '}
                <Link href={checkoutHref} className="whitespace-nowrap font-semibold text-[var(--accent)]">More payment options</Link>
              </p>
            </footer>
          </>
        )}

        {step === 'waiting' && (
          <>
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
          </>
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

        {step === 'done' && (
          <>
            <div className={`${BODY} py-10 text-center`}>
              <span className="mx-auto flex size-20 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-500"><CheckCircle2 className="size-10" /></span>
              <div>
                <p className="text-fs-20 font-semibold">Order placed</p>
                <p className="mt-1 text-fs-13 text-[var(--text-secondary)] tabular-nums">Payment confirmed · {fmt(paid)} XAF</p>
                <p className="mt-1 text-fs-13 text-[var(--text-secondary)]">Order {orderRef} · the seller has been told and will arrange delivery.</p>
                {escrow && <p className="mx-auto mt-3 flex max-w-xs items-center justify-center gap-1.5 text-fs-12 font-medium text-[var(--accent)]"><ShieldCheck className="size-4" aria-hidden="true" />Held in escrow until you confirm delivery.</p>}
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
const ERROR = 'mb-3 rounded-2xl bg-red-500/10 px-3.5 py-2.5 text-fs-12 font-medium text-red-600 dark:text-red-400';

/** Pay → Approve → Done. */
function Steps({ step }) {
  const labels = ['Pay', 'Approve', 'Done'];
  const current = { pay: 0, failed: 1, waiting: 1, done: 2 }[step];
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

function Line({ label, value }) {
  return <div className="flex justify-between gap-3"><dt className="text-[var(--text-secondary)]">{label}</dt><dd className="font-medium">{value}</dd></div>;
}
