const { confirmedPoint } = require('../utils/geoPoint');

function normalizeStops(input = [], booking = false) {
  if (!Array.isArray(input) || input.length > 2) return null;
  const stops = [];
  for (const raw of input) {
    const location = confirmedPoint(raw?.location);
    if (!location || typeof raw.zone_id !== 'string' || !/^[a-f0-9]{24}$/i.test(raw.zone_id)) return null;
    const stop = {location, zone_id:raw.zone_id};
    for (const key of ['contact','phone','quartier','city','landmark','place_name']) {
      stop[key] = typeof raw[key] === 'string' ? raw[key].trim().slice(0,200) : '';
    }
    if (booking && (!stop.contact || !/^(?:\+?237|00237)?6\d{8}$/.test(stop.phone.replace(/[()\s-]/g,'')))) return null;
    stops.push(stop);
  }
  return stops;
}

function combine(parts) {
  const total = key => parts.reduce((n,p) => n + p[key],0);
  return {...parts[0], price:total('price'), base_price:total('base_price'), platform_fee:total('platform_fee'),
    distance_km:parts.every(p=>Number.isFinite(p.distance_km)) ? Math.round(total('distance_km')*10)/10 : null,
    approx:parts.some(p=>p.approx),
    road_km:parts.every(p => p.road_km > 0) ? Math.round(total('road_km')*10)/10 : null,
    estimated_delivery_minutes:parts.every(p => p.estimated_delivery_minutes > 0) ? total('estimated_delivery_minutes') : null};
}

async function quoteTrip(quote, trip, stops) {
  if (!stops.length) return quote(trip);
  const points = [{zone_id:trip.pickup_zone_id,location:trip.pickup_location}, ...stops,
    {zone_id:trip.dropoff_zone_id,location:trip.dropoff_location}];
  const legs = await Promise.all(points.slice(1).map((to,i) => quote({...trip,
    pickup_zone_id:points[i].zone_id,pickup_location:points[i].location,
    dropoff_zone_id:to.zone_id,dropoff_location:to.location})));
  const noRoute = {coverage:false,quotes:[],reason:'No single courier covers every stop.'};
  if (legs.some(l => !l.coverage)) return noRoute;
  if (trip.provider_id) return combine(legs);
  const quotes = [];
  for (const first of legs[0].quotes) {
    const parts = legs.map(l => l.quotes.find(q => q.provider_id === first.provider_id));
    if (parts.every(Boolean)) quotes.push(combine(parts));
  }
  return quotes.length ? {coverage:true,quotes:quotes.sort((a,b) => a.price-b.price)} : noRoute;
}
const nextStop = s => s.extra_stops?.find(x => !x.completed_at);
module.exports = {normalizeStops,quoteTrip,nextStop};
