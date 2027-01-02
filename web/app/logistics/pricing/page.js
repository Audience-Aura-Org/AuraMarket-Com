"use client";

export const dynamic = "force-dynamic";

/**
 * Agency prices. Every agency charges by road distance (DistancePricing);
 * the old per-quartier price list is gone.
 */
import { useEffect, useState } from "react";
import { useAuthStore } from "@/hooks/useAuth";
import api from "@/services/api";
import DistancePricing from "@/components/logistics/DistancePricing";

export default function LogisticsPricingPage() {
  const { user } = useAuthStore();
  const [zones, setZones] = useState([]);

  useEffect(() => {
    api.get("/logistics/zones").then((res) => setZones(res.data?.data?.zones || [])).catch(() => {});
  }, []);

  if (!user || user.role !== "logistics") return null;

  return (
    <div className="flex w-full min-w-0 flex-col bg-[var(--bg-primary)] pb-[max(7rem,env(safe-area-inset-bottom,1.25rem))] text-[var(--text-primary)] lg:pb-16">
      <div className="mx-auto w-full max-w-[960px] px-4 pt-5 md:px-8 md:pt-8">
        <h1 className="text-fs-20 font-semibold tracking-tight">Prices</h1>
        <p className="mt-1 text-fs-13 text-[var(--text-secondary)]">What customers pay for a delivery, worked out from the road distance.</p>
      </div>
      <div className="mx-auto w-full max-w-[960px] px-4 py-5 md:px-8">
        <DistancePricing zones={zones} />
      </div>
    </div>
  );
}
