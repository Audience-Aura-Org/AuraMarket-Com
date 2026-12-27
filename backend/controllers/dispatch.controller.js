/**
 * Rider assignment endpoints.
 *
 * Agency (own shipments only):
 *   GET  /logistics/shipments/:id/assignment         live offer, history, ranked riders, shadow suggestion
 *   POST /logistics/shipments/:id/assign             { rider_id: <RiderProfile id> } → offer
 *   POST /logistics/shipments/:id/assignment/cancel  withdraw offer / take back before pickup
 * Rider:
 *   GET  /riders/me/deliveries                       open offers, active delivery, recent history
 *   POST /riders/me/offers/:assignmentId/accept | /reject
 *   POST /riders/me/deliveries/:shipmentId/status    picked_up | in_transit | out_for_delivery | delivered | failed
 */
const mongoose = require('mongoose');
const DeliveryAssignment = require('../models/DeliveryAssignment.model');
const RiderProfile = require('../models/RiderProfile.model');
const Shipment = require('../models/Shipment.model');
const LogisticsCompany = require('../models/LogisticsCompany.model');
const dispatch = require('../services/riderDispatch.service');
const { modifyShipmentStatus } = require('./logistics.controller');

const RIDER_STATUSES = ['picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'failed'];
const fail = (res, e, fallback) => res.status(e.status || 500).json({ success: false, message: e.status ? e.message : fallback });
const myAgency = (user) => LogisticsCompany.findOne({ user_id: user._id }).select('_id').lean();

/** Runs a status handler, then closes the rider assignment if the delivery ended. */
const withAssignmentSync = (handler) => (req, res, next) => {
  res.on('finish', () => {
    if (res.statusCode < 300 && req.params.id) dispatch.settleAfterStatus(req.params.id, req.body?.status).catch((e) => console.error('[dispatch] settle:', e.message));
  });
  return handler(req, res, next);
};

const getAssignment = async (req, res) => {
  try {
    const agency = await myAgency(req.user);
    if (!agency || !mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ success: false, message: 'Shipment not found.' });
    const shipment = await Shipment.findOne({ _id: req.params.id, logistics_id: agency._id }).select('tracking_code status rider_id dispatch pickup_address package_details logistics_id').lean();
    if (!shipment) return res.status(404).json({ success: false, message: 'Shipment not found.' });
    const [history, ranked] = await Promise.all([
      DeliveryAssignment.find({ shipment_id: shipment._id }).sort({ createdAt: -1 }).limit(20).populate('rider_id', 'name avatar').lean(),
      dispatch.rankRiders(shipment, { ring: false }), // agencies choosing by hand see every eligible rider
    ]);
    const profiles = await RiderProfile.find({ agency_id: agency._id, status: 'active' }).populate('user_id', 'name avatar').lean();
    res.json({ success: true, data: {
      live: history.find((a) => a.active) || null,
      history,
      suggested: shipment.dispatch?.suggested_rider_id ? { rider_id: shipment.dispatch.suggested_rider_id, reason: shipment.dispatch.reason, at: shipment.dispatch.suggested_at } : null,
      riders: profiles.map((p) => {
        const rank = ranked.findIndex((r) => r.profile._id.toString() === p._id.toString());
        return { id: p._id, user_id: p.user_id?._id, name: p.user_id?.name, avatar: p.user_id?.avatar || null, availability: p.availability, vehicle_type: p.vehicle_type,
          eligible: rank !== -1, rank: rank === -1 ? null : rank + 1, reason: rank === -1 ? null : ranked[rank].reason };
      }).sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99)),
    } });
  } catch (e) { fail(res, e, 'Could not load the assignment.'); }
};

const assignRider = async (req, res) => {
  try {
    const agency = await myAgency(req.user);
    if (!agency || !mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ success: false, message: 'Shipment not found.' });
    const assignment = await dispatch.manualOffer({ shipmentId: req.params.id, agencyId: agency._id, riderProfileId: req.body?.rider_id, actorId: req.user._id, app: req.app });
    res.status(201).json({ success: true, data: { assignment } });
  } catch (e) { fail(res, e, 'Could not offer the delivery.'); }
};

const cancelAssignment = async (req, res) => {
  try {
    const agency = await myAgency(req.user);
    if (!agency || !mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ success: false, message: 'Shipment not found.' });
    await dispatch.cancel({ shipmentId: req.params.id, agencyId: agency._id, actorId: req.user._id });
    res.json({ success: true });
  } catch (e) { fail(res, e, 'Could not cancel the assignment.'); }
};

