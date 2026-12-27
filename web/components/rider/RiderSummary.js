"use client";
/**
 * Rider: today at a glance and earnings (GET /riders/me/summary), with a link to
 * the full history. Earnings show only once the agency has set a pay rate.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Banknote, ChevronRight, History, Wallet } from "lucide-react";
import api from "@/services/api";

const xaf = (n) => `${Number(n || 0).toLocaleString()} XAF`;
const rateText = (r) => (r?.mode === "percent" ? `${r.value}% of each delivery fee` : r?.mode === "fixed" ? `${xaf(r.value)} per delivery` : null);

function Tile({ label, value, tone = "" }) {
  return (
    <div className="rounded-2xl bg-[var(--bg-secondary)] px-3 py-2.5">
      <p className="text-fs-10 text-[var(--text-secondary)]">{label}</p>
      <p className={`mt-0.5 text-fs-15 font-bold tabular-nums ${tone}`}>{value}</p>
    </div>
  );
}

export default function RiderSummary({ refreshKey, showCash = false, compact = false }) {
  const [data, setData] = useState(null);
  const load = useCallback(async () => {
    try { const res = await api.get("/riders/me/summary", { skipClientCache: true }); setData(res.data?.data || null); } catch { /* keep last */ }
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load, refreshKey]);

  if (!data?.today || !data?.earnings) return null; // nothing (or an unexpected reply) to show yet
  const paid = Boolean(data.pay_rule || data.earnings.earned || data.earnings.paid);
  const total = (
    <div className="relative isolate overflow-hidden rounded-[28px] bg-gradient-to-br from-[#102922] via-[#114635] to-[#136947] p-5 text-white shadow-lg shadow-emerald-950/10">
      <div aria-hidden="true" className="absolute -right-16 -top-28 -z-10 size-72 rounded-full border-[32px] border-white/5 ring-[24px] ring-white/5" />
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-fs-13 font-semibold text-emerald-100"><Wallet className="size-4" /> Total earnings</span>
        {compact && <span className="inline-flex items-center rounded-full bg-white/10 px-3 py-1.5 text-fs-12">Details <ChevronRight className="size-4" /></span>}
      </div>
      <p className="mt-2 break-words text-3xl font-bold tracking-tight tabular-nums">{paid ? xaf(data.earnings.earned) : 'Rate not set'}</p>
      <p className="mt-1 text-fs-11 text-emerald-100">{paid ? 'All time with this agency' : 'Ask your agency to set a delivery rate.'}</p>
      <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-white/20 pt-4">
        {[['Paid to you', data.earnings.paid], ['Still owed', data.earnings.owed]].map(([label, value]) => (
          <div key={label}><dt className="text-fs-12 text-emerald-100">{label}</dt><dd className="mt-1 text-fs-16 font-semibold tabular-nums">{paid ? xaf(value) : '—'}</dd></div>
        ))}
      </dl>
    </div>
  );
  if (compact) return (
    <Link href="/rider/earnings" className="block space-y-3">
      {total}
      <div className="grid grid-cols-2 gap-2">
        <Tile label="Delivered today" value={data.today.delivered} />
        <Tile label="Earned today" value={paid ? xaf(data.today.earned) : '—'} tone="text-[var(--accent)]" />
      </div>
    </Link>
  );
  return (
    <div className="space-y-3">
      {total}
      <section className="space-y-2.5 rounded-3xl border border-[var(--glass-border)] bg-[var(--bg-primary)] p-4">
        <p className="text-fs-13 font-semibold">Today</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Tile label="Delivered" value={data.today.delivered} />
          <Tile label="Couldn't deliver" value={data.today.failed} tone={data.today.failed ? "text-amber-600" : ""} />
          <Tile label="Offers missed" value={data.today.missed_offers} tone={data.today.missed_offers ? "text-amber-600" : ""} />
          <Tile label="Earned" value={paid ? xaf(data.today.earned) : "—"} tone={paid ? "text-emerald-600" : ""} />
        </div>
      </section>

      <section className="space-y-2.5 rounded-3xl border border-[var(--glass-border)] bg-[var(--bg-primary)] p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-fs-13 font-semibold"><Wallet className="size-4 text-[var(--accent)]" /> Earnings</p>
          {data.pay_rule && <span className="text-fs-10 text-[var(--text-secondary)]">{rateText(data.pay_rule)}</span>}
        </div>
        {paid ? (
          <>
            <div className="grid grid-cols-2 gap-2 ">
              <Tile label={`This week · ${data.week.delivered} deliveries`} value={xaf(data.week.earned)} />
              <Tile label={`This month · ${data.month.delivered}`} value={xaf(data.month.earned)} />
            </div>
            {data.daily?.length > 0 && <section className="space-y-3">
              <h3 className="text-fs-13 font-semibold">Last 7 days</h3>
              <div className="flex items-end gap-1">
                {data.daily.slice(-7).map(d => <div key={d.date} className="min-w-0 flex-1 text-center text-fs-10">
                  <span className="break-all">{d.earned.toLocaleString()}</span>
                  <div className="mx-auto my-1 w-2/3 rounded-t-md bg-emerald-500" style={{height:2+68*d.earned/Math.max(1,...data.daily.slice(-7).map(x=>x.earned))}} />
                  {new Date(d.date+'T12:00:00').toLocaleDateString(undefined,{weekday:'short'})}
                </div>)}
              </div>
              {data.month.delivered > 0 && <p className="text-fs-12">{xaf(Math.round(data.month.earned/data.month.delivered))} per delivery this month</p>}
            </section>}
            {!!data.payouts?.length && <details className="text-fs-12"><summary className="cursor-pointer font-semibold">Recent payouts</summary>
              {data.payouts.map(p => <div key={p._id} className="flex justify-between py-2"><span>{new Date(p.createdAt).toLocaleDateString()}</span><strong>{xaf(p.amount)}</strong></div>)}
            </details>}
            {data.earnings.last_paid_at && <p className="text-fs-10 text-[var(--text-secondary)]">Last payment recorded {new Date(data.earnings.last_paid_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}.</p>}
          </>
        ) : (
          <p className="text-fs-11 text-[var(--text-secondary)]">Your agency has not set a pay rate in Auradime yet, so earnings are not tracked here. Ask them how you are paid.</p>
        )}
        {showCash && data.cash_holding > 0 && (
          <p className="flex items-center gap-1.5 rounded-2xl bg-amber-500/10 px-3 py-2 text-fs-11 font-semibold text-amber-700"><Banknote className="size-4 shrink-0" /> You are holding {xaf(data.cash_holding)} cash for your agency.</p>
        )}
      </section>

      <Link href="/rider/history" className="flex items-center gap-3 rounded-3xl border border-[var(--glass-border)] bg-[var(--bg-primary)] p-4">
        <History className="size-5 text-[var(--accent)]" />
        <span className="min-w-0 flex-1"><span className="block text-fs-13 font-semibold">All my deliveries</span><span className="block text-fs-10 text-[var(--text-secondary)]">History with what you earned on each</span></span>
        <ChevronRight className="size-4 text-[var(--text-secondary)]" />
      </Link>
    </div>
  );
}
