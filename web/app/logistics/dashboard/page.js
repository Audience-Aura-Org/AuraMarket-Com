"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Package, Plus, RefreshCw, Search, ChevronLeft, ChevronRight, AlertTriangle, Bike, Wallet, Map as MapIcon } from "lucide-react";
import api from "@/services/api";
import { useAuthStore } from "@/hooks/useAuth";
import { useWalletBalance } from "@/hooks/useWalletBalance";
import { statusInfo, shipmentRow, DASHBOARD_TABS } from "@/lib/shipmentView";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 12;
const DASHBOARD_POLL_MS = 90_000;

const TONE = {
  amber: "bg-amber-500/12 text-amber-700 dark:text-amber-400",
  blue: "bg-sky-500/12 text-sky-700 dark:text-sky-400",
  green: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
  red: "bg-rose-500/12 text-rose-700 dark:text-rose-400",
  gray: "bg-[var(--bg-secondary)] text-[var(--text-secondary)]",
};
const DOT = { amber: "bg-amber-500", blue: "bg-sky-500", green: "bg-emerald-500", red: "bg-rose-500", gray: "bg-slate-400" };

const money = (n) => `${Number(n || 0).toLocaleString()} XAF`;
const shortDate = (d) => {
  if (!d) return "";
  const date = new Date(d);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};
const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
};