const shipmentCard = (s) => s && ({
  id: s._id, tracking_code: s.tracking_code, status: s.status, type: s.type, price: s.price,
  require_pickup_pin:s.require_pickup_pin,
  extra_stops:s.extra_stops || [],
  package: { category: s.package_details?.category, weight_tier: s.package_details?.weight_tier, description: s.package_details?.description },
  pickup: { ...s.pickup_address, contact: s.guest_booker?.name || s.booked_by?.name || null, phone: s.pickup_address?.phone || s.guest_booker?.phone || s.booked_by?.phone || null },
  // The rider gets the confirmed destination only (never a live customer position).
  delivery: { ...s.delivery_address, contact: s.other_party?.name || null, phone: s.delivery_address?.phone || s.other_party?.phone || null },
  instructions: s.delivery_description || null,
  cash_to_collect: s.agency_package?.payment_arrangement === 'pay_on_delivery' ? s.agency_package.amount_due_on_delivery
    : s.order_id?.payment_method === 'pay_on_delivery' && s.order_id?.payment_status !== 'paid' ? s.order_id.total_amount : 0,
});

const myDeliveries = async (req, res) => {
  try {
    const profile = await RiderProfile.findOne({ user_id: req.user._id, status: 'active' }).lean();
    if (!profile) return res.status(403).json({ success: false, message: 'You are not an active rider.' });
    // The app polls this while open: proof the rider is reachable, moving or not.
    await require('../services/stalledRiderRelease.service').touchRider(req.user._id).catch((e) => console.error('[dispatch] touch rider:', e.message));
    const populate = (q) => q.populate({ path: 'shipment_id', populate: [{ path: 'booked_by', select: 'name phone' }, { path: 'order_id', select: 'payment_method payment_status total_amount' }] });
    const [offers, active, recent] = await Promise.all([
      populate(DeliveryAssignment.find({ rider_id: req.user._id, status: 'offered', active: true, expires_at: { $gt: new Date() } })).lean(),
      populate(DeliveryAssignment.find({ rider_id: req.user._id, status: 'accepted', active: true })).lean(),
      populate(DeliveryAssignment.find({ rider_id: req.user._id, status: { $in: ['completed', 'cancelled'] } }).sort({ updatedAt: -1 }).limit(15)).lean(),
    ]);
    const shape = (a) => ({ assignment_id: a._id, status: a.status, offered_at: a.offered_at, expires_at: a.expires_at, completed_at: a.completed_at, shipment: shipmentCard(a.shipment_id) });
    const cash = await require('../services/riderCash.service').balanceFor(profile.agency_id, req.user._id);
    res.json({ success: true, data: { availability: profile.availability, cash_holding: cash.holding, offers: offers.map(shape), active: active.map(shape), recent: recent.map(shape) } });
  } catch (e) { fail(res, e, 'Could not load your deliveries.'); }
};

/**
 * Rider map: the rider's last position, each accepted delivery's pickup and drop-off
 * (exact pins, else the quartier centre, flagged approx), and the road route to each
 * one's next stop (a rider may carry several). Routes are cached, so polling is cheap.
 */
const myMap = async (req, res) => {
  try {
    const profile = await RiderProfile.findOne({ user_id: req.user._id, status: 'active' }).select('availability vehicle_type last_location').lean();
    if (!profile) return res.status(403).json({ success: false, message: 'You are not an active rider.' });
    const { routeForShipment } = require('../services/liveTracking.service');
    const active = await DeliveryAssignment.find({ rider_id: req.user._id, status: 'accepted', active: true })
      .populate('shipment_id', 'tracking_code status pickup_address delivery_address extra_stops').sort({ responded_at: 1 }).lean();
    const loc = profile.last_location;
    const me = loc?.lat != null ? { lat: loc.lat, lng: loc.lng, at: loc.at } : null;
    const jobs = await Promise.all(active.filter((a) => a.shipment_id).map(async (a) => {
      const s = a.shipment_id;
      const [pickup, dropoff] = await Promise.all([dispatch.pickupPoint(s.pickup_address), dispatch.pickupPoint(require('../services/deliveryStops').nextStop(s) || s.delivery_address)]);
      const route = me ? await routeForShipment(s, me).catch(() => null) : null;
      return {
        shipment_id: s._id, tracking_code: s.tracking_code, status: s.status,
        pickup: pickup && { ...pickup, quartier: s.pickup_address?.quartier || null },
        dropoff: dropoff && { ...dropoff, quartier: s.delivery_address?.quartier || null },
        route,
      };
    }));
    // Keep the rider's job order stable. Suggest the shortest next leg only
    // when all ETAs are comparable and the rider's position is current.
    if (jobs.length > 1 && me && Date.now()-new Date(me.at).getTime() < 60000) {
      const eta = j => j.status === 'assigned' ? j.route?.pickup_eta_min : j.route?.dropoff_eta_min;
      if (jobs.every(j => Number.isFinite(eta(j)))) {
        jobs.reduce((a,b) => eta(a) <= eta(b) ? a : b).nearest = true;
      }
    }
    res.json({ success: true, data: { availability: profile.availability, vehicle_type: profile.vehicle_type, me, jobs } });
  } catch (e) { fail(res, e, 'Could not load your map.'); }
};

