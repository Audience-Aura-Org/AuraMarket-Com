'use client';

/**
 * Pay for a booking that already exists but is unpaid (the first Mobile Money prompt
 * failed or was ignored): a new prompt for the same booking, or cash on delivery.
 * Shown on Track a delivery to the person who booked (shipment.can_pay).
 */
import { useEffect, useRef, useState } from 'react';
import api from '@/services/api';
import { useAuthStore } from '@/hooks/useAuth';
import { resolveConfiguredCameroonMobileMoneyGateway } from '@/services/paymentProvider';
import { readPaymentCheck } from '@/lib/deliveryPayment';
import { FIELD, HINT } from '@/lib/formStyles';
import { Notice, PrimaryButton, QuietButton } from '@/components/plain';
import { Loader2 } from 'lucide-react';

const CM_PHONE = /^(?:(?:\+|00)?237)?6\d{8}$/;
const POLL_MS = 5000;
const MAX_CHECKS = 60; // about 5 minutes

export default function PayNow({ shipment, onPaid }) {
  const { user } = useAuthStore();
  const [phone, setPhone] = useState(user?.phone || '');
  const [stage, setStage] = useState('idle'); // idle | starting | waiting | cash
  const [error, setError] = useState('');
  const timer = useRef(null);
  useEffect(() => () => clearInterval(timer.current), []);

  const offer = shipment.cash_on_delivery_offer;
  const cashAllowed = Boolean(offer?.enabled && (!offer.max_amount || shipment.price <= offer.max_amount));
  const price = `${Number(shipment.price || 0).toLocaleString('en-US')} XAF`;

  const poll = (gateway, reference) => {
    clearInterval(timer.current);
    let checks = 0;
    timer.current = setInterval(async () => {
      checks += 1;
      const check = readPaymentCheck(await api.get(`/payments/${gateway}/verify/${reference}`, { skipClientCache: true }).then((res) => ({ res }), (err) => ({ err })));
      if (check.status === 'paid') { clearInterval(timer.current); setStage('idle'); onPaid?.(); }
      else if (check.status === 'failed') { clearInterval(timer.current); setStage('idle'); setError(check.reason); }
      else if (checks >= MAX_CHECKS) { clearInterval(timer.current); setStage('idle'); setError('Payment not confirmed yet. If you approved it, refresh in a minute before paying again.'); }
    }, POLL_MS);
  };

  const payMomo = async () => {
    setError('');
    const clean = phone.replace(/[()\s-]/g, '');
    if (!CM_PHONE.test(clean)) { setError('Enter a valid Cameroon Mobile Money number.'); return; }
    setStage('starting');
    try {
      const { gateway } = await resolveConfiguredCameroonMobileMoneyGateway(clean);
      const res = await api.post(`/p2p/${shipment._id}/pay`, { payment_method: gateway, momo_phone: clean });
      const payment = res.data?.data?.payment;
      if (!payment?.reference) throw new Error(res.data?.message || 'Could not start the payment. Try again.');
      setStage('waiting');
      poll(payment.gateway, payment.reference);
    } catch (e) {
      setStage('idle');
      setError(e.response?.data?.message || e.message || 'Could not start the payment. Try again.');
    }
  };

  const payCash = async () => {
    setError(''); setStage('cash');
    try {
      await api.post(`/p2p/${shipment._id}/pay`, { payment_method: 'cash_on_delivery' });
      setStage('idle');
      onPaid?.();
    } catch (e) {
      setStage('idle');
      setError(e.response?.data?.message || 'Could not switch to cash on delivery.');
    }
  };

  if (stage === 'waiting') {
    return (
      <section aria-label="Pay now" className="space-y-1 border-t border-[var(--glass-border)] py-5 text-center">
        <Loader2 className="mx-auto size-6 animate-spin text-[var(--text-secondary)]" />
        <p className="text-fs-16 font-semibold">Approve on your phone</p>
        <p className="text-fs-12 text-[var(--text-secondary)]">Enter your Mobile Money PIN to pay {price}.</p>
      </section>
    );
  }

  return (
    <section aria-label="Pay now" className="space-y-3 border-t border-[var(--glass-border)] py-5">
      <p className="text-fs-15 font-semibold">Pay for this delivery</p>
      <label htmlFor="pay-now-phone" className="sr-only">Mobile Money number</label>
      <input id="pay-now-phone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="6XX XXX XXX" className={`${FIELD} tabular-nums`} />
      <p className={HINT}>MTN MoMo or Orange Money. A Mobile Money fee may apply.</p>
      {error && <Notice tone="error">{error}</Notice>}
      <PrimaryButton onClick={payMomo} loading={stage === 'starting'} disabled={stage !== 'idle'}>Pay {price} with Mobile Money</PrimaryButton>
      {cashAllowed && <QuietButton className="w-full" onClick={payCash} disabled={stage !== 'idle'}>Pay cash on delivery instead</QuietButton>}
    </section>
  );
}
