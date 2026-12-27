'use client';

import { useEffect, useRef, useState } from 'react';
import maplibregl, { createMap } from '@/lib/maplibre';
import { MAP_STYLE } from '@/components/location/PinMap';

export default function DemandMap({ jobs }) {
  const container = useRef(null);
  const [failed,setFailed] = useState(false);
  const areas = new Map();
  for (const job of jobs) {
    const point = job.pickup_centre;
    if (job.too_heavy || point?.length !== 2 || !point.every(Number.isFinite)) continue;
    const key = point.join(',');
    const area = areas.get(key) || {point,name:job.pickup.quartier,count:0};
    area.count++;
    areas.set(key,area);
  }
  const ranked = [...areas.values()].sort((a,b)=>b.count-a.count);
  const snapshot = JSON.stringify(ranked);
  useEffect(()=>{
    const entries = JSON.parse(snapshot);
    if (!entries.length) return;
    let map;
    try {
      map = createMap({container:container.current,style:MAP_STYLE,center:entries[0].point,zoom:12,scrollZoom:false});
      const bounds = new maplibregl.LngLatBounds();
      for (const {point,name,count} of entries) {
        bounds.extend(point);
        const el = document.createElement('div');
        el.textContent = String(count);
        el.title = name+' - '+count+' pickups';
        const radius = Math.min(48,12+count*5);
        el.style.cssText = 'display:grid;place-items:center;height:30px;width:30px;border-radius:50%;background:#9a3412;color:white;font-weight:bold;box-shadow:0 0 '+radius+'px '+radius+'px #f9731666';
        new maplibregl.Marker({element:el}).setLngLat(point).addTo(map);
      }
      if (entries.length>1) map.fitBounds(bounds,{padding:55,maxZoom:13,duration:0});
    } catch {setFailed(true);}
    return ()=>map?.remove();
  },[snapshot]);
  return <section className="space-y-2 rounded-2xl bg-[var(--bg-secondary)] p-3 text-fs-12">
    <p>Open pickups by quartier for your agency and vehicle. Circles show area centres.</p>
    <div ref={container} hidden={failed} className="h-60 overflow-hidden rounded-xl" aria-label="Pickup demand by quartier" role="region" />
    <p>{ranked.map(x=>x.name+' ('+x.count+')').join(' / ')}</p>
  </section>;
}
