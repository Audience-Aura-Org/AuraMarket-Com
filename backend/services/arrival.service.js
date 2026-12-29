/**
 * services/arrival.service.js
 * When a delivery will arrive, kept up to date for tracking pages.
 *
 * The booking-time `estimated_delivery` (booking time + the agency's average) is a
 * promise, not a prediction: it goes stale the moment a rider is late or early.
 * This works out a fresh arrival time on every tracking request, from the best
 * evidence available, and says which one it used:
 *
 *   live      the rider's recent GPS and the road route (pickup first if not yet collected)
 *   route     road time between the addresses, counted from where the delivery stands now
 *   estimate  the agency's average, while nobody has the package yet
 *   delivered the actual delivery time
 *
 * A time already in the past is never shown as an arrival: it moves to "a few
 * minutes from now" and `late` is set, so the page can say the rider is running late.
 */
const RiderProfile = require('../models/RiderProfile.model');
const DeliveryAssignment = require('../models/DeliveryAssignment.model');

const CITY_KMH = Number(process.env.ARRIVAL_CITY_KMH || 22); // moto/car average in town traffic
const HANDLING_MIN = 5;      // parking, finding the door, handing over
const TO_PICKUP_MIN = 15;    // an assigned rider without a GPS fix, on the way to the pickup
const DISPATCH_MIN = 10;     // finding a rider for a paid, unassigned delivery
const MIN_LEFT = 3;          // never "0 min" while it is still on the road
const LATE_GRACE_MIN = 10;   // a few minutes past the promise is not "late"
const UNDER_WAY = ['assigned', 'picked_up', 'in_transit', 'out_for_delivery'];
const CLOSED = ['failed', 'cancelled'];

const MIN = 60_000;
const at = (ms) => new Date(Math.round(ms / MIN) * MIN); // whole minutes: steady on screen
const logTime = (shipment, status) => {
  const log = [...(shipment.shipment_logs || [])].reverse().find((l) => l.status === status);
  return log?.timestamp ? new Date(log.timestamp).getTime() : null;
};

/**
 * Pure part, for tests: picks the arrival from what is known.
 *   live: minutes to the drop-off from the rider's GPS route, or null
 *   trip: road minutes pickup → drop-off (incl. handling), or null
 */
function estimateArrival(shipment, { now = Date.now(), live = null, trip = null } = {}) {
  const status = shipment.status;
  const promised = shipment.estimated_delivery ? new Date(shipment.estimated_delivery).getTime() : null;
  const base = { status, promised_at: promised ? new Date(promised) : null, updated_at: new Date(now) };

  if (status === 'delivered') {
    const done = shipment.proof_of_delivery?.timestamp ? new Date(shipment.proof_of_delivery.timestamp).getTime() : logTime(shipment, 'delivered');
    return { ...base, basis: 'delivered', at: done ? new Date(done) : null, minutes: 0, late: Boolean(promised && done && done > promised + LATE_GRACE_MIN * MIN) };
  }
  if (CLOSED.includes(status)) return { ...base, basis: 'closed', at: null, minutes: null, late: false };

  let when = null;
  let basis = 'unknown';
  let floor = now + MIN_LEFT * MIN;
  if (live != null && UNDER_WAY.includes(status)) {
    when = now + live * MIN;
    basis = 'live';
  } else if (status === 'pending') {
    const start = Math.max(now, shipment.scheduled_pickup ? new Date(shipment.scheduled_pickup).getTime() : now);
    // Before any rider: keep the promise while it still holds, else count from now.
    const byRoute = trip != null ? start + (DISPATCH_MIN + TO_PICKUP_MIN + trip) * MIN : null;
    when = promised && promised > now ? Math.max(promised, byRoute ?? 0) : byRoute;
    basis = promised && promised > now && (!byRoute || promised >= byRoute) ? 'estimate' : byRoute ? 'route' : 'unknown';
    floor = start + MIN_LEFT * MIN;
  } else if (status === 'assigned' && trip != null) {
    when = now + (TO_PICKUP_MIN + trip) * MIN;
    basis = 'route';
  } else if (UNDER_WAY.includes(status) && trip != null) {
    // Collected: the road time counted from pickup, whatever is left of it.
    const picked = logTime(shipment, 'picked_up') || logTime(shipment, status) || now;
    when = picked + trip * MIN;
    basis = 'route';
  }
  if (when == null) {
    if (!promised) return { ...base, basis: 'unknown', at: null, minutes: null, late: false };
    when = promised;
    basis = 'estimate';
  }

  const overdue = when < floor;
  const arrival = Math.max(when, floor);
  return {
    ...base,
    basis,
    heading_to: status === 'pending' || status === 'assigned' ? 'pickup' : 'dropoff',
    at: at(arrival),
    minutes: Math.max(MIN_LEFT, Math.round((arrival - now) / MIN)),
    late: overdue || Boolean(promised && arrival > promised + LATE_GRACE_MIN * MIN),
  };
}