export default function LogisticsDashboard() {
  const user = useAuthStore((s) => s.user);
  const router = useRouter();
  const { displayedBalance: walletBalance } = useWalletBalance();
  const [shipments, setShipments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [tab, setTab] = useState("open");
  const [shipmentType, setShipmentType] = useState("all");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [counts, setCounts] = useState({ pending: 0, active: 0, delivered: 0 });
  // null = not known yet: never flash the subscription banner on a slow or failed check.
  const [subscription, setSubscription] = useState({ subscribed: null });
  const [lifetimeEarned, setLifetimeEarned] = useState(null);

  const fetchDashboard = useCallback(async (isBackground = false) => {
    try {
      if (!isBackground) setLoading(true);
      const params = { page, limit: PAGE_SIZE, status: tab, sortBy: "order_placed" };
      if (shipmentType !== "all") params.type = shipmentType;
      if (search) params.search = search;
      const [shipRes, subRes, walletRes] = await Promise.all([
        api.get("/logistics/shipments/firm", { params }),
        api.get("/subscriptions/me", { params: { role: "logistics" }, skipClientCache: true, silent: true }).catch(() => null),
        api.get("/wallet", { skipClientCache: true }).catch(() => null),
      ]);
      if (walletRes?.data?.success) setLifetimeEarned(Number(walletRes.data.data?.totals?.earned) || 0);
      if (shipRes.data.success) {
        const payload = shipRes.data.data?.shipments ?? shipRes.data.shipments ?? [];
        setShipments(payload);
        setTotal(shipRes.data.total ?? payload.length);
        setPages(shipRes.data.pages ?? 1);
        const m = shipRes.data.meta?.counts;
        setCounts({ pending: m?.pending ?? 0, active: m?.active ?? 0, delivered: m?.delivered ?? 0 });
      }
      if (subRes?.data?.success) {
        const subData = subRes.data.data || {};
        setSubscription({ subscribed: subData.required === false ? true : (subData.subscribed ?? false) });
      }
    } catch (err) {
      console.error("Failed to fetch logistics dashboard:", err);
    } finally {
      if (!isBackground) setLoading(false);
    }
  }, [page, tab, shipmentType, search]);

  useEffect(() => {
    if (!user || user.role !== "logistics") return;
    const visible = () => typeof document === "undefined" || document.visibilityState === "visible";
    const poll = () => { if (visible()) fetchDashboard(true); };
    const onVisible = () => { if (document.visibilityState === "visible") fetchDashboard(true); };
    fetchDashboard();
    const interval = setInterval(poll, DASHBOARD_POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(interval); document.removeEventListener("visibilitychange", onVisible); };
  }, [user, fetchDashboard]);

  useEffect(() => { setPage(1); }, [tab, shipmentType, search]);

  // Search as the partner types, without a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setSearch(query.trim()), 350);
    return () => clearTimeout(t);
  }, [query]);

  if (user?.role !== "logistics") return null;

  const tabCount = { open: counts.pending + counts.active, pending: counts.pending, active: counts.active, delivered: counts.delivered };
  const rows = shipments.map(shipmentRow);

  return (
    <div className="w-full min-w-0 bg-[var(--bg-secondary)] pb-[max(6rem,env(safe-area-inset-bottom))] text-[var(--text-primary)] lg:pb-10">
      <div className="mx-auto w-full max-w-5xl space-y-5 px-4 pt-5 md:px-8 md:pt-8">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-fs-12 text-[var(--text-secondary)]">{greeting()}{user.name ? `, ${user.name.split(" ")[0]}` : ""}</p>
            <h1 className="text-fs-24 font-bold tracking-tight">Deliveries</h1>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={() => fetchDashboard()} aria-label="Refresh" className="grid size-11 place-items-center rounded-full bg-[var(--bg-primary)] text-[var(--text-secondary)] shadow-sm active:scale-95">
              <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <Link href="/logistics/packages" className="inline-flex h-11 items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-fs-13 font-semibold text-white shadow-sm active:scale-95">
              <Plus className="size-4" /> New package
            </Link>
          </div>
        </div>

        {subscription.subscribed === false && (
          <div className="flex flex-col gap-3 rounded-2xl bg-amber-500/10 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600" />
              <div>
                <p className="text-fs-14 font-semibold">You need a plan to receive deliveries</p>
                <p className="text-fs-12 text-[var(--text-secondary)]">Plans start at 500 XAF.</p>
              </div>
            </div>
            <button type="button" onClick={() => router.push("/subscribe?role=logistics")} className="h-10 rounded-full bg-amber-500 px-5 text-fs-13 font-semibold text-white">Get a plan</button>
          </div>
        )}

        {/* Key numbers */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="To pick up" value={counts.pending} tone="amber" onClick={() => setTab("pending")} active={tab === "pending"} />
          <Stat label="On the road" value={counts.active} tone="blue" onClick={() => setTab("active")} active={tab === "active"} />
          <Stat label="Delivered" value={counts.delivered} tone="green" onClick={() => setTab("delivered")} active={tab === "delivered"} />
          <Link href="/logistics/wallet" className="rounded-2xl bg-[var(--bg-primary)] p-4 shadow-sm active:scale-[0.98]">
            <p className="flex items-center gap-1.5 text-fs-12 text-[var(--text-secondary)]"><Wallet className="size-3.5" /> Wallet</p>
            <p className="mt-1 text-fs-20 font-bold tabular-nums">{money(walletBalance)}</p>
            <p className="mt-0.5 truncate text-fs-11 text-[var(--text-secondary)]">{lifetimeEarned == null ? "\u00a0" : `${money(lifetimeEarned)} earned`}</p>
          </Link>
        </div>

        {/* Quick links */}
        <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
          <Quick href="/logistics/riders" icon={Bike} label="Riders" />
          <Quick href="/logistics/tracking" icon={MapIcon} label="Live map" />
          <Quick href="/logistics/manifests" icon={Package} label="All shipments" />
          <Quick href="/logistics/pricing" icon={Wallet} label="Prices" />
        </div>

        {/* Shipments */}
        <section className="rounded-3xl bg-[var(--bg-primary)] shadow-sm">
          <div className="space-y-3 border-b border-[var(--glass-border)] p-4">
            <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none]" role="tablist">
              {DASHBOARD_TABS.map((t) => (
                <button key={t.key} type="button" role="tab" aria-selected={tab === t.status} onClick={() => setTab(t.status)}
                  className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-fs-13 font-semibold transition ${tab === t.status ? "bg-[var(--text-primary)] text-[var(--bg-primary)]" : "bg-[var(--bg-secondary)] text-[var(--text-secondary)]"}`}>
                  {t.label}
                  {tabCount[t.key] > 0 && <span className="tabular-nums opacity-70">{tabCount[t.key]}</span>}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <label className="relative min-w-0 flex-1">
                <span className="sr-only">Search by tracking code</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Tracking code" className="h-10 w-full rounded-full bg-[var(--bg-secondary)] pl-9 pr-3 text-fs-14 outline-none focus:ring-2 focus:ring-[var(--accent)]/30" />
              </label>
              <select value={shipmentType} onChange={(e) => setShipmentType(e.target.value)} aria-label="Type" className="h-10 rounded-full bg-[var(--bg-secondary)] px-3 text-fs-13 font-medium outline-none">
                <option value="all">All types</option>
                <option value="marketplace">Orders</option>
                <option value="p2p">Deliveries</option>
              </select>
            </div>
          </div>

          {loading && rows.length === 0 ? (
            <ul aria-label="Loading shipments">
              {[0, 1, 2, 3].map((i) => (
                <li key={i} className="flex items-center gap-3 border-b border-[var(--glass-border)] p-4 last:border-0">
                  <div className="size-2.5 rounded-full bg-[var(--bg-secondary)]" />
                  <div className="flex-1 space-y-2"><div className="h-3.5 w-1/2 rounded bg-[var(--bg-secondary)]" /><div className="h-3 w-3/4 rounded bg-[var(--bg-secondary)]" /></div>
                </li>
              ))}
            </ul>
          ) : rows.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <Package className="mx-auto mb-3 size-9 text-[var(--text-secondary)] opacity-40" />
              <p className="text-fs-14 font-semibold">{search ? "No shipment with that code" : "Nothing here right now"}</p>
              <p className="mt-1 text-fs-12 text-[var(--text-secondary)]">New deliveries show up here as soon as they are booked.</p>
            </div>
          ) : (
            <ul>
              {rows.map((r) => {
                const st = statusInfo(r.status);
                return (
                  <li key={r.id} className="border-b border-[var(--glass-border)] last:border-0">
                    <Link href={`/logistics/tracking?shipment=${r.id}`} className="flex items-start gap-3 p-4 transition hover:bg-[var(--bg-secondary)]/60 active:bg-[var(--bg-secondary)]">
                      <span className={`mt-1.5 size-2.5 shrink-0 rounded-full ${DOT[st.tone]}`} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-3">
                          <p className="truncate text-fs-14 font-semibold">{r.to}</p>
                          <p className="shrink-0 text-fs-14 font-semibold tabular-nums">{r.fee == null ? "—" : money(r.fee)}</p>
                        </div>
                        <p className="mt-0.5 truncate text-fs-12 text-[var(--text-secondary)]">From {r.from} · {r.what}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-fs-11">
                          <span className={`rounded-full px-2 py-0.5 font-semibold ${TONE[st.tone]}`}>{st.label}</span>
                          {r.needsRider && <span className="rounded-full bg-amber-500/12 px-2 py-0.5 font-semibold text-amber-700 dark:text-amber-400">Needs a rider</span>}
                          {!r.paid && r.fee != null && <span className="rounded-full bg-[var(--bg-secondary)] px-2 py-0.5 font-medium text-[var(--text-secondary)]">Not paid yet</span>}
                          <span className="text-[var(--text-secondary)]">{r.kind} · <span className="font-mono">{r.code}</span>{r.when ? ` · ${shortDate(r.when)}` : ""}</span>
                        </div>
                      </div>
                      <ChevronRight className="mt-1 size-4 shrink-0 text-[var(--text-secondary)] opacity-50" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}

          {pages > 1 && (
            <div className="flex items-center justify-between gap-3 border-t border-[var(--glass-border)] p-4 text-fs-12">
              <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))} className="inline-flex h-9 items-center gap-1 rounded-full bg-[var(--bg-secondary)] px-3 font-semibold disabled:opacity-40">
                <ChevronLeft className="size-4" /> Newer
              </button>
              <span className="tabular-nums text-[var(--text-secondary)]">{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}</span>
              <button type="button" disabled={page >= pages || loading} onClick={() => setPage((p) => (p < pages ? p + 1 : p))} className="inline-flex h-9 items-center gap-1 rounded-full bg-[var(--bg-secondary)] px-3 font-semibold disabled:opacity-40">
                Older <ChevronRight className="size-4" />
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function Stat({ label, value, tone, onClick, active }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`rounded-2xl bg-[var(--bg-primary)] p-4 text-left shadow-sm transition active:scale-[0.98] ${active ? "ring-2 ring-[var(--accent)]/40" : ""}`}>
      <p className="flex items-center gap-1.5 text-fs-12 text-[var(--text-secondary)]"><span className={`size-2 rounded-full ${DOT[tone]}`} />{label}</p>
      <p className="mt-1 text-fs-24 font-bold tabular-nums">{value}</p>
    </button>
  );
}

function Quick({ href, icon: Icon, label }) {
  return (
    <Link href={href} className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-[var(--bg-primary)] px-4 text-fs-13 font-medium shadow-sm active:scale-95">
      <Icon className="size-4 text-[var(--accent)]" /> {label}
    </Link>
  );
}
