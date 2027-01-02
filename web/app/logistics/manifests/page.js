"use client";

export const dynamic = "force-dynamic";

/**
 * Agency shipments, grouped by what to do: needs a rider, on the road, delivered
 * recently, and a link to failed ones. Filter (or a search) switches to one flat
 * list. Tapping a shipment opens it here (?shipmentId=…), so the page also works
 * inside a manager's workspace.
 */
import { useEffect, useState, useCallback } from "react";
import { toast } from "react-hot-toast";
import { Check, ChevronLeft, ChevronRight, Loader2, Package, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import api from "@/services/api";
import { useAuthStore } from "@/hooks/useAuth";
import ShipmentStatusModal from "@/components/logistics/ShipmentStatusModal";
import ShareTrackingLink from "@/components/logistics/ShareTrackingLink";
import AssignRiderPanel from "@/components/logistics/AssignRiderPanel";
import ShipmentPlan from "@/components/admin/ShipmentPlan";
import { shipmentGroup, shipmentRow, shipmentSentence } from "@/lib/shipmentView";
import { PlainPage, QuietButton } from "@/components/plain";

const PAGE_SIZE = 12;

const VIEWS = [
  { value: "todo", label: "What to do" },
  { value: "all", label: "All shipments" },
  { value: "delivered", label: "Delivered" },
  { value: "failed", label: "Failed" },
  { value: "cancelled", label: "Handled by vendor" },
];

const money = (n) => (n == null ? "—" : Number(n).toLocaleString());
const clock = (d) => {
  if (!d) return "";
  const date = new Date(d);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

export default function LogisticsManifestsPage() {
  const user = useAuthStore((s) => s.user);

  const [view, setView] = useState("todo");
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState([]);             // pending + on the road
  const [recent, setRecent] = useState([]);         // latest delivered
  const [list, setList] = useState([]);             // flat list (filter or search)
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [counts, setCounts] = useState({ pending: 0, active: 0, delivered: 0, failed: 0 });

  const [updating, setUpdating] = useState(false);
  const [selectedShipment, setSelectedShipment] = useState(null);
  const [viewingShipmentId, setViewingShipmentId] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [updateData, setUpdateData] = useState({ status: "pending", note: "", proof_image: "", failure_reason: "", receiver_name: "" });

  const grouped = view === "todo" && !search;
  const get = (params) => api.get("/logistics/shipments/firm", { params: { sortBy: "assignment", ...params } });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (grouped) {
        const [a, d] = await Promise.all([get({ status: "open", limit: 50 }), get({ status: "delivered", limit: 3 })]);
        setOpen(a.data.data?.shipments || []);
        setRecent(d.data.data?.shipments || []);
        setCounts((c) => ({ ...c, ...a.data.meta?.counts }));
      } else {
        const r = await get({ status: view === "todo" ? "all" : view, search, page, limit: PAGE_SIZE });
        setList(r.data.data?.shipments || []);
        setTotal(r.data.total || 0);
        setPages(r.data.pages || 1);
        setCounts((c) => ({ ...c, ...r.data.meta?.counts }));
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not load your shipments.");
    } finally {
      setLoading(false);
    }
  }, [grouped, view, search, page]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (user?.role === "logistics") load(); }, [user, load]);

  // Search as the partner types, without a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 350);
    return () => clearTimeout(t);
  }, [searchInput]);
  useEffect(() => { setPage(1); }, [search, view]);

  // ── Detail (in the page, ?shipmentId=…) ──
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("shipmentId");
    if (id) setViewingShipmentId(id);
    const onPop = () => {
      const next = new URLSearchParams(window.location.search).get("shipmentId");
      setViewingShipmentId(next || null);
      if (!next) setSelectedShipment(null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const seedUpdateForm = useCallback((s) => {
    setUpdateData({
      status: s.status || "pending",
      note: s.proof_of_delivery?.note || "",
      proof_image: s.proof_of_delivery?.image_url || "",
      failure_reason: s.failure_reason || "",
      receiver_name: s.proof_of_delivery?.receiver_name || "",
    });
  }, []);

  const handleBack = useCallback(() => {
    setViewingShipmentId(null);
    setSelectedShipment(null);
    setDetailLoading(false);
    const url = new URL(window.location.href);
    url.searchParams.delete("shipmentId");
    window.history.pushState({}, "", url);
  }, []);

  useEffect(() => {
    if (!viewingShipmentId) return;
    const vid = String(viewingShipmentId);
    if (selectedShipment && String(selectedShipment._id) === vid) return;
    let cancelled = false;
    setDetailLoading(true);
    api.get(`/logistics/shipments/${vid}`)
      .then((res) => {
        if (cancelled) return;
        const s = res.data?.data?.shipment;
        if (s) { setSelectedShipment(s); seedUpdateForm(s); } else { toast.error("Shipment not found."); handleBack(); }
      })
      .catch((err) => { if (!cancelled) { toast.error(err?.response?.data?.message || "Could not open this shipment."); handleBack(); } })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [viewingShipmentId, selectedShipment, handleBack, seedUpdateForm]);

  const openShipment = (s) => {
    setViewingShipmentId(s._id);
    setSelectedShipment(s);
    seedUpdateForm(s);
    const url = new URL(window.location.href);
    url.searchParams.set("shipmentId", s._id);
    window.history.pushState({}, "", url);
  };

  const handleStatusUpdate = async (e) => {
    e.preventDefault();
    if (!selectedShipment?._id) return;
    setUpdating(true);
    try {
      const res = await api.patch(`/logistics/shipments/${selectedShipment._id}/status`, updateData);
      if (res.data.success) { toast.success("Shipment updated"); handleBack(); load(); }
    } catch (err) {
      toast.error(err?.response?.data?.message || "Update failed");
    } finally {
      setUpdating(false);
    }
  };

  const pick = (v) => { setView(v); setMenuOpen(false); };

  if (user?.role !== "logistics") return null;

  if (viewingShipmentId) {
    return (
      <PlainPage wide className="pb-[max(5.5rem,env(safe-area-inset-bottom,1.25rem))] lg:pb-10">
        <div className="pt-3">
          <button type="button" onClick={handleBack} className="-ml-2 inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-fs-14 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]">
            <ChevronLeft className="size-5" /> Shipments
          </button>
        </div>
        {detailLoading && !selectedShipment ? (
          <div className="flex min-h-[200px] items-center justify-center gap-2 py-12 text-fs-13 text-[var(--text-secondary)]">
            <Loader2 className="size-5 animate-spin" /> Loading shipment…
          </div>
        ) : selectedShipment ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <ShareTrackingLink shipment={selectedShipment} />
            <ShipmentStatusModal
              embedded open
              shipment={selectedShipment}
              riderPanel={<div className="space-y-3">
                <AssignRiderPanel shipment={selectedShipment} inline />
                <ShipmentPlan shipmentId={selectedShipment._id} url={`/logistics/shipments/${selectedShipment._id}/plan`} title="Pickup & drop-off" />
              </div>}
              updateData={updateData}
              setUpdateData={setUpdateData}
              updating={updating}
              onBack={handleBack}
              onClose={handleBack}
              onSubmit={handleStatusUpdate}
            />
          </div>
        ) : null}
      </PlainPage>
    );
  }

  const needsRider = open.filter((s) => shipmentGroup(s) === "needs_rider");
  const onRoad = open.filter((s) => shipmentGroup(s) === "on_road");
  const viewLabel = VIEWS.find((v) => v.value === view)?.label;

  return (
    <PlainPage wide className="pb-[max(5.5rem,env(safe-area-inset-bottom,1.25rem))] lg:pb-10">
      <header className="space-y-3 pt-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-fs-24 font-bold tracking-tight">Shipments</h1>
          <div className="relative flex items-center gap-1">
            <button type="button" onClick={load} aria-label="Refresh" className="grid size-11 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]">
              <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button type="button" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen} aria-haspopup="menu" aria-label="Filter"
              className="grid size-11 place-items-center rounded-full border border-[var(--glass-border)] text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]">
              <SlidersHorizontal className="size-4" />
            </button>
            {menuOpen && (
              <div role="menu" className="absolute right-0 top-12 z-20 w-56 rounded-2xl border border-[var(--glass-border)] bg-[var(--bg-primary)] p-1.5 shadow-lg">
                {VIEWS.map((v) => (
                  <button key={v.value} type="button" role="menuitemradio" aria-checked={view === v.value} onClick={() => pick(v.value)}
                    className="flex min-h-11 w-full items-center justify-between rounded-xl px-3 text-left text-fs-14 hover:bg-[var(--bg-secondary)]">
                    {v.label}
                    {view === v.value && <Check className="size-4 text-emerald-600" />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <label className="relative block">
          <span className="sr-only">Search by tracking code</span>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" />
          <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Tracking code"
            className="h-11 w-full rounded-xl border-0 bg-[var(--bg-secondary)] pl-10 pr-3 text-fs-15 outline-none focus:ring-2 focus:ring-[var(--text-primary)]/15" />
        </label>
        {view !== "todo" && (
          <button type="button" onClick={() => pick("todo")} className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-[var(--bg-secondary)] px-3 text-fs-13 font-medium">
            {viewLabel} <X className="size-3.5" aria-label="Clear filter" />
          </button>
        )}
      </header>

      {loading && !open.length && !list.length ? (
        <ul aria-label="Loading shipments" className="mt-4 space-y-3">
          {[0, 1, 2].map((i) => (
            <li key={i} className="flex items-center gap-3">
              <div className="size-11 rounded-full bg-[var(--bg-secondary)]" />
              <div className="flex-1 space-y-2"><div className="h-3.5 w-1/2 rounded bg-[var(--bg-secondary)]" /><div className="h-3 w-3/4 rounded bg-[var(--bg-secondary)]" /></div>
            </li>
          ))}
        </ul>
      ) : grouped ? (
        <div className="space-y-6 pt-4">
          {needsRider.length > 0 && (
            <section aria-label="Needs a rider">
              <h2 className="mb-2 text-fs-13 font-semibold text-amber-700">Needs a rider · {needsRider.length}</h2>
              <div className="space-y-2">
                {needsRider.map((s) => (
                  <div key={s._id} className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
                    <button type="button" onClick={() => openShipment(s)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-500/20"><Package className="size-5" /></span>
                      <span className="min-w-0">
                        <span className="block truncate text-fs-15 font-semibold">{shipmentRow(s).to}</span>
                        <span className="block truncate text-fs-13 text-[var(--text-secondary)]">From {shipmentRow(s).from} · booked {clock(shipmentRow(s).when)}</span>
                      </span>
                    </button>
                    <button type="button" onClick={() => openShipment(s)} className="h-10 shrink-0 rounded-full bg-emerald-700 px-4 text-fs-13 font-semibold text-white">Assign</button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section aria-label="On the road">
            <h2 className="mb-1 text-fs-13 font-semibold text-sky-700">On the road · {onRoad.length}</h2>
            {onRoad.length ? <Rows items={onRoad} onOpen={openShipment} /> : <p className="py-3 text-fs-13 text-[var(--text-secondary)]">No rider is out right now.</p>}
          </section>

          <section aria-label="Delivered">
            <div className="mb-1 flex items-center justify-between">
              <h2 className="text-fs-13 font-semibold text-emerald-700">Delivered recently</h2>
              {counts.delivered > 0 && <button type="button" onClick={() => pick("delivered")} className="min-h-11 text-fs-13 font-semibold text-emerald-700">See all {counts.delivered}</button>}
            </div>
            {recent.length ? <Rows items={recent} onOpen={openShipment} /> : <p className="py-3 text-fs-13 text-[var(--text-secondary)]">Nothing delivered yet.</p>}
          </section>

          {counts.failed > 0 && (
            <button type="button" onClick={() => pick("failed")} className="flex min-h-[52px] w-full items-center justify-between rounded-2xl bg-rose-50 px-4 text-left text-fs-14 font-semibold text-rose-700 dark:bg-rose-500/10">
              {counts.failed} failed {counts.failed === 1 ? "delivery" : "deliveries"} to check <ChevronRight className="size-4" />
            </button>
          )}
        </div>
      ) : list.length === 0 ? (
        <div className="px-6 py-14 text-center">
          <Package className="mx-auto mb-3 size-8 text-[var(--text-secondary)] opacity-40" />
          <p className="text-fs-14 font-medium">{search ? "No shipment with that code" : "No shipments here"}</p>
        </div>
      ) : (
        <div className="pt-2">
          <Rows items={list} onOpen={openShipment} />
          {pages > 1 && (
            <div className="flex items-center justify-between gap-3 border-t border-[var(--glass-border)] pt-4 text-fs-12">
              <QuietButton disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}><ChevronLeft className="size-4" /> Newer</QuietButton>
              <span className="tabular-nums text-[var(--text-secondary)]">{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}</span>
              <QuietButton disabled={page >= pages || loading} onClick={() => setPage((p) => (p < pages ? p + 1 : p))}>Older <ChevronRight className="size-4" /></QuietButton>
            </div>
          )}
        </div>
      )}
    </PlainPage>
  );
}

const AVATAR = {
  needs_rider: "bg-amber-100 text-amber-700 dark:bg-amber-500/20",
  on_road: "bg-sky-100 text-sky-800 dark:bg-sky-500/20",
  delivered: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20",
  failed: "bg-rose-100 text-rose-700 dark:bg-rose-500/20",
  other: "bg-[var(--bg-secondary)] text-[var(--text-secondary)]",
};

/** Round badge: the rider's initial on the road, a tick when delivered, else a box. */
function Avatar({ s }) {
  const group = shipmentGroup(s);
  const initial = group === "on_road" && s.rider_id?.name ? s.rider_id.name.trim()[0].toUpperCase() : null;
  return (
    <span className={`grid size-11 shrink-0 place-items-center rounded-full text-fs-15 font-bold ${AVATAR[group]}`} aria-hidden="true">
      {initial || (group === "delivered" ? <Check className="size-5" strokeWidth={2.5} /> : group === "failed" ? <X className="size-5" /> : <Package className="size-5" />)}
    </span>
  );
}

function Rows({ items, onOpen }) {
  return (
    <ul className="divide-y divide-[var(--glass-border)]">
      {items.map((s) => {
        const r = shipmentRow(s);
        return (
          <li key={s._id}>
            <button type="button" onClick={() => onOpen(s)} className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-xl px-2 py-3 text-left hover:bg-[var(--bg-secondary)]/60">
              <Avatar s={s} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-fs-15 font-semibold">{r.to}</span>
                <span className="block truncate text-fs-13 text-[var(--text-secondary)]">{shipmentSentence(s)}{r.when ? ` · ${clock(r.when)}` : ""}</span>
              </span>
              <span className="shrink-0 text-fs-14 font-semibold tabular-nums">{money(r.fee)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
