"use client";

export const dynamic = "force-dynamic";

/**
 * Agency: every shipment, filtered by status and searchable by tracking code.
 * Same plain list as the Deliveries dashboard; tapping a row opens the shipment
 * here (?shipmentId=…), so it also works inside a manager's workspace.
 */
import { useEffect, useState, useCallback } from "react";
import { toast } from "react-hot-toast";
import { ArrowUpDown, ChevronLeft, ChevronRight, Loader2, Package, RefreshCw, Search } from "lucide-react";
import api from "@/services/api";
import { useAuthStore } from "@/hooks/useAuth";
import ShipmentStatusModal from "@/components/logistics/ShipmentStatusModal";
import ShareTrackingLink from "@/components/logistics/ShareTrackingLink";
import AssignRiderPanel from "@/components/logistics/AssignRiderPanel";
import ShipmentPlan from "@/components/admin/ShipmentPlan";
import { statusInfo, shipmentRow } from "@/lib/shipmentView";
import { Chip, PlainHeader, PlainList, PlainPage, PlainRow, QuietButton, StatusDot } from "@/components/plain";

const PAGE_SIZE = 12;

const STATUS_TABS = [
  { value: "all", label: "All" },
  { value: "pending", label: "To pick up" },
  { value: "active", label: "On the road" },
  { value: "delivered", label: "Delivered" },
  { value: "failed", label: "Failed" },
  { value: "cancelled", label: "Handled by vendor" },
];

const TONE_TEXT = {
  amber: "text-amber-600",
  blue: "text-sky-600",
  green: "text-emerald-600",
  red: "text-rose-600",
  gray: "text-[var(--text-secondary)]",
};