/** Road minutes from pickup to drop-off (plus handling), or null without both points. */
async function tripMinutes(shipment) {
  const { pickupPoint } = require('./riderDispatch.service');
  const { roadDistanceKm } = require('./routing.service');
  const [from, to] = await Promise.all([pickupPoint(shipment.pickup_address), pickupPoint(shipment.delivery_address)]);
  if (!from || !to) return null;
  const { km } = await roadDistanceKm(from, to);
  return Math.round((km / CITY_KMH) * 60) + HANDLING_MIN;
}

/** Minutes to the drop-off from the rider's fresh GPS fix and road route, or null. */
async function liveMinutes(shipment) {
  if (!UNDER_WAY.includes(shipment.status)) return null;
  const { STALE_MS, routeForShipment } = require('./liveTracking.service');
  const assignment = await DeliveryAssignment.findOne({ shipment_id: shipment._id, status: 'accepted', active: true }).select('rider_id').lean();
  if (!assignment) return null;
  const profile = await RiderProfile.findOne({ user_id: assignment.rider_id }).select('last_location').lean();
  const loc = profile?.last_location;
  if (!loc?.at || Date.now() - new Date(loc.at).getTime() > STALE_MS) return null;
  const route = await routeForShipment(shipment, { lat: loc.lat, lng: loc.lng });
  if (!route?.dropoff_eta_min) return null;
  // Heading to an extra stop first: the rest of the way is not in this route.
  const next = require('./deliveryStops').nextStop(shipment);
  if (next && route.heading_to === 'dropoff') {
    const { pickupPoint } = require('./riderDispatch.service');
    const { roadDistanceKm } = require('./routing.service');
    const [stop, end] = await Promise.all([pickupPoint(next), pickupPoint(shipment.delivery_address)]);
    if (stop && end) return route.dropoff_eta_min + Math.round(((await roadDistanceKm(stop, end)).km / CITY_KMH) * 60) + HANDLING_MIN;
  }
  return route.dropoff_eta_min + HANDLING_MIN;
}

/**
 * Up-to-date arrival for a shipment (a lean document with status, addresses,
 * logs, scheduled_pickup, estimated_delivery). Never throws: tracking must load.
 */
async function arrivalForShipment(shipment, { now = Date.now() } = {}) {
  try {
    if (shipment.status === 'delivered' || CLOSED.includes(shipment.status)) return estimateArrival(shipment, { now });
    const [live, trip] = await Promise.all([
      liveMinutes(shipment).catch(() => null),
      tripMinutes(shipment).catch(() => null),
    ]);
    return estimateArrival(shipment, { now, live, trip });
  } catch (err) {
    console.warn('[arrival]', err.message);
    return estimateArrival(shipment, { now });
  }
}

const ACCEPT_MIN = 3;          // a nearby online rider seeing and accepting the offer
const ROAD_FACTOR = 1.3;       // straight line → streets, for the rider's way to the pickup
const RIDER_FRESH_MS = 10 * 60 * 1000;

/**
 * Minutes from booking to drop-off, for the quote and the booking-time promise:
 * the agency's nearest online rider to the pickup (from their live position), or a
 * standard allowance when none is known, plus the road time of the trip itself.
 * Returns null without both trip points (caller falls back to the agency's average).
 *   { minutes, basis: 'rider' | 'distance' }
 */
async function bookingMinutes({ agencyId, pickup_location, dropoff_location, road_km = null }) {
  const valid = (p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));
  if (!valid(pickup_location) || !valid(dropoff_location)) return null;
  let km = road_km;
  if (!(km > 0)) {
    try { km = (await require('./routing.service').roadDistanceKm(pickup_location, dropoff_location)).km; } catch { km = null; }
  }
  if (!(km > 0)) return null;
  const ride = Math.round((km / CITY_KMH) * 60) + HANDLING_MIN;

  const { distanceKm } = require('./riderDispatch.service');
  const riders = agencyId ? await RiderProfile.find({ agency_id: agencyId, status: 'active', availability: 'online',
    'last_location.at': { $gte: new Date(Date.now() - RIDER_FRESH_MS) } }).select('last_location').limit(200).lean() : [];
  const nearest = riders.reduce((best, r) => {
    const d = distanceKm(pickup_location, r.last_location);
    return Number.isFinite(d) && (best == null || d < best) ? d : best;
  }, null);
  if (nearest != null) {
    return { minutes: ACCEPT_MIN + Math.round(((nearest * ROAD_FACTOR) / CITY_KMH) * 60) + ride, basis: 'rider' };
  }
  return { minutes: DISPATCH_MIN + TO_PICKUP_MIN + ride, basis: 'distance' };
}

module.exports = { arrivalForShipment, estimateArrival, bookingMinutes, CITY_KMH };
