"use client";

/**
 * Agency: live map of its own online riders and deliveries under way, refreshed
 * every 20 s while the tab is visible (GET /logistics/live-map).
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, RefreshCw } from "lucide-react";
import withMapFallback from "@/components/location/withMapFallback";
import api from "@/services/api";
import { useAuthStore } from "@/hooks/useAuth";

// Google Maps when a key is configured, else the free MapLibre map.
const FleetMap = withMapFallback(() => import("@/components/location/google/GoogleFleetMap"), () => import("@/components/location/FleetMap"),
  () => <div className="grid h-full min-h-[360px] place-items-center rounded-3xl bg-[var(--bg-primary)]"><Loader2 className="size-5 animate-spin text-[var(--accent)]" /></div>);

const REFRESH_MS = 20000;
const LEGEND = [
  { color: "#2563eb", label: "Free rider" },
  { color: "#d97706", label: "Rider on a delivery" },
  { color: "#111827", label: "Pickup" },
  { color: "#15803d", label: "Drop-off" },
];

export default function AgencyLiveMapPage() {
  const user = useAuthStore((s) => s.user);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get("/logistics/live-map", { skipClientCache: true });
      setData(res.data?.data || null);
      setError("");
    } catch (err) {
      setError(err?.response?.data?.message || "Could not load the live map.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user?.role !== "logistics") return;
    load();
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, REFRESH_MS);
    return () => clearInterval(t);
  }, [load, user?.role]);

  if (user?.role !== "logistics") return null;

  const riders = data?.riders || [];
  const deliveries = data?.deliveries || [];
  const busy = riders.filter((r) => r.availability === "busy").length;
  const waiting = deliveries.filter((d) => !d.has_rider).length;
  const stuck = riders.filter((r) => r.stationary_minutes >= 10);

  return (
    <div className="w-full space-y-4 bg-[var(--bg-secondary)] px-4 pb-[max(6rem,env(safe-area-inset-bottom))] pt-5 text-[var(--text-primary)] md:px-8 lg:pb-8">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-fs-24 font-bold tracking-tight">Live map</h1>
          <p className="text-fs-13 text-[var(--text-secondary)]">Your riders and deliveries right now.</p>
        </div>
        <button type="button" onClick={load} aria-label="Refresh" className="grid size-11 place-items-center rounded-full bg-[var(--bg-primary)] text-[var(--text-secondary)] shadow-sm active:scale-95">
          <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      <div className="flex flex-wrap gap-2 text-fs-13">
        <span className="rounded-full bg-[var(--bg-primary)] px-3.5 py-2 shadow-sm"><b className="tabular-nums">{riders.length}</b> riders online</span>
        <span className="rounded-full bg-[var(--bg-primary)] px-3.5 py-2 shadow-sm"><b className="tabular-nums">{busy}</b> on a delivery</span>
        <span className={`rounded-full px-3.5 py-2 shadow-sm ${waiting ? "bg-amber-500/15 text-amber-800 dark:text-amber-300" : "bg-[var(--bg-primary)]"}`}><b className="tabular-nums">{waiting}</b> waiting for a rider</span>
      </div>

      {error && <p className="rounded-2xl bg-rose-500/10 px-4 py-3 text-fs-13">{error}</p>}
      {stuck.map((r) => (
        <div key={r.rider_id} role="status" className="rounded-2xl bg-amber-500/10 px-4 py-3 text-fs-13">
          <b>{r.name}</b> has not moved for {r.stationary_minutes} min{r.job?.tracking_code ? ` on ${r.job.tracking_code}` : ""}.
        </div>
      ))}

      <div className="overflow-hidden rounded-3xl shadow-sm">
        <FleetMap riders={riders} deliveries={deliveries} height="h-[calc(100dvh-260px)] min-h-[420px] lg:h-[calc(100dvh/0.7-300px)]" />
      </div>

      {!loading && !error && riders.length === 0 && (
        <p className="text-fs-13 text-[var(--text-secondary)]">No rider is online. Riders appear here when they open the rider app. <Link href="/logistics/riders" className="font-semibold text-[var(--accent)]">Manage riders</Link></p>
      )}

      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-fs-12 text-[var(--text-secondary)]">
        {LEGEND.map((l) => (
          <span key={l.label} className="inline-flex items-center gap-1.5"><span className="size-3 rounded-full border-2 border-white shadow" style={{ background: l.color }} />{l.label}</span>
        ))}
        {data?.generated_at && <span className="ml-auto tabular-nums">Updated {new Date(data.generated_at).toLocaleTimeString()}</span>}
      </div>
    </div>
  );
}