const money = (n) => `${Number(n || 0).toLocaleString()} XAF`;
const shortDate = (d) => {
  const date = new Date(d);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

export default function LogisticsManifestsPage() {
  const user = useAuthStore((s) => s.user);

  const [loading, setLoading]               = useState(true);
  const [updating, setUpdating]             = useState(false);
  const [shipments, setShipments]           = useState([]);
  const [total, setTotal]                   = useState(0);
  const [pages, setPages]                   = useState(1);
  const [currentPage, setCurrentPage]       = useState(1);
  const [counts, setCounts]                 = useState({ pending: 0, active: 0, delivered: 0 });
  const [selectedShipment, setSelectedShipment] = useState(null);
  const [viewingShipmentId, setViewingShipmentId] = useState(null);
  const [detailLoading, setDetailLoading]   = useState(false);
  const [searchInput, setSearchInput]       = useState("");
  const [search, setSearch]                 = useState("");
  const [statusFilter, setStatusFilter]     = useState("all");
  const [sortBy, setSortBy]                 = useState("order_placed");
  const [updateData, setUpdateData]         = useState({
    status: "pending", note: "", proof_image: "", failure_reason: "", receiver_name: "",
  });

  const fetchManifests = useCallback(async (opts = {}) => {
    const page = opts.page ?? currentPage;
    try {
      setLoading(true);
      const shipRes = await api.get("/logistics/shipments/firm", {
        params: { page, limit: PAGE_SIZE, status: statusFilter, sortBy, search: opts.search ?? search },
      });
      if (shipRes.data.success) {
        const list = shipRes.data.data?.shipments ?? shipRes.data.shipments ?? [];
        setShipments(list);
        setTotal(shipRes.data.total ?? list.length);
        setPages(shipRes.data.pages ?? 1);
        const m = shipRes.data.meta?.counts;
        setCounts({ pending: m?.pending ?? 0, active: m?.active ?? 0, delivered: m?.delivered ?? 0 });
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || "Failed to load manifests");
    } finally {
      setLoading(false);
    }
  }, [currentPage, statusFilter, sortBy, search]);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("shipmentId");
    if (id) setViewingShipmentId(id);
  }, []);

  useEffect(() => {
    const onPop = () => {
      const id = new URLSearchParams(window.location.search).get("shipmentId");
      setViewingShipmentId(id || null);
      if (!id) setSelectedShipment(null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const seedUpdateForm = useCallback((shipment) => {
    if (!shipment) return;
    setUpdateData({
      status: shipment.status || "pending",
      note: shipment.proof_of_delivery?.note || "",
      proof_image: shipment.proof_of_delivery?.image_url || "",
      failure_reason: shipment.failure_reason || "",
      receiver_name: shipment.proof_of_delivery?.receiver_name || "",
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
    const fromList = shipments.find((s) => String(s._id) === vid);
    if (fromList) { setSelectedShipment(fromList); seedUpdateForm(fromList); return; }
    let cancelled = false;
    setDetailLoading(true);
    api.get(`/logistics/shipments/${vid}`)
      .then((res) => {
        if (cancelled) return;
        if (res.data.success && res.data.data?.shipment) {
          const s = res.data.data.shipment;
          setSelectedShipment(s);
          seedUpdateForm(s);
        } else { toast.error("Shipment not found."); handleBack(); }
      })
      .catch((err) => { if (!cancelled) { toast.error(err?.response?.data?.message || "Failed to load shipment."); handleBack(); } })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [viewingShipmentId, shipments, selectedShipment, handleBack, seedUpdateForm]);

  useEffect(() => {
    if (user?.role === "logistics") fetchManifests();
  }, [user, fetchManifests]);

  // Search as the partner types, without a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 350);
    return () => clearTimeout(t);
  }, [searchInput]);
  useEffect(() => { setCurrentPage(1); }, [search]);

  const openShipmentDetail = (shipment) => {
    setViewingShipmentId(shipment._id);
    setSelectedShipment(shipment);
    seedUpdateForm(shipment);
    const url = new URL(window.location.href);
    url.searchParams.set("shipmentId", shipment._id);
    window.history.pushState({}, "", url);
  };

  const handleStatusUpdate = async (e) => {
    e.preventDefault();
    if (!selectedShipment?._id) return;
    setUpdating(true);
    try {
      const res = await api.patch(`/logistics/shipments/${selectedShipment._id}/status`, updateData);
      if (res.data.success) { toast.success("Shipment updated"); handleBack(); fetchManifests(); }
    } catch (err) {
      toast.error(err?.response?.data?.message || "Update failed");
    } finally {
      setUpdating(false);
    }
  };

  if (user?.role !== "logistics") return null;


  const rows = shipments.map((s) => ({ ...shipmentRow(s), raw: s }));
  const chipCount = { pending: counts.pending, active: counts.active, delivered: counts.delivered };

  // ── Detail view (kept in the page so it also works inside a manager's workspace) ──
  if (viewingShipmentId) {
    return (
      <PlainPage wide className="pb-[max(5.5rem,env(safe-area-inset-bottom,1.25rem))] lg:pb-10">
        <div className="flex items-center gap-1 pt-3">
          <button type="button" onClick={handleBack} className="-ml-2 inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-fs-14 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]">
            <ChevronLeft className="size-5" /> All shipments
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
                {/* Exact spots, descriptions, directions and the route. */}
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

  return (
    <PlainPage wide className="pb-[max(5.5rem,env(safe-area-inset-bottom,1.25rem))] lg:pb-10">
      <PlainHeader
        title="All shipments"
        subtitle={`${total} in total`}
        actions={
          <button type="button" onClick={() => fetchManifests()} aria-label="Refresh" className="grid size-11 place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] active:scale-95">
            <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        }
      />

      <div className="space-y-3">
        <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none]" role="tablist" aria-label="Status">
          {STATUS_TABS.map((t) => (
            <Chip key={t.value} role="tab" selected={statusFilter === t.value} onClick={() => { setStatusFilter(t.value); setCurrentPage(1); }}>
              {t.label}
              {chipCount[t.value] > 0 && <span className="tabular-nums opacity-70">{chipCount[t.value]}</span>}
            </Chip>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Search by tracking code</span>
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-secondary)]" />
            <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Tracking code"
              className="h-11 w-full rounded-full border border-[var(--glass-border)] bg-[var(--bg-secondary)] pl-10 pr-3 text-fs-14 outline-none focus:ring-2 focus:ring-[var(--text-primary)]/15" />
          </label>
          <label className="relative shrink-0">
            <span className="sr-only">Sort</span>
            <ArrowUpDown className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-[var(--text-secondary)]" />
            <select value={sortBy} onChange={(e) => { setSortBy(e.target.value); setCurrentPage(1); }}
              className="h-11 appearance-none rounded-full border border-[var(--glass-border)] bg-[var(--bg-secondary)] pl-8 pr-3 text-fs-13 font-medium text-[var(--text-primary)] outline-none">
              <option value="order_placed">Newest order</option>
              <option value="assignment">Newest assigned</option>
            </select>
          </label>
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
          <p className="text-fs-14 font-medium">{search ? "No shipment with that code" : "No shipments here"}</p>
          <p className="mt-1 text-fs-12 text-[var(--text-secondary)]">Try another status above.</p>
        </div>
      ) : (
        <div className="mt-2">
          <PlainList>
            {rows.map((r) => {
              const st = statusInfo(r.status);
              return (
                <PlainRow key={r.id} onClick={() => openShipmentDetail(r.raw)} leading={<StatusDot tone={st.tone} />}
                  title={r.to} sub={`From ${r.from} · ${r.what}`} value={r.fee == null ? "—" : money(r.fee)} chevron>
                  <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-fs-12">
                    <span className={`font-medium ${TONE_TEXT[st.tone]}`}>{st.label}</span>
                    {r.needsRider && <span className="font-medium text-amber-600">Needs a rider</span>}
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
          <QuietButton disabled={currentPage <= 1 || loading} onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}>
            <ChevronLeft className="size-4" /> Newer
          </QuietButton>
          <span className="tabular-nums text-[var(--text-secondary)]">{(currentPage - 1) * PAGE_SIZE + 1}–{Math.min(currentPage * PAGE_SIZE, total)} of {total}</span>
          <QuietButton disabled={currentPage >= pages || loading} onClick={() => setCurrentPage((p) => (p < pages ? p + 1 : p))}>
            Older <ChevronRight className="size-4" />
          </QuietButton>
        </div>
      )}
    </PlainPage>
  );
}
