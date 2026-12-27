"use client";

/**
 * Rider → Map: full-screen map of the rider and the delivery they are on, with the
 * road route, time and distance to the next stop, and the next step one tap away.
 * Directions open in the rider's chosen navigation app (Account → Settings).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Check, Crosshair, Loader2, Navigation, Phone, Power } from "lucide-react";
import api from "@/services/api";
import { useRiderJobs } from "@/components/rider/RiderJobsContext";
import { directionsUrl } from "@/lib/riderPrefs";

const RiderMap = dynamic(() => import("@/components/location/RiderMap"), {
  ssr: false,
  loading: () => <div className="flex size-full items-center justify-center bg-[var(--bg-secondary)] text-fs-11 text-[var(--text-secondary)]">Loading map…</div>,
});

const NEXT_STEP = {
  assigned: { status: "picked_up", label: "I picked it up" },
  picked_up: { status: "out_for_delivery", label: "I'm on the way" },
  in_transit: { status: "out_for_delivery", label: "I'm on the way" },
};
// Place, street, quartier, city (no repeats); the written description is shown apart.
const place = (a) => [a?.place_name, a?.street, a?.quartier, a?.city].filter((v, i, all) => v && all.indexOf(v) === i).join(", ");
const note = (a) => a?.description || a?.landmark || "";

export default function RiderMapPage() {
  const jobs = useRiderJobs();
  const [map, setMap] = useState(null);
  const [recenter, setRecenter] = useState(0);
  const [selected, setSelected] = useState(null); // shipment shown when carrying several
  const [toggling, setToggling] = useState(false);

  const [disconnected, setDisconnected] = useState(false);
  const request = useRef(null);
  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const res = await api.get("/riders/me/map", { skipClientCache: true, signal: controller.signal });
      if (!controller.signal.aborted) { setDisconnected(false); setMap(res.data?.data || null); }
    } catch (err) {
      if (!controller.signal.aborted) {
        if ([401,403].includes(err.response?.status)) setMap(null);
        setDisconnected(true);
      }
    }
    finally { if (request.current === controller) request.current = null; }
  }, []);
  const activeKey = (jobs?.data?.active || []).map((a) => `${a.shipment.id}:${a.shipment.status}:${a.shipment.extra_stops?.find(s=>!s.completed_at)?._id || ""}`).join(",");
  useEffect(() => {
    load();
    const refresh = () => { if (!document.hidden && !request.current) load(); };
    const t = setInterval(refresh, activeKey ? 10000 : 30000);
    const offline = () => setDisconnected(true);
    window.addEventListener("online", load);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.removeEventListener("online",load); window.removeEventListener("offline",offline); request.current?.abort(); clearInterval(t); document.removeEventListener("visibilitychange", refresh); };
  }, [load, activeKey]);

  const job = map?.jobs?.find((j) => String(j.shipment_id) === String(selected)) || map?.jobs?.[0] || null;
  const card = jobs?.data?.active?.find((a) => String(a.shipment.id) === String(job?.shipment_id))?.shipment || null;
  const me = jobs?.position || map?.me || null;
  const availability = jobs?.data?.availability || map?.availability;
  const toPickup = job?.status === "assigned";
  const intermediate = card?.extra_stops?.find(x=>!x.completed_at);
  const stop = card ? (toPickup ? card.pickup : intermediate || card.delivery) : null;
  const point = job ? (toPickup ? job.pickup : job.dropoff) : null;
  const eta = job?.route ? (toPickup ? job.route.pickup_eta_min : job.route.dropoff_eta_min) : null;
  const confirmOnCard = toPickup ? card?.require_pickup_pin : intermediate;
  const next = card && !confirmOnCard && NEXT_STEP[card.status];

  const goOnline = async () => {
    setToggling(true);
    await jobs.act("online", () => api.patch("/riders/me/availability", { availability: "online" }), "You are online and can receive deliveries.");
    setToggling(false);
    load();
  };

  return (
    // Fills the screen between the top bar and the bottom nav.
    <div className="fixed inset-x-0 bottom-0 top-[var(--top-nav-height,calc(56px+env(safe-area-inset-top,0px)))] z-[40] overflow-hidden md:top-[var(--top-nav-height-lg,calc(60px+env(safe-area-inset-top,0px)))]">
      <RiderMap me={me} vehicle={map?.vehicle_type} job={job} recenterKey={recenter} />

      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-3">
        <span className={`pointer-events-auto inline-flex min-h-9 items-center gap-1.5 rounded-full px-3.5 text-fs-12 font-semibold shadow-md ${availability === "busy" ? "bg-amber-500 text-white" : availability === "online" ? "bg-emerald-600 text-white" : "bg-[var(--bg-primary)] text-[var(--text-secondary)]"}`}>
          <span className="size-2 rounded-full bg-current opacity-80" /> {availability === "busy" ? "On a delivery" : availability === "online" ? "Online" : "Offline"}
        </span>
        {disconnected && <button type="button" onClick={load} className="pointer-events-auto rounded-xl bg-amber-100 px-3 py-2 text-fs-12 text-amber-950">Map updates paused. Retry</button>}
        <button type="button" onClick={() => setRecenter((n) => n + 1)} disabled={!me} aria-label="Centre the map on me" className="pointer-events-auto flex size-11 items-center justify-center rounded-full bg-[var(--bg-primary)] text-[var(--accent)] shadow-md disabled:opacity-40"><Crosshair className="size-5" /></button>
      </div>

      <div className="absolute inset-x-0 bottom-0 p-3 pb-[calc(68px+env(safe-area-inset-bottom,0px)+0.75rem)] sm:pb-28">
        {map?.jobs?.length > 1 && (
          // Carrying several deliveries: choose which one the map and card show.
          <div className="no-scrollbar mx-auto mb-2 flex max-w-lg gap-2 overflow-x-auto" role="tablist" aria-label="My deliveries">
            {map.jobs.map((j, i) => {
              const on = String(j.shipment_id) === String(job?.shipment_id);
              const eta = j.route ? (j.status === "assigned" ? j.route.pickup_eta_min : j.route.dropoff_eta_min) : null;
              return (
                <button key={j.shipment_id} type="button" role="tab" aria-selected={on} onClick={() => setSelected(j.shipment_id)}
                  className={`min-h-10 shrink-0 rounded-full px-3.5 text-fs-12 font-semibold shadow-md ${on ? "bg-[var(--accent)] text-white" : "bg-[var(--bg-primary)]"}`}>
                  {j.nearest && !disconnected ? "Quickest stop " : ""}{i + 1}. {j.status === "assigned" ? j.pickup?.quartier : j.dropoff?.quartier}{eta != null ? ` · ${eta} min` : ""}
                </button>
              );
            })}
          </div>
        )}
        <div className="mx-auto max-w-lg space-y-3 rounded-[24px] border border-[var(--glass-border)] bg-[var(--bg-primary)] p-4 shadow-xl">
          {job && card ? (
            <>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-fs-10 font-semibold uppercase tracking-wide text-[var(--text-secondary)]">{toPickup ? "Go to pickup" : "Deliver to"}</p>
                  <p className="truncate text-fs-15 font-bold">{place(stop) || point?.quartier || "—"}</p>
                  {note(stop) && <p className="line-clamp-2 text-fs-12 italic">“{note(stop)}”</p>}
                  {stop?.contact && <p className="truncate text-fs-11 text-[var(--text-secondary)]">{stop.contact}</p>}
                </div>
                {eta != null && (
                  <div className="shrink-0 text-right">
                    <p className="text-fs-20 font-bold leading-none tabular-nums">{eta}<span className="ml-0.5 text-fs-11 font-semibold">min</span></p>
                    <p className="mt-1 text-fs-10 tabular-nums text-[var(--text-secondary)]">{job.route.distance_km} km{point?.approx ? " · area" : ""}</p>
                  </div>
                )}
              </div>
              {!disconnected && job.route?.next_turn && <p className="text-fs-14 font-semibold" aria-live="polite">{job.route.next_turn}</p>}
              <div className="grid grid-cols-[auto_1fr] gap-2">
                {stop?.phone
                  ? <a href={`tel:${stop.phone}`} aria-label={`Call ${stop.contact || "this stop"}`} className="flex size-12 items-center justify-center rounded-2xl border border-[var(--glass-border)]"><Phone className="size-5" /></a>
                  : <span className="size-12" />}
                <a href={directionsUrl(jobs.prefs?.nav_app, stop?.location || point, place(stop))} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-[var(--accent)] text-fs-13 font-semibold text-white"><Navigation className="size-4" /> Navigate{jobs.prefs?.nav_app === "waze" ? " with Waze" : ""}</a>
              </div>
              {next ? (
                <button type="button" disabled={!!jobs.busy} onClick={() => jobs.step(card, { status: next.status }, null).then(load)} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border-2 border-emerald-600 text-fs-13 font-bold text-emerald-700 disabled:opacity-50">
                  {jobs.busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} {next.label}
                </button>
              ) : (
                <Link href="/rider#current" className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-fs-13 font-bold text-white"><Check className="size-4" /> {confirmOnCard ? 'Confirm handoff' : 'Finish delivery'}</Link>
              )}
            </>
          ) : availability === "offline" ? (
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1"><p className="text-fs-14 font-bold">You are offline</p><p className="text-fs-11 text-[var(--text-secondary)]">Go online to get deliveries near you.</p></div>
              <button type="button" onClick={goOnline} disabled={toggling} className="inline-flex min-h-12 shrink-0 items-center gap-2 rounded-2xl bg-emerald-600 px-5 text-fs-13 font-bold text-white disabled:opacity-50">{toggling ? <Loader2 className="size-4 animate-spin" /> : <Power className="size-4" />} Go online</button>
            </div>
          ) : (
            <div>
              <p className="text-fs-14 font-bold">Waiting for deliveries</p>
              <p className="text-fs-11 text-[var(--text-secondary)]">Offers pop up with a sound. Staying near busy areas gets you offers sooner.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
