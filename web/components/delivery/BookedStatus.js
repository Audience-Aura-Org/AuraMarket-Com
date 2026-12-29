'use client';

/**
 * The screen after "Book": waiting for Mobile Money, declined, timed out, paid, or cash on delivery.
 * payment.state: 'waiting' | 'timeout' | 'cancelled' | 'failed' | 'paid' | 'cash'
 */
import { AlertCircle, CheckCircle2, Loader2, Package } from 'lucide-react';
import { PrimaryButton, QuietButton } from '@/components/plain';

const xaf = (n) => `${Number(n || 0).toLocaleString('en-US')} XAF`;

function Head({ icon, title, children }) {
  return (
    <section className="space-y-2 py-6 text-center">
      {icon}
      <h2 className="text-fs-20 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export default function BookedStatus({ booking, payment, onCheckAgain, onRetry, onPayCash, onEdit, onTrack, onAnother, busy = false }) {
  const { state } = payment || {};
  const sub = 'text-fs-13 text-[var(--text-secondary)]';

  if (state === 'failed') {
    return (
      <div className="space-y-4 pt-2">
        <Head icon={<AlertCircle className="mx-auto size-8 text-rose-600" />} title="Payment didn’t go through">
          <p className={sub}>{payment.reason}</p>
        </Head>
        <div className="space-y-2">
          <PrimaryButton onClick={onRetry} loading={busy} disabled={busy}>Try again</PrimaryButton>
          {onPayCash && <QuietButton className="w-full" onClick={onPayCash} disabled={busy}>Pay cash on delivery instead</QuietButton>}
          <QuietButton className="w-full" onClick={onEdit} disabled={busy}>Change details</QuietButton>
        </div>
      </div>
    );
  }

  const confirmed = state === 'paid' || state === 'cash' || state === 'cancelled';
  return (
    <div className="space-y-4 pt-2">
      {state === 'waiting' && (
        <Head icon={<Loader2 className="mx-auto size-8 animate-spin text-[var(--text-secondary)]" />} title="Approve on your phone">
          <p className={sub}>A Mobile Money prompt was sent. Enter your PIN to pay.</p>
          <p className="pt-2 text-fs-24 font-semibold tabular-nums">{xaf(payment.amount || booking.price)}</p>
        </Head>
      )}
      {(state === 'timeout' || state === 'cancelled') && (
        <Head icon={<AlertCircle className="mx-auto size-8 text-rose-600" />} title={state === 'cancelled' ? 'Delivery cancelled' : 'Payment not confirmed yet'}>
          <p className={sub}>{state === 'cancelled' ? 'Payment arrived after cancellation. Your refund is being reviewed.' : 'It may still go through. Check before booking again.'}</p>
          {state === 'timeout' && <QuietButton className="mt-2" onClick={onCheckAgain}>Check again</QuietButton>}
        </Head>
      )}
      {(state === 'paid' || state === 'cash') && (
        <Head icon={<CheckCircle2 className="mx-auto size-9 text-emerald-600" />} title="Booked · finding your rider">
          <p className={sub}>{state === 'cash' ? `Pay ${xaf(booking.price)} in cash at drop-off` : `${xaf(booking.gross_amount || booking.price)} paid`}</p>
        </Head>
      )}
      <div className="border-y border-[var(--glass-border)] py-4 text-center">
        <p className="text-fs-12 text-[var(--text-secondary)]">Tracking code</p>
        <p className="font-mono text-fs-18 font-semibold tracking-wider">{booking.tracking_code}</p>
      </div>
      <div className="space-y-2">
        <PrimaryButton onClick={onTrack}><Package className="size-4" /> Track</PrimaryButton>
        <QuietButton className="w-full" disabled={!confirmed && state !== 'timeout'} onClick={onAnother}>Book another</QuietButton>
      </div>
    </div>
  );
}
