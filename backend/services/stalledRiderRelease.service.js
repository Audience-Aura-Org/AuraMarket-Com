/**
 * services/stalledRiderRelease.service.js
 * A rider who accepted a delivery and then went silent (no location report) must
 * not hold it forever. Before pickup only:
 *   1. silent for RIDER_STALL_MINUTES (default 5) since accepting → warn the rider;
 *   2. still silent RIDER_STALL_GRACE_MINUTES (default 3) after the warning →
 *      take the delivery back, set the rider offline, tell the agency, and offer
 *      it to the next rider (never the same one again).
 * Any stored location report clears the warning (liveTracking.service).
 * Runs from the rider-offer worker tick (riderDispatch.expireDueOffers).
 */
const DeliveryAssignment = require('../models/DeliveryAssignment.model');
const RiderProfile = require('../models/RiderProfile.model');
const Shipment = require('../models/Shipment.model');
const LogisticsCompany = require('../models/LogisticsCompany.model');
const { sendNotification } = require('../utils/notifier');
const { withLock } = require('../utils/locks');

const minutes = (name, fallback) => {
  const n = Number(process.env[name]);
  return (Number.isFinite(n) && n > 0 ? n : fallback) * 60 * 1000;
};
const STALL_MS = () => minutes('RIDER_STALL_MINUTES', 5);
const GRACE_MS = () => minutes('RIDER_STALL_GRACE_MINUTES', 3);
const BEFORE_PICKUP = ['pending', 'assigned'];

const notify = (app, userId, data) => userId && sendNotification(app, userId, data).catch((e) => console.error('[stallRelease] notify:', e.message));

/** A sign of life from the rider lifts every warning on their deliveries. */
const clearStallWarnings = (riderUserId) => DeliveryAssignment.updateMany(
  { rider_id: riderUserId, status: 'accepted', active: true, stall_warned_at: { $ne: null } },
  { $set: { stall_warned_at: null } }
);

/**
 * The rider app talked to us (deliveries poll, location report): record it and
 * lift warnings. Written at most every 30 s per rider to keep polls cheap.
 */
const TOUCH_EVERY_MS = 30 * 1000;
const touchRider = async (riderUserId, now = new Date()) => {
  const r = await RiderProfile.updateOne(
    { user_id: riderUserId, $or: [{ last_seen_at: null }, { last_seen_at: { $lt: new Date(now.getTime() - TOUCH_EVERY_MS) } }] },
    { $set: { last_seen_at: now } }
  );
  if (r.modifiedCount) await clearStallWarnings(riderUserId);
};

const pass = async (app, now) => {
  const { autoDispatch, unassignRider, dispatchMode } = require('./riderDispatch.service');
  // Hand-assigned deliveries (dispatch off) and shadow mode are the agency's to manage.
  if ((await dispatchMode()) !== 'on') return { warned: 0, released: 0 };
  const silentSince = new Date(now.getTime() - STALL_MS());
  // Start from deliveries not yet picked up, so long-running ones never crowd them out.
  const waiting = await Shipment.find({ status: { $in: BEFORE_PICKUP }, rider_id: { $ne: null }, rider_assigned_at: { $lte: silentSince } })
    .sort({ rider_assigned_at: 1 }).limit(200).select('tracking_code status rider_id logistics_id').lean();
  if (!waiting.length) return { warned: 0, released: 0 };
  const candidates = await DeliveryAssignment.find({ shipment_id: { $in: waiting.map((s) => s._id) }, status: 'accepted', active: true, responded_at: { $lte: silentSince } }).lean();
  if (!candidates.length) return { warned: 0, released: 0 };

  const shipments = waiting;
  const profiles = await RiderProfile.find({ user_id: { $in: candidates.map((a) => a.rider_id) } }).select('user_id last_location last_seen_at').populate('user_id', 'name').lean();
  const shipmentById = new Map(shipments.map((s) => [s._id.toString(), s]));
  const profileByUser = new Map(profiles.map((p) => [String(p.user_id?._id || p.user_id), p]));

  let warned = 0;
  let released = 0;
  const lastHeard = (p) => Math.max(p?.last_location?.at ? new Date(p.last_location.at).getTime() : 0, p?.last_seen_at ? new Date(p.last_seen_at).getTime() : 0);
  for (const a of candidates) {
    const shipment = shipmentById.get(a.shipment_id.toString());
    if (!shipment || String(shipment.rider_id) !== String(a.rider_id)) continue;
    const profile = profileByUser.get(a.rider_id.toString());
    if (lastHeard(profile) > silentSince.getTime()) continue; // app talked to us recently: reachable

    if (!a.stall_warned_at) {
      const r = await DeliveryAssignment.updateOne({ _id: a._id, active: true, stall_warned_at: null }, { $set: { stall_warned_at: now } });
      if (!r.modifiedCount) continue;
      warned++;
      notify(app, a.rider_id, {
        title: 'Are you still on this delivery?',
        message: `We have not had your location for a while (${shipment.tracking_code}). Open the app so we know you are on your way, or the delivery goes to another rider in ${Math.round(GRACE_MS() / 60000)} min.`,
        type: 'logistics_update', metadata: { link: '/rider', shipment_id: shipment._id, assignment_id: a._id },
      });
      continue;
    }
    if (new Date(a.stall_warned_at).getTime() > now.getTime() - GRACE_MS()) continue;

    const done = await unassignRider({ assignment: a, shipment, actorId: null, availability: 'offline', rejectReason: 'unreachable',
      note: 'Rider unreachable: delivery handed to another rider' });
    if (!done) continue;
    released++;
    const riderName = profile?.user_id?.name || 'The rider';
    notify(app, a.rider_id, { title: 'Delivery reassigned', message: `${shipment.tracking_code} went to another rider because we could not reach you. You are now offline; go online again when you are ready.`, type: 'logistics_update', metadata: { link: '/rider' } });
    const firm = await LogisticsCompany.findById(shipment.logistics_id).select('user_id').lean();
    notify(app, firm?.user_id, { title: 'Rider unreachable', message: `${riderName} stopped responding; ${shipment.tracking_code} is being offered to another rider.`, type: 'logistics_update', metadata: { link: `/logistics/manifests?shipmentId=${shipment._id}` } });
    await autoDispatch(shipment._id, app).catch((e) => console.error('[stallRelease] re-dispatch:', e.message));
  }
  return { warned, released };
};

/** One worker pass. Returns { warned, released }. */
const releaseStalledRiders = async (app = null, now = new Date()) => {
  const { ran, result } = await withLock('worker:rider-stall-release', 50, () => pass(app, now));
  return ran && result ? result : { warned: 0, released: 0 };
};

module.exports = { releaseStalledRiders, clearStallWarnings, touchRider };
