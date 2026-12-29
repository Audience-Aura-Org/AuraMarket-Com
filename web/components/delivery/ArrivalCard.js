'use client';
/**
 * When the delivery will arrive, from the server's up-to-date `arrival`
 * (backend/services/arrival.service.js): live from the rider's GPS route, from the
 * road distance, or the agency's estimate before pickup. The minutes count down
 * on the device between refreshes; a time already passed reads "any minute now"
 * rather than "overdue", and a late delivery says so honestly.
 *
 * arrival: { at, minutes, basis, late, heading_to, status, promised_at, updated_at }
 */
import { useEffect, useState } from 'react';
import { CheckCircle2, Clock } from 'lucide-react';

const time = (d) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const day = (d) => {
  const date = new Date(d), now = new Date();
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  if (date.toDateString() === now.toDateString()) return 'today';
  if (date.toDateString() === tomorrow.toDateString()) return 'tomorrow';
  return date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
};
const span = (min) => {
  if (min < 60) return { value: String(min), unit: 'min' };
  const h = Math.floor(min / 60), m = min % 60;
  return { value: m ? `${h}h ${m}` : String(h), unit: m ? 'min' : h === 1 ? 'hour' : 'hours' };
};

const BASIS = {
  live: { label: 'Live', text: 'From the rider’s position and the road route' },
  route: { label: 'Estimate', text: 'From the road distance, updated as the delivery moves' },
  estimate: { label: 'Estimate', text: 'The agency’s usual delivery time. It updates once a rider is on the way' },
};

export default function ArrivalCard({ arrival, awaitingPayment = false }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const clock = setInterval(() => tick((n) => n + 1), 15000);
    return () => clearInterval(clock);
  }, []);
  // An unpaid Mobile Money booking has no courier yet: no arrival time to promise.
  if (awaitingPayment) {
    return (
      <section aria-label="Arrival time" className="flex items-start gap-3">
        <Clock className="mt-0.5 size-5 shrink-0 text-amber-600" />
        <div>
          <p className="text-fs-17 font-semibold text-[var(--text-primary)]">Waiting for payment</p>
          <p className="text-fs-12 text-[var(--text-secondary)]">The courier gets the delivery, and you get an arrival time once the payment is confirmed.</p>
        </div>
      </section>
    );
  }
  if (!arrival || arrival.basis === 'closed' || arrival.basis === 'unknown' || !arrival.at) return null;

  if (arrival.basis === 'delivered') {
    return (
      <div className="flex items-center gap-3">
        <CheckCircle2 className="size-6 shrink-0 text-emerald-600" />
        <div>
          <p className="text-fs-17 font-semibold text-[var(--text-primary)]">Delivered {day(arrival.at)} at {time(arrival.at)}</p>
          {arrival.late && arrival.promised_at && <p className="text-fs-12 text-[var(--text-secondary)]">Expected by {time(arrival.promised_at)}</p>}
        </div>
      </div>
    );
  }

  const left = Math.round((new Date(arrival.at).getTime() - Date.now()) / 60000);
  const soon = left <= 1;
  // Over a day away the date says it better than a count of hours.
  const far = left > 24 * 60;
  const { value, unit } = span(Math.max(1, left));
  const basis = BASIS[arrival.basis] || BASIS.route;
  const live = arrival.basis === 'live';
  const waiting = arrival.status === 'pending';
  return (
    <section aria-label="Arrival time">
      <div className="flex items-end gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-fs-13 text-[var(--text-secondary)]">
            {waiting ? 'Expected delivery' : 'Arriving'}
            <span className={`inline-flex items-center gap-1 text-fs-12 font-medium ${live ? 'text-emerald-600' : ''}`}>
              {live && <span className="relative flex size-1.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60" /><span className="relative inline-flex size-1.5 rounded-full bg-emerald-600" /></span>}
              {basis.label}
            </span>
          </p>
          <p className="text-fs-20 font-semibold leading-tight text-[var(--text-primary)]">
            {soon ? 'Any minute now' : `${day(arrival.at) === 'today' ? 'Around' : `${day(arrival.at)[0].toUpperCase()}${day(arrival.at).slice(1)}, around`} ${time(arrival.at)}`}
          </p>
        </div>
        {!soon && !far && (
          <p className="shrink-0 text-right tabular-nums">
            <span className={`text-4xl font-semibold tracking-tight ${arrival.late ? 'text-amber-600' : 'text-[var(--text-primary)]'}`}>{value}</span>
            <span className="ml-1 text-fs-13 text-[var(--text-secondary)]">{unit}</span>
          </p>
        )}
      </div>
      <p className="mt-2 text-fs-12 leading-snug text-[var(--text-secondary)]">
        {arrival.late
          ? <><b className="font-semibold text-amber-600">Running late.</b> {arrival.promised_at ? `It was expected by ${time(arrival.promised_at)}. ` : ''}{basis.text}.</>
          : <>{basis.text}.</>}
      </p>
    </section>
  );
}