const respond = (accept) => async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.assignmentId)) return res.status(404).json({ success: false, message: 'Offer not found.' });
    if (accept) await dispatch.accept({ assignmentId: req.params.assignmentId, rider: req.user, app: req.app });
    else await dispatch.reject({ assignmentId: req.params.assignmentId, rider: req.user, reason: req.body?.reason, app: req.app });
    res.json({ success: true });
  } catch (e) { fail(res, e, 'Could not answer the offer.'); }
};

/** Rider: the agency's deliveries still waiting for a rider (GET /riders/me/open). */
const openList = async (req, res) => {
  try {
    res.json({ success: true, data: { deliveries: await dispatch.openDeliveries(req.user) } });
  } catch (e) { fail(res, e, 'Could not load open deliveries.'); }
};

/** Rider takes one of them (POST /riders/me/open/:shipmentId/claim). */
const claimOpen = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.shipmentId)) return res.status(404).json({ success: false, message: 'Delivery not found.' });
    const { shipment } = await dispatch.claim({ shipmentId: req.params.shipmentId, rider: req.user, app: req.app });
    res.json({ success: true, data: { tracking_code: shipment.tracking_code } });
  } catch (e) { fail(res, e, 'Could not take this delivery.'); }
};

/** Agency: how many deliveries one rider may hold at once (GET/PATCH /logistics/rider-rules). */
const riderRules = async (req, res) => {
  try {
    const agency = await LogisticsCompany.findOne({ user_id: req.user._id });
    if (!agency) return res.status(404).json({ success: false, message: 'Set up your delivery agency first.' });
    if (req.method === 'PATCH') {
      const n = Number(req.body?.max_active_per_rider);
      if (!Number.isInteger(n) || n < 1 || n > 10) return res.status(400).json({ success: false, message: 'Choose between 1 and 10 deliveries at a time.' });
      agency.max_active_per_rider = n;
      await agency.save();
    }
    res.json({ success: true, data: { max_active_per_rider: agency.max_active_per_rider || dispatch.DEFAULT_MAX_ACTIVE } });
  } catch (e) { fail(res, e, 'Could not save rider rules.'); }
};

const riderStatus = async (req, res, next) => {
  if (req.body?.status !== 'stop_completed' && !RIDER_STATUSES.includes(req.body?.status)) return res.status(400).json({ success: false, message: 'Choose picked up, on the way, delivered or failed.' });
  if (!mongoose.isValidObjectId(req.params.shipmentId)) return res.status(404).json({ success: false, message: 'Delivery not found.' });
  const live = await DeliveryAssignment.exists({ shipment_id: req.params.shipmentId, rider_id: req.user._id, status: 'accepted', active: true });
  if (!live) return res.status(403).json({ success: false, message: 'This delivery is not assigned to you.' });
  if (req.body.status === 'stop_completed') {
    const filter = {_id:req.params.shipmentId,rider_id:req.user._id,type:'p2p',status:{$in:['picked_up','in_transit','out_for_delivery']}};
    const current = await Shipment.findOne(filter).select('extra_stops').lean();
    const index = current?.extra_stops?.findIndex(x => !x.completed_at) ?? -1;
    if (index < 0 || String(current.extra_stops[index]._id) !== req.body.stop_id) {
      return res.status(409).json({success:false,message:'Refresh to see the next delivery stop.'});
    }
    const path = 'extra_stops.' + index;
    const saved = await Shipment.updateOne({...filter,[path+'._id']:req.body.stop_id,[path+'.completed_at']:null},
      {$set:{[path+'.completed_at']:new Date()}});
    if (!saved.modifiedCount) return res.status(409).json({success:false,message:'Stop already updated.'});
    return res.json({success:true});
  }
  req.params.id = req.params.shipmentId;
  req.riderContext = true;
  return withAssignmentSync(modifyShipmentStatus)(req, res, next);
};

module.exports = { getAssignment, assignRider, cancelAssignment, myDeliveries, myMap, openList, claimOpen, riderRules, acceptOffer: respond(true), rejectOffer: respond(false), riderStatus, withAssignmentSync };
