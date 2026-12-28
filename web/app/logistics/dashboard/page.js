"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Package, Plus, RefreshCw, Search, ChevronLeft, ChevronRight, AlertTriangle, Bike, Wallet, Map as MapIcon } from "lucide-react";
import api from "@/services/api";
import { useAuthStore } from "@/hooks/useAuth";
import { useWalletBalance } from "@/hooks/useWalletBalance";
import { statusInfo, shipmentRow, DASHBOARD_TABS } from "@/lib/shipmentView";
import { Chip, Notice, PlainHeader, PlainList, PlainPage, PlainRow, QuietButton, StatusDot } from "@/components/plain";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 12;
const DASHBOARD_POLL_MS = 90_000;

const TONE_TEXT = {
  amber: "text-amber-600",
  blue: "text-sky-600",
  green: "text-emerald-600",
  red: "text-rose-600",
  gray: "text-[var(--text-secondary)]",
};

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
    <PlainPage wide className="flex-1 -mb-24 lg:-mb-8">
      <PlainHeader
        title="Deliveries"
        subtitle={`${greeting()}${user.name ? `, ${user.name.split(" ")[0]}` : ""}`}
        actions={<>
          <button type="button" onClick={() => fetchDashboard()} aria-label="Refresh" className="grid size-11 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] active:scale-95">
            <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
          </button>
          <Link href="/logistics/packages" className="inline-flex h-11 items-center gap-1.5 rounded-full bg-[var(--text-primary)] px-4 text-fs-13 font-semibold text-[var(--bg-primary)] active:scale-95">
            <Plus className="size-4" /> New package
          </Link>
        </>}
      />

      {subscription.subscribed === false && (
        <Notice className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600" />
            <div>
              <p className="text-fs-14 font-semibold text-[var(--text-primary)]">You need a plan to receive deliveries</p>
              <p className="text-fs-12">Plans start at 500 XAF.</p>
            </div>
          </div>
          <button type="button" onClick={() => router.push("/subscribe?role=logistics")} className="h-11 rounded-full border border-[var(--glass-border)] bg-[var(--bg-primary)] px-5 text-fs-13 font-semibold text-[var(--text-primary)]">Get a plan</button>
        </Notice>
      )}

      {/* Key numbers: tap one to filter the list */}
      <div className="grid grid-cols-3 gap-2">
        <Stat label="To pick up" value={counts.pending} tone="amber" onClick={() => setTab("pending")} active={tab === "pending"} />
        <Stat label="On the road" value={counts.active} tone="blue" onClick={() => setTab("active")} active={tab === "active"} />
        <Stat label="Delivered" value={counts.delivered} tone="green" onClick={() => setTab("delivered")} active={tab === "delivered"} />
      </div>

      <PlainList>
        <PlainRow href="/logistics/wallet" leading={<Wallet className="size-4 text-[var(--text-secondary)]" />} title="Wallet"
          sub={lifetimeEarned == null ? undefined : `${money(lifetimeEarned)} earned`} value={money(walletBalance)} chevron />
      </PlainList>

      {/* Quick links */}
      <nav aria-label="Shortcuts" className="-mx-4 flex gap-1 overflow-x-auto border-b border-[var(--glass-border)] px-2 pb-2 [scrollbar-width:none]">
        <Quick href="/logistics/riders" icon={Bike} label="Riders" />
        <Quick href="/logistics/map" icon={MapIcon} label="Live map" />
        <Quick href="/logistics/manifests" icon={Package} label="All shipments" />
        <Quick href="/logistics/pricing" icon={Wallet} label="Prices" />
      </nav>

      {/* Shipments */}
      <section aria-label="Shipments" className="pt-4">
        <div className="space-y-3">
          <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none]" role="tablist">
            {DASHBOARD_TABS.map((t) => (
              <Chip key={t.key} role="tab" selected={tab === t.status} onClick={() => setTab(t.status)}>
                {t.label}
                {tabCount[t.key] > 0 && <span className="tabular-nums opacity-70">{tabCount[t.key]}</span>}
              </Chip>
            ))}
          </div>
          <div className="flex gap-2">
            <label className="relative min-w-0 flex-1">
              <span className="sr-only">Search by tracking code</span>
              <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Tracking code" className="h-11 w-full rounded-full border border-[var(--glass-border)] bg-[var(--bg-secondary)] pl-10 pr-3 text-fs-14 outline-none focus:ring-2 focus:ring-[var(--text-primary)]/15" />
            </label>
            <select value={shipmentType} onChange={(e) => setShipmentType(e.target.value)} aria-label="Type" className="h-11 rounded-full border border-[var(--glass-border)] bg-[var(--bg-secondary)] px-3 text-fs-13 font-medium outline-none">
              <option value="all">All types</option>
              <option value="marketplace">Orders</option>
              <option value="p2p">Deliveries</option>
            </select>
          </div>
        </div>

        {loading && rows.length === 0 ? (
          <ul aria-label="Loading shipments" className="mt-2 divide-y divide-[var(--glass-border)]">
            {[0, 1, 2, 3].map((i) => (
              <li key={i} className="flex items-center gap-3 py-4">
                <div className="size-2.5 rounded-full bg-[var(--bg-secondary)]" />
                <div className="flex-1 space-y-2"><div className="h-3.5 w-1/2 rounded bg-[var(--bg-secondary)]" /><div className="h-3 w-3/4 rounded bg-[var(--bg-secondary)]" /></div>
              </li>
            ))}
          </ul>
        ) : rows.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <Package className="mx-auto mb-3 size-8 text-[var(--text-secondary)] opacity-40" />
            <p className="text-fs-14 font-medium">{search ? "No shipment with that code" : "Nothing here right now"}</p>
            <p className="mt-1 text-fs-12 text-[var(--text-secondary)]">New deliveries show up here as soon as they are booked.</p>
          </div>
        ) : (
          <div className="mt-2">
            <PlainList>
              {rows.map((r) => {
                const st = statusInfo(r.status);
                return (
                  <PlainRow key={r.id} href={`/logistics/tracking?shipment=${r.id}`} leading={<StatusDot tone={st.tone} />}
                    title={r.to} sub={`From ${r.from} · ${r.what}`} value={r.fee == null ? "—" : money(r.fee)} chevron>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-fs-12">
                      <span className={`font-medium ${TONE_TEXT[st.tone]}`}>{st.label}</span>
                      {r.needsRider && <span className="font-medium text-amber-600">Needs a rider</span>}
                      {!r.paid && r.fee != null && <span className="text-[var(--text-secondary)]">Not paid yet</span>}
                      <span className="text-[var(--text-secondary)]">{r.kind} · <span className="font-mono">{r.code}</span>{r.when ? ` · ${shortDate(r.when)}` : ""}</span>
                    </span>
                  </PlainRow>
                );
              })}
            </PlainList>
          </div>
        )}

        {pages > 1 && (
          <div className="flex items-center justify-between gap-3 border-t border-[var(--glass-border)] pt-4 text-fs-12">
            <QuietButton disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}>
              <ChevronLeft className="size-4" /> Newer
            </QuietButton>
            <span className="tabular-nums text-[var(--text-secondary)]">{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}</span>
            <QuietButton disabled={page >= pages || loading} onClick={() => setPage((p) => (p < pages ? p + 1 : p))}>
              Older <ChevronRight className="size-4" />
            </QuietButton>
          </div>
        )}
      </section>
    </PlainPage>
  );
}

function Stat({ label, value, tone, onClick, active }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`min-h-11 rounded-2xl px-3 py-3 text-left transition active:scale-[0.98] ${active ? "bg-[var(--bg-secondary)] ring-1 ring-[var(--text-primary)]/40" : "hover:bg-[var(--bg-secondary)]/60"}`}>
      <p className="text-fs-24 font-semibold tabular-nums">{value}</p>
      <p className="mt-0.5 flex items-center gap-1.5 text-fs-12 text-[var(--text-secondary)]"><StatusDot tone={tone} />{label}</p>
    </button>
  );
}

function Quick({ href, icon: Icon, label }) {
  return (
    <Link href={href} className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-full px-3 text-fs-13 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] active:scale-95">
      <Icon className="size-4 text-[var(--text-secondary)]" /> {label}
    </Link>
  );
}
