/**
 * controllers/logistics.controller.js
 * Auradime — Logistics Module Controller
 * Full email notification on shipment creation and every status change.
 */

const LogisticsCompany  = require('../models/LogisticsCompany.model');
const Shipment          = require('../models/Shipment.model');
// A P2P booking still waiting for Mobile Money is not the agency's job yet: it stays out of
// its lists and cannot be confirmed by hand. Cash-on-delivery bookings start as assigned.
const awaitingPayment = (s) => s?.type === 'p2p' && s?.status === 'pending';
const NOT_AWAITING_PAYMENT = { $nor: [{ type: 'p2p', status: 'pending' }] };
const Order             = require('../models/Order.model');
const Vendor            = require('../models/Vendor.model');
const Escrow            = require('../models/Escrow.model');
const User              = require('../models/User.model');
const Store             = require('../models/Store.model');
const Transaction       = require('../models/Transaction.model');
const AgencySettlement = require('../models/AgencySettlement.model');
const PlatformSettings  = require('../models/PlatformSettings.model');
const LogisticZone      = require('../models/LogisticZone.model');
const mongoose          = require('mongoose');

const { sendNotification } = require('../utils/notifier');
const { escapeRegExp } = require('../middleware/security.middleware');
const { sendEmail }        = require('../utils/emailService');
const logisticsService     = require('../services/logistics.service');
const { isDistance }       = require('../services/pricing.service');
const templates            = require('../utils/emailTemplates');
const { applyCommissionOverride, calculatePlatformFees } = require('../utils/platformFees');
const { creditBalance } = require('../services/wallet.service');
const { markEscrowDelivered } = require('./escrow.controller');

const generateTxRef = () => `AURA-COD-${require('crypto').randomBytes(6).toString('hex').toUpperCase()}`;

const getEffectivePlatformSettings = async (vendorId, session) => {
  const platformSettings = await PlatformSettings.getSettings(session);
  const store = await Store.findOne({ vendor_id: vendorId }).select('commission_rate').session(session);
  return {
    platformSettings,
    effectiveSettings: applyCommissionOverride(platformSettings, store?.commission_rate),
  };
};

// ─────────────────────────────────────────────
// @route   POST /api/logistics/onboard
// @desc    Register a user account as a Logistics Firm
// ─────────────────────────────────────────────
const onboardLogistics = async (req, res, next) => {
  try {
    const { company_name, contact_email, contact_phone, service_regions, vehicle_types } = req.body;

    const existingFirm = await LogisticsCompany.findOne({ user_id: req.user._id });
    if (existingFirm) {
      existingFirm.company_name = company_name;
      existingFirm.contact_email = contact_email;
      existingFirm.contact_phone = contact_phone;
      existingFirm.service_regions = service_regions;
      existingFirm.vehicle_types = vehicle_types;
      await existingFirm.save();

      const user = await User.findByIdAndUpdate(
        req.user._id,
        { onboarded: true },
        { returnDocument: 'after' }
      ).select('-password -password_hash -deletedAt -tokenVersion');

      return res.status(200).json({
        success: true,
        message: 'Logistics profile updated.',
        data: { company: existingFirm, user },
      });
    }

    const company = await LogisticsCompany.create({
      user_id: req.user._id,
      company_name,
      contact_email,
      contact_phone,
      service_regions,
      vehicle_types,
    });

    const user = await User.findByIdAndUpdate(
      req.user._id,
      { onboarded: true },
      { returnDocument: 'after' }
    ).select('-password -password_hash -deletedAt -tokenVersion');

    res.status(201).json({ success: true, message: 'Awaiting Admin verification.', data: { company, user } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   GET /api/logistics/compatible-firms
// @desc    Search for firms compatible with cart vendors and delivery quartier
// ─────────────────────────────────────────────
// Lightweight intercity detection for the checkout UI.
// Walks zone ancestors to find the city node. Returns null on any failure.
const _resolveCityId = async (zoneId) => {
  if (!zoneId) return null;
  try {
    const zone = await LogisticZone.findById(zoneId).select('type ancestors').lean();
    if (!zone) return null;
    if (zone.type === 'city') return zone._id.toString();
    for (const ancestorId of (zone.ancestors || [])) {
      const anc = await LogisticZone.findById(ancestorId).select('type _id').lean();
      if (anc?.type === 'city') return anc._id.toString();
    }
  } catch (_) {}
  return null;
};

const getSearchCompatibleFirms = async (req, res, next) => {
  try {
    const { quartier, vendor_ids } = req.query;
    // Exact customer spot (optional): distance-priced agencies quote the real trip.
    const lat = Number(req.query.lat); const lng = Number(req.query.lng);
    const spot = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
    const dropoff = quartier ? {
      quartier, location: spot,
      zone_id: mongoose.isValidObjectId(req.query.zone_id) ? req.query.zone_id : undefined,
    } : null;
    if (!vendor_ids) {
      return res.status(400).json({ success: false, message: 'vendor_ids required.' });
    }

    const vendorUserIds = Array.isArray(vendor_ids) ? vendor_ids : vendor_ids.split(',');

    let firms;
    let is_intercity = false;

    if (quartier) {
      firms = await logisticsService.getCompatibleFirms(quartier, vendorUserIds, { dropoff });

      // --- Intercity detection ---
      // Only run when INTERCITY_ENABLED=true to avoid extra DB round-trips in local deployments
      if (String(process.env.INTERCITY_ENABLED || '').toLowerCase() === 'true') {
        try {
          const deliveryZone = await LogisticZone.findOne({
            name: { $regex: new RegExp(`^${quartier.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&')}$`, 'i') },
            type: 'quartier',
          }).select('_id ancestors type').lean();

          if (deliveryZone) {
            const destCityId = await _resolveCityId(deliveryZone._id);
            if (destCityId) {
              const vendorDocs = await Vendor.find({ user_id: { $in: vendorUserIds } })
                .select('pickup_address.zone_id')
                .lean();
              for (const vd of vendorDocs) {
                const originCityId = await _resolveCityId(vd.pickup_address?.zone_id);
                if (originCityId && originCityId !== destCityId) {
                  is_intercity = true;
                  break;
                }
              }
            }
          }
        } catch (_) {
          // Non-fatal — fall back to is_intercity: false
        }
      }
    } else {
      // No zone selected — return all eligible firms (verified OR active subscription)
      const UserSubscription = require('../models/UserSubscription.model');
      const activeSubUserIds = await UserSubscription.distinct('user_id', {
        role: 'logistics',
        status: 'active',
      });
      firms = await LogisticsCompany.find({
        $or: [
          { is_verified: true },
          { user_id: { $in: activeSubUserIds } },
        ],
      })
        .populate('user_id', 'name email avatar branding')
        .sort('company_name');
    }

    // Annotate fee_estimate (per shipment) and total_fee_estimate on each firm so the
    // cart and checkout pages can display a delivery estimate without a second request.
    const numVendors = vendorUserIds.length;
    // Distance-priced agencies: quote each vendor's trip; drop the agency if it
    // cannot take it (e.g. a city it does not serve).
    const distanceQuotes = new Map();
    if (dropoff) {
      await Promise.all(firms.filter(f=>isDistance(f,dropoff)).map(async (f) => {
        try {
          const fees = await logisticsService.calculateShipmentFees(vendorUserIds, quartier, f._id, { dropoff });
          distanceQuotes.set(f._id.toString(), fees);
        } catch (_) { distanceQuotes.set(f._id.toString(), null); }
      }));
      firms = firms.filter((f) => !isDistance(f,dropoff) || distanceQuotes.get(f._id.toString()));
    }
    const annotatedFirms = firms.map(f => {
      if (isDistance(f,dropoff)) {
        const raw = typeof f.toObject === 'function' ? f.toObject() : { ...f };
        const q = distanceQuotes.get(f._id.toString());
        return {
          ...raw,
          pricing_mode: 'distance',
          fee_estimate: q ? q.perShipmentFee : null,
          total_fee_estimate: q ? q.totalFee : null,
          distance_quotes: q ? q.quotes.map(({ vendor_id, fee, distance_km, approx, cross_city, from_city, to_city }) => ({ vendor_id, fee, distance_km, approx, cross_city, from_city, to_city })) : [],
        };
      }
      const raw = typeof f.toObject === 'function' ? f.toObject() : { ...f };
      const match = (f.quartier_prices || []).find(
        p => p.quartier && p.quartier.toLowerCase() === (quartier || '').toLowerCase()
      );
      const feeEstimate = match?.price ?? null;
      return {
        ...raw,
        fee_estimate: feeEstimate,
        total_fee_estimate: feeEstimate != null ? feeEstimate * numVendors : null,
      };
    });

    res.status(200).json({ success: true, count: annotatedFirms.length, data: { firms: annotatedFirms, is_intercity } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   GET /api/logistics/shipments/firm
// @desc    Logistics Firm pulls their assigned tickets
// ─────────────────────────────────────────────
const getFirmShipments = async (req, res, next) => {
  try {
    const { status, search, page = 1, limit = 50, sortBy = 'assignment' } = req.query;
    const lim = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const pageNum = Math.max(Number(page) || 1, 1);
    const skip = (pageNum - 1) * lim;

    let firm = await LogisticsCompany.findOne({ user_id: req.user._id });

    // Auto-provision stub if missing for a logistics user
    if (!firm) {
      firm = await LogisticsCompany.create({
        user_id: req.user._id,
        company_name: req.user.name || 'Logistics Partner',
        contact_email: req.user.email,
        contact_phone: '000000000',
        service_regions: [],
        vehicle_types: ['motorcycle'],
        is_verified: true // Auto-verify for existing accounts to unblock user
      });
      console.log(`📡 Auto-provisioned missing profile for user ${req.user._id} during fetch.`);
    }

    const query = { logistics_id: firm._id, ...NOT_AWAITING_PAYMENT };

    // Filter by shipment type (marketplace or p2p)
    if (req.query.type && ['p2p', 'marketplace'].includes(req.query.type)) {
      query.type = req.query.type;
    }

    if (status && status !== 'all') {
      if (status === 'active') {
        query.status = { $in: ['assigned', 'picked_up', 'in_transit', 'out_for_delivery'] };
      } else if (status === 'open') {
        query.status = { $in: ['pending', 'assigned', 'picked_up', 'in_transit', 'out_for_delivery'] };
      } else {
        query.status = status;
      }
    }

    if (search) {
      query.tracking_code = { $regex: escapeRegExp(search), $options: 'i' };
    }

    const total = await Shipment.countDocuments(query);

    const populateOrder = {
      path: 'order_id',
      select: 'total_amount products tracking_number createdAt order_status shipping_fee subtotal shipping_method delivery_description shipping_address payment_status payment_method customer_id',
      populate: {
        path: 'customer_id',
        select: 'name email phone',
      },
    };

    let shipments;

    if (sortBy === 'order_placed') {
      const pipeline = [
        { $match: query },
        {
          $lookup: {
            from: 'orders',
            localField: 'order_id',
            foreignField: '_id',
            as: 'ord',
          },
        },
        { $unwind: { path: '$ord', preserveNullAndEmptyArrays: true } },
        { $addFields: { _sortDate: { $ifNull: ['$ord.createdAt', '$createdAt'] } } },
        { $sort: { _sortDate: -1 } },
        { $skip: skip },
        { $limit: lim },
        { $project: { _id: 1 } },
      ];
      const idRows = await Shipment.aggregate(pipeline);
      const ids = idRows.map((r) => r._id);
      if (ids.length === 0) {
        shipments = [];
      } else {
        const unordered = await Shipment.find({ _id: { $in: ids } })
          .populate(populateOrder)
          .populate('vendor_id', 'store_name phone branding.logo user_id')
          .populate('order_id.products.product_id', 'name images');
        const map = new Map(unordered.map((s) => [s._id.toString(), s]));
        shipments = ids.map((id) => map.get(id.toString())).filter(Boolean);
      }
    } else {
      shipments = await Shipment.find(query)
        .populate(populateOrder)
        .populate('vendor_id', 'store_name phone branding.logo')
        .populate('order_id.products.product_id', 'name images')
        .sort('-createdAt')
        .skip(skip)
        .limit(lim);
    }

    const baseScope = { logistics_id: firm._id, ...NOT_AWAITING_PAYMENT };
    const [countPending, countActive, countDelivered] = await Promise.all([
      Shipment.countDocuments({ ...baseScope, status: 'pending' }),
      Shipment.countDocuments({
        ...baseScope,
        status: { $in: ['assigned', 'picked_up', 'in_transit', 'out_for_delivery'] },
      }),
      Shipment.countDocuments({ ...baseScope, status: 'delivered' }),
    ]);

    res.status(200).json({
      success: true,
      count: shipments.length,
      total,
      page: pageNum,
      pages: Math.ceil(total / lim) || 1,
      data: { shipments },
      meta: {
        counts: {
          pending: countPending,
          active: countActive,
          delivered: countDelivered,
        },
        sortBy: sortBy === 'order_placed' ? 'order_placed' : 'assignment',
      },
    });
  } catch (error) {
    console.error('❌ getFirmShipments error:', error.message, error.stack);
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   GET /api/logistics/analytics
// @desc    Firm-wide shipment figures over ALL shipments (one aggregation):
//          totals by status, a zero-filled 30-day daily series (Cameroon
//          time) and the top delivery regions.
// ─────────────────────────────────────────────
const ACTIVE_SHIPMENT_STATUSES = ['assigned', 'picked_up', 'in_transit', 'out_for_delivery'];
const ANALYTICS_TZ = 'Africa/Douala';

const getFirmAnalytics = async (req, res, next) => {
  try {
    const firm = await LogisticsCompany.findOne({ user_id: req.user._id }).select('_id').lean();
    if (!firm) return res.status(404).json({ success: false, message: 'Logistics profile not found.' });

    const since = new Date(Date.now() - 30 * 864e5);
    const [agg] = await Shipment.aggregate([
      { $match: { logistics_id: firm._id, ...NOT_AWAITING_PAYMENT } },
      {
        $facet: {
          byStatus: [{ $group: { _id: '$status', n: { $sum: 1 } } }],
          daily: [
            { $match: { createdAt: { $gte: since } } },
            { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: ANALYTICS_TZ } }, n: { $sum: 1 } } },
          ],
          regions: [
            { $group: { _id: { $ifNull: ['$delivery_address.region', 'Other'] }, n: { $sum: 1 } } },
            { $sort: { n: -1 } },
            { $limit: 4 },
          ],
        },
      },
    ]);

    const by = Object.fromEntries((agg?.byStatus || []).map((r) => [r._id, r.n]));
    const totals = {
      total: Object.values(by).reduce((a, b) => a + b, 0),
      delivered: by.delivered || 0,
      active: ACTIVE_SHIPMENT_STATUSES.reduce((sum, st) => sum + (by[st] || 0), 0),
      pending: by.pending || 0,
      failed: by.failed || 0,
      cancelled: by.cancelled || 0,
    };
    const finished = totals.delivered + totals.failed + totals.cancelled;

    // Zero-filled day keys in Cameroon time, oldest first.
    const dayKey = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: ANALYTICS_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    const counts = Object.fromEntries((agg?.daily || []).map((r) => [r._id, r.n]));
    const daily = Array.from({ length: 30 }, (_, i) => {
      const key = dayKey(new Date(Date.now() - (29 - i) * 864e5));
      return { date: key, count: counts[key] || 0 };
    });

    res.status(200).json({
      success: true,
      data: {
        totals,
        // delivered ÷ finished; null (not 100%) when nothing has finished yet
        delivery_rate: finished > 0 ? totals.delivered / finished : null,
        daily,
        regions: (agg?.regions || []).map((r) => ({ name: r._id, count: r.n })),
      },
    });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   GET /api/logistics/shipments/:id
// @desc    Firm (or admin) loads one assigned shipment for detail / deep links
// ─────────────────────────────────────────────
const getFirmShipmentById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid shipment id.' });
    }

    const populateOrder = {
      path: 'order_id',
      select:
        'total_amount products tracking_number createdAt order_status shipping_fee subtotal shipping_method delivery_description shipping_address payment_status payment_method',
      populate: {
        path: 'products.product_id',
        select: 'name images',
      },
    };

    const shipment = await Shipment.findById(id)
      .populate(populateOrder)
      .populate('vendor_id', 'store_name phone branding.logo')
      .populate('booked_by', 'name phone email')
      .populate('other_party.user_id', 'name phone email');

    if (!shipment) {
      return res.status(404).json({ success: false, message: 'Shipment not found.' });
    }

    if (req.user.role !== 'admin') {
      const firm = await LogisticsCompany.findOne({ user_id: req.user._id });
      if (!firm || shipment.logistics_id?.toString() !== firm._id.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied.' });
      }
      if (awaitingPayment(shipment)) return res.status(404).json({ success: false, message: 'Shipment not found.' });
    }

    res.status(200).json({ success: true, data: { shipment } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   PATCH /api/logistics/shipments/:id/status
// @desc    Logistics updates status (Requires proof for delivered/failed)
// ─────────────────────────────────────────────
const modifyShipmentStatus = async (req, res, next) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { status, note, proof_image, failure_reason, receiver_name, estimated_delivery } = req.body;
    const { id } = req.params;

    const shipment = await Shipment.findById(id).session(session);
    if (!shipment) throw new Error('Shipment not found.');

    // Update estimated delivery if provided
    if (estimated_delivery) {
      shipment.estimated_delivery = new Date(estimated_delivery);
    }

    // P2P shipments have no order — skip order checks and use P2P-specific logic
    // Shipments without a marketplace order: P2P bookings and agency-registered packages.
    const isP2P = shipment.type === 'p2p' || shipment.type === 'agency';
    const order = isP2P ? null : await Order.findById(shipment.order_id).session(session);
    if (!isP2P && !order) throw new Error('Associated order not found.');

    // ── GUARD: Couriers can only update orders using the logistics_partner method ──
    if (!isP2P && order.shipping_method !== 'logistics_partner') {
      throw new Error('This order is vendor-managed. Logistics partners cannot intervene.');
    }

    if (!isP2P && ['cancelled', 'refunded'].includes(order.order_status)) {
      throw new Error('Cannot update shipment for a cancelled or refunded order.');
    }

    const firm = await LogisticsCompany.findById(shipment.logistics_id).session(session);
    // The rider carrying this delivery may update it (routed here by rider.controller, which
    // limits riders to pickup → delivered/failed steps).
    const isAssignedRider = req.riderContext === true && shipment.rider_id?.toString() === req.user._id.toString();
    if (req.user.role !== 'admin' && firm?.user_id.toString() !== req.user._id.toString() && !isAssignedRider) {
      throw new Error('Access denied.');
    }
    if (awaitingPayment(shipment) && req.user.role !== 'admin') {
      await session.abortTransaction();
      await session.endSession();
      return res.status(409).json({ success: false, message: 'Waiting for payment. You can confirm this delivery once the customer has paid.' });
    }

    if (shipment.status === 'assigned' && shipment.require_pickup_pin &&
        ['picked_up','in_transit','out_for_delivery','delivered'].includes(status)) {
      const pinRecord = await Shipment.findById(id).select('+pickup_pin').session(session);
      const recent = Date.now() - new Date(shipment.pickup_last_attempt || 0).getTime() < 300000;
      if (recent && shipment.pickup_attempts >= 5) {
        await session.abortTransaction();
        await session.endSession();
        return res.status(429).json({success:false,message:'Too many attempts. Wait five minutes.'});
      }
      if (status !== 'picked_up' || !pinRecord.pickup_pin || req.body.pickup_pin !== pinRecord.pickup_pin) {
        await session.abortTransaction();
        await session.endSession();
        await Shipment.updateOne({_id:id,status:'assigned'},recent
          ? {$inc:{pickup_attempts:1},$set:{pickup_last_attempt:new Date()}}
          : {$set:{pickup_attempts:1,pickup_last_attempt:new Date()}});
        return res.status(400).json({success:false,message:'Confirm pickup with the six-digit pickup PIN.'});
      }
    }
    if (status === 'delivered' && require('../services/deliveryStops').nextStop(shipment)) {
      await session.abortTransaction();
      await session.endSession();
      return res.status(409).json({success:false,message:'Confirm all intermediate deliveries first.'});
    }
    const allowedTransitions = {
      pending: ['assigned', 'cancelled'],
      assigned: ['picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'failed', 'cancelled'],
      picked_up: ['in_transit', 'out_for_delivery', 'delivered', 'failed', 'cancelled'],
      in_transit: ['out_for_delivery', 'delivered', 'failed'],
      out_for_delivery: ['delivered', 'failed'],
      failed: ['assigned', 'cancelled'],
      delivered: [],
      cancelled: [],
    };
    if (!Object.hasOwn(allowedTransitions, status)) {
      throw new Error('Invalid shipment status.');
    }
    if (shipment.status === status) {
      await session.abortTransaction();
      session.endSession();
      return res.status(200).json({ success: true, message: 'Shipment is already at this status.', data: { shipment } });
    }
    if (!allowedTransitions[shipment.status]?.includes(status)) {
      throw new Error(`Invalid shipment transition: ${shipment.status} → ${status}.`);
    }

    // Validation for Delivered status
    if (status === 'delivered') {
      if (!proof_image && !note) throw new Error('Proof of delivery (image or note) is required.');
      shipment.proof_of_delivery = {
        image_url:     proof_image,
        note:          note,
        receiver_name: receiver_name,
        timestamp:     new Date()
      };
      // Agency packages paid on delivery: record the cash the rider took.
      if (shipment.type === 'agency' && shipment.agency_package?.payment_arrangement === 'pay_on_delivery') {
        const due = Number(shipment.agency_package.amount_due_on_delivery) || 0;
        const collected = req.body.cash_collected === undefined ? due : Math.round(Number(req.body.cash_collected));
        if (!Number.isFinite(collected) || collected < 0) throw new Error('Enter the cash collected, in whole XAF.');
        shipment.agency_package.collected_amount = collected;
        shipment.agency_package.collected_by = req.user._id;
        shipment.agency_package.collected_at = new Date();
        if (collected >= due) shipment.payment_status = 'paid';
      }
      // P2P cash on delivery: same, for the price the customer booked at.
      if (shipment.type === 'p2p' && shipment.cash_on_delivery?.amount > 0 && shipment.cash_on_delivery.collected_at == null) {
        const due = Number(shipment.cash_on_delivery.amount) || 0;
        const collected = req.body.cash_collected === undefined ? due : Math.round(Number(req.body.cash_collected));
        if (!Number.isFinite(collected) || collected < 0) throw new Error('Enter the cash collected, in whole XAF.');
        shipment.cash_on_delivery.collected_amount = collected;
        shipment.cash_on_delivery.collected_by = req.user._id;
        shipment.cash_on_delivery.collected_at = new Date();
        if (collected >= due) shipment.payment_status = 'paid';
      }
    }

    // Validation for Failed status
    if (status === 'failed') {
      if (!failure_reason) throw new Error('Reason for failure is required.');
      shipment.failure_reason = failure_reason;
    }

    shipment.status = status;
    shipment.shipment_logs.push({
      status,
      updated_by: req.user._id,
      timestamp:  new Date(),
      note:       note || ''
    });

    await shipment.save({ session });

    // ── P2P shipments: skip order-sync entirely, just notify parties ──
    if (isP2P) {

      // ── Credit logistics firm when P2P shipment is delivered ──
      // Only P2P money passes through the platform; agency packages are paid to the agency directly.
      // The agency holds the cash of a cash-on-delivery booking: it owes the platform its fee
      // instead of receiving a wallet payout.
      if (status === 'delivered' && shipment.type === 'p2p' && shipment.cash_on_delivery?.collected_at) {
        await AgencySettlement.updateOne(
          { shipment_id: shipment._id, kind: 'collection' },
          { $setOnInsert: {
            agency_id: shipment.logistics_id,
            rider_id: shipment.rider_id || null,
            amount_collected: shipment.cash_on_delivery.collected_amount || 0,
            amount_due: shipment.platform_fee || 0,
            reference: `AURA-COLL-${require('crypto').randomBytes(6).toString('hex').toUpperCase()}`,
            note: `Cash on delivery for ${shipment.tracking_code}`,
            recorded_by: req.user?._id || null,
          } },
          { upsert: true, session }
        );
      }
      if (status === 'delivered' && shipment.type === 'p2p' && shipment.payment_status === 'paid' && !shipment.cash_on_delivery?.amount) {
        // Determine logistics payout: base_price (excl. platform fee).
        // For older shipments without base_price stored, subtract platform_fee from total.
        const payoutAmount = shipment.base_price
          ? shipment.base_price
          : (shipment.price - (shipment.platform_fee || 0));

        // Guard against double-credit
        const alreadyPaid = await Transaction.findOne({
          user_id: firm.user_id,
          type: 'payout',
          description: { $regex: shipment.tracking_code },
        }).session(session);

        if (!alreadyPaid && payoutAmount > 0) {
          const logisticsUser = await creditBalance(firm.user_id, payoutAmount, session);
          if (logisticsUser) {
            await Transaction.create([{
              user_id:     firm.user_id,
              type:        'payout',
              amount:      payoutAmount,
              reference:   `P2P-PAYOUT-${Date.now()}-${shipment.tracking_code}`,
              status:      'completed',
              description: `P2P delivery payout — ${shipment.tracking_code}`,
              gateway:     'wallet',
              metadata:    { tracking_code: shipment.tracking_code, shipment_id: shipment._id, type: 'p2p' },
            }], { session, ordered: true });

            console.log(`📦 P2P logistics firm credited ${payoutAmount} XAF for shipment ${shipment.tracking_code}.`);
          }
        }
      }

      await session.commitTransaction();
      session.endSession();

      // Non-blocking P2P notifications (in-app, email, and SMS)
      setImmediate(async () => {
        try {
          const { sendNotification } = require('../utils/notifier');
          const { sendEmail } = require('../utils/emailService');
          const { sendShipmentStatusSMS } = require('../utils/smsService');
          const webUrl = process.env.WEB_CLIENT_URL || 'https://auradime.com';
          const statusLabel = status.replace(/_/g, ' ');
          const trackLink = `/delivery/track?code=${shipment.tracking_code}`;

          // Notify booker (auth user)
          if (shipment.booked_by) {
            await sendNotification(req.app, shipment.booked_by, {
              title: `Delivery Update: ${statusLabel}`,
              message: `Your delivery ${shipment.tracking_code} is now ${statusLabel}.`,
              type: 'p2p_status',
              metadata: { target_id: shipment._id, tracking_code: shipment.tracking_code, link: trackLink, status },
            });
            // Send SMS to booker (if phone available)
            if (shipment.booked_by.phone) {
              await sendShipmentStatusSMS(shipment.booked_by.phone, shipment.tracking_code, status);
            }
          }
          // Notify other party (auth user)
          if (shipment.other_party?.user_id) {
            await sendNotification(req.app, shipment.other_party.user_id, {
              title: `Delivery Update: ${statusLabel}`,
              message: `Delivery ${shipment.tracking_code} is now ${statusLabel}.`,
              type: 'p2p_status',
              metadata: { target_id: shipment._id, tracking_code: shipment.tracking_code, link: trackLink, status },
            });
            // Send SMS to other party (if phone available)
            if (shipment.other_party.phone) {
              await sendShipmentStatusSMS(shipment.other_party.phone, shipment.tracking_code, status);
            }
          }
          // Email and SMS for guest booker
          if (shipment.guest_booker?.email) {
            await sendEmail({
              to: shipment.guest_booker.email,
              subject: `Delivery ${shipment.tracking_code} — ${statusLabel}`,
              html: `<p>Your delivery <strong>${shipment.tracking_code}</strong> is now <strong>${statusLabel}</strong>.</p><p>Track it at: <a href="${webUrl}${trackLink}">${webUrl}${trackLink}</a></p>`,
            });
          }
          if (shipment.guest_booker?.phone) {
            await sendShipmentStatusSMS(shipment.guest_booker.phone, shipment.tracking_code, status);
          }
          // Email and SMS for guest other party
          if (shipment.other_party?.email && !shipment.other_party?.user_id) {
            await sendEmail({
              to: shipment.other_party.email,
              subject: `Delivery ${shipment.tracking_code} — ${statusLabel}`,
              html: `<p>Delivery <strong>${shipment.tracking_code}</strong> is now <strong>${statusLabel}</strong>.</p><p>Track it at: <a href="${webUrl}${trackLink}">${webUrl}${trackLink}</a></p>`,
            });
          }
          if (shipment.other_party?.phone && !shipment.other_party?.user_id) {
            await sendShipmentStatusSMS(shipment.other_party.phone, shipment.tracking_code, status);
          }
        } catch (notifyErr) {
          console.error('[logistics] P2P notification error:', notifyErr.message);
        }
      });

      return res.json({ success: true, message: `Shipment status updated to ${status}`, data: { shipment } });
    }

    // ── Sync Order Status (marketplace only) ─────────────────────────
    let orderCompleted = false;

    if (status === 'delivered') {
      const otherShipments = await Shipment.find({
        order_id: order._id,
        _id: { $ne: shipment._id }
      }).session(session);

      const allDelivered = otherShipments.every(s => s.status === 'delivered');
      if (allDelivered) {
        order.order_status = 'delivered';

        const escrow = await Escrow.findOne({ order_id: order._id }).session(session);
        const isLogisticsOrder = !!(order.shipping_method === 'logistics_partner' && order.logistics_company_id);
        const isEscrowOrder = !!(escrow && escrow.status === 'held');

        // ── STEP 1: Pay logistics firm their shipping fee via wallet.
        // Skip COD: the firm already collected the shipping fee in cash from the customer.
        if (isLogisticsOrder && order.shipping_fee > 0 && order.payment_method !== 'pay_on_delivery') {
          const logisticsAlreadyPaid = isEscrowOrder ? escrow.logistics_settled : false;

          if (!logisticsAlreadyPaid) {
            // Check transaction log as additional guard for non-escrow orders
            const alreadyTxn = !isEscrowOrder
              ? await Transaction.findOne({
                  user_id: firm.user_id,
                  order_id: order._id,
                  type: 'payout',
                  description: { $regex: 'Delivery payout' }
                }).session(session)
              : null;

            if (!alreadyTxn) {
              const logisticsUser = await creditBalance(firm.user_id, order.shipping_fee, session);
              if (logisticsUser) {
                await Transaction.create([{
                  user_id:     firm.user_id,
                  type:        'payout',
                  amount:      order.shipping_fee,
                  reference:   `LOG-${generateTxRef()}`,
                  status:      'completed',
                  description: `Delivery payout for Order #${order._id.toString().slice(-6).toUpperCase()}`,
                  order_id:    order._id,
                  gateway:     'wallet'
                }], { session, ordered: true });

                if (isEscrowOrder) {
                  escrow.logistics_settled = true;
                  await escrow.save({ session });
                }

                console.log(`📦 Logistics firm credited ${order.shipping_fee} XAF for Order #${order._id.toString().slice(-6).toUpperCase()}.`);
              }
            }
          }
        }

        // ── STEP 2: Resolve vendor + order finalization based on payment type ──

        if (isEscrowOrder) {
          // ── ESCROW + LOGISTICS: Logistics fee settled above. Vendor funds remain held.
          // Order stays 'delivered'. Customer must confirm to release vendor escrow.
          escrow.vendor_confirmed = true; // logistics delivery acts as vendor confirmation
          markEscrowDelivered(escrow, shipment.proof_of_delivery?.timestamp || new Date());
          await escrow.save({ session });

          console.log(`🔒 Escrow order #${order._id} delivered by logistics. Vendor funds held. Awaiting customer confirmation.`);

          // Notify customer to confirm arrival
          setImmediate(async () => {
            const customer = await User.findById(order.customer_id).select('name email').lean();
            const deliveryTpl = templates.deliveryConfirmationRequest({
              order: order.toObject(),
              customer,
              webUrl: process.env.WEB_CLIENT_URL,
              dashboardLink: `${process.env.WEB_CLIENT_URL}/orders/${order._id}`,
              message: `Order #${order._id.toString().slice(-6).toUpperCase()} was delivered by the carrier. Please confirm receipt to release funds to the vendor.`,
            });

            sendNotification(req.app, order.customer_id, {
              title: 'Your order has been delivered',
              message: `Order #${order._id.toString().slice(-6).toUpperCase()} was delivered by the carrier. Please confirm receipt to release funds to the vendor.`,
              type: 'order_status',
              metadata: { order_id: order._id, link: `/orders/${order._id}`, status: 'delivered' },
              sendEmail: true,
              emailTemplate: deliveryTpl,
              orderDetails: order.toObject(),
              role: 'customer',
              emailLink: `${process.env.WEB_CLIENT_URL}/orders/${order._id}`,
            });
          });

        } else if (order.payment_method === 'pay_on_delivery') {
          // ── COD + LOGISTICS: Customer pays logistics in cash. Credit vendor subtotal immediately.
          const vendorAccount = await Vendor.findById(order.vendor_id).session(session);
          if (vendorAccount) {
            const existingCodPayout = await Transaction.findOne({
              user_id:  vendorAccount.user_id,
              order_id: order._id,
              type:     'payout',
              status:   'completed',
            }).session(session);

            if (!existingCodPayout) {
              const vendorBaseAmount = isLogisticsOrder ? order.subtotal : order.total_amount;
              const vendorUser = await creditBalance(vendorAccount.user_id, vendorBaseAmount, session);
              if (vendorUser) {
                await Transaction.create([{
                  user_id:     vendorAccount.user_id,
                  type:        'payout',
                  amount:      vendorBaseAmount,
                  reference:   generateTxRef(),
                  status:      'completed',
                  description: `COD payment settled via logistics (Order #${order._id.toString().slice(-6).toUpperCase()})`,
                  order_id:    order._id,
                }], { session, ordered: true });
                // The vendor was paid from platform funds while the cash sits with the
                // agency: record what the agency now owes so collections reconcile.
                if (isLogisticsOrder) {
                  await AgencySettlement.updateOne(
                    { order_id: order._id, kind: 'collection' },
                    { $setOnInsert: {
                      agency_id: shipment.logistics_id?._id || shipment.logistics_id,
                      shipment_id: shipment._id,
                      rider_id: shipment.rider_id || null,
                      amount_collected: Number(order.total_amount) || 0,
                      amount_due: vendorBaseAmount,
                      reference: `AURA-COLL-${require('crypto').randomBytes(6).toString('hex').toUpperCase()}`,
                      note: `Pay-on-delivery cash for Order #${order._id.toString().slice(-6).toUpperCase()}`,
                      recorded_by: req.user?._id || null,
                    } },
                    { upsert: true, session }
                  );
                }

                orderCompleted = true;
              }
            }

            order.payment_status = 'paid';
            order.order_status = 'completed';
          }

        } else {
          // ── NON-ESCROW DIGITAL PAYMENT + LOGISTICS ──────────────────────────
          // settle.service.js#handleVendorPayout already credits the vendor at
          // checkout for standard digital payments (direct, non-escrow path).
          // Guard against double-credit: only pay if no completed payout exists.
          const vendorAccount = await Vendor.findById(order.vendor_id).session(session);
          if (vendorAccount) {
            const existingPayout = await Transaction.findOne({
              user_id:  vendorAccount.user_id,
              order_id: order._id,
              type:     'payout',
              status:   'completed',
            }).session(session);

            if (!existingPayout) {
              // Fallback: vendor was not credited at checkout — pay now.
              const { platformSettings, effectiveSettings } = await getEffectivePlatformSettings(order.vendor_id, session);
              const { platformFee, vendorPayout } = calculatePlatformFees(order.subtotal, effectiveSettings);
              await creditBalance(vendorAccount.user_id, vendorPayout, session);

              if (platformFee > 0) {
                platformSettings.platform_wallet_balance = (platformSettings.platform_wallet_balance || 0) + platformFee;
                await platformSettings.save({ session });
              }

              await Transaction.create([{
                user_id:     vendorAccount.user_id,
                type:        'payout',
                amount:      vendorPayout,
                reference:   generateTxRef(),
                status:      'completed',
                description: `Vendor payout on logistics delivery (Order #${order._id.toString().slice(-6).toUpperCase()})`,
                order_id:    order._id,
                gateway:     'wallet'
              }], { session, ordered: true });

              orderCompleted = true; // only notify vendor when payment is freshly released
            }

            order.order_status = 'completed';
          }
        }

        await order.save({ session });
      }
    } else if (['picked_up', 'assigned', 'in_transit', 'out_for_delivery'].includes(status)) {
      order.order_status = 'shipped';
      await order.save({ session });
    }

    // ─────────────────────────────────────────────
    // NOTE: Email to customer is sent below with the proper template
    // ─────────────────────────────────────────────

    // If order is completed (via auto-release logic above), notify the logistics partner
    if (order.order_status === 'completed' || order.order_status === 'delivered') {
      await sendNotification(req.app, firm.user_id, {
        title: 'Shipment Successfully Closed',
        message: `Shipment for Order #${order._id.toString().slice(-6).toUpperCase()} is confirmed delivered and settled.`,
        type: 'logistics_update',
        metadata: { order_id: order._id, shipment_id: shipment._id, link: `/logistics/manifests?shipmentId=${shipment._id}` },
        sendEmail: true,
        overrideEmail: firm.contact_email,
        emailLink: `${process.env.WEB_CLIENT_URL}/logistics/manifests?shipmentId=${shipment._id}`,
        orderDetails: {
          ...order.toObject(),
          shipment: shipment.toObject(),
          logistics_name: firm.company_name,
        },
        role: 'logistics'
      });
    }

    await session.commitTransaction();
    session.endSession();

    // ── Post-commit notifications & emails ────────────────────────────
    const customer = await User.findById(order.customer_id).select('name email');
    const vendor   = await Vendor.findById(order.vendor_id).populate('user_id', 'name email store_name');

    // Email/notify customer about shipment status change
    if (customer) {
      const webUrl = process.env.WEB_CLIENT_URL;
      const orderForEmail = {
        ...order.toObject(),
        shipment: shipment.toObject(),
        logistics_name: firm.company_name,
        customer_name: customer.name,
      };
      const statusTpl = templates.shipmentStatusChanged({
        shipment,
        order: orderForEmail,
        recipient: customer,
        status,
        webUrl,
        dashboardLink: `${webUrl}/orders/${order._id}`,
      });
      await sendNotification(req.app, order.customer_id, {
        title:         `Shipment Update: ${status.replace(/_/g, ' ')}`,
        message:       statusTpl.text,
        type:          'order_status',
        metadata:      { shipment_id: shipment._id, order_id: order._id, link: `/orders/${order._id}`, status },
        sendEmail:     true,
        emailTemplate: statusTpl,
        orderDetails:  orderForEmail,
        emailLink:     `${webUrl}/orders/${order._id}`,
        webUrl,
        role:          'customer'
      });
    }

    // If vendor is a separate entity, also notify them
    if (vendor?.user_id?._id) {
      const webUrl = process.env.WEB_CLIENT_URL;
      const orderForEmail = {
        ...order.toObject(),
        shipment: shipment.toObject(),
        logistics_name: firm.company_name,
      };
      const vendorStatusTpl = templates.shipmentStatusChanged({
        shipment,
        order: orderForEmail,
        recipient: vendor.user_id,
        status,
        webUrl,
        dashboardLink: `${webUrl}/vendor/orders?orderId=${order._id}`,
      });
      await sendNotification(req.app, vendor.user_id._id, {
        title:         `Shipment Update: ${status.replace(/_/g, ' ')}`,
        message:       vendorStatusTpl.text,
        type:          'order_status',
        metadata:      { shipment_id: shipment._id, order_id: order._id, link: '/vendor/orders', status },
        sendEmail:     true,
        emailTemplate: vendorStatusTpl,
        orderDetails:  orderForEmail,
        emailLink:     `${webUrl}/vendor/orders?orderId=${order._id}`,
        webUrl,
        role:          'vendor'
      });
    }

    // If escrow released → notify vendor payment
    if (orderCompleted && vendor?.user_id?._id) {
      const completedTpl = templates.orderCompleted({ order, vendor });
      await sendNotification(req.app, vendor.user_id._id, {
        title:         'Order Completed — Payment Released',
        message:       `Payment for Order #${order._id.toString().slice(-6).toUpperCase()} has been released to your wallet.`,
        type:          'payment_received',
        metadata:      { order_id: order._id, link: '/wallet' },
        sendEmail:     true,
        emailTemplate: completedTpl,
        role:          'vendor'
      });
    }

    // Push real-time balance updates — include live balance so TopNav updates instantly (no API roundtrip)
    try {
      const { emitWalletUpdate } = require('../utils/walletSocket');
      const io = req.app?.get?.('io');
      const payload = { type: 'payout', reference: order._id };
      // Logistics company was credited for shipping fee at delivery
      if (
        firm?.user_id &&
        order.shipping_fee > 0 &&
        order.payment_method !== 'pay_on_delivery' &&
        (order.order_status === 'completed' || order.order_status === 'delivered')
      ) {
        await emitWalletUpdate(io, firm.user_id, payload);
      }
      // Vendor was credited (COD path or non-escrow fallback at delivery)
      if (orderCompleted && vendor?.user_id?._id) {
        await emitWalletUpdate(io, vendor.user_id._id, payload);
      }
    } catch (_) { /* non-critical */ }

    res.status(200).json({ success: true, message: 'Status updated.', data: { shipment } });
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    res.status(400).json({ success: false, message: error.message });
  }
};

// ─────────────────────────────────────────────
// @route   GET /api/logistics/shipments/vendor
// @desc    Vendors pulls their specific shipment tickets
// ─────────────────────────────────────────────
const getVendorShipments = async (req, res, next) => {
  try {
    const vendor = await Vendor.findOne({ user_id: req.user._id });
    if (!vendor) return res.status(403).json({ success: false, message: 'Unregistered Vendor profile.' });

    const shipments = await Shipment.find({ vendor_id: vendor._id })
      .populate('order_id', 'total_amount products tracking_number createdAt')
      .populate('logistics_company_id', 'company_name contact_phone')
      .sort('-createdAt');

    res.status(200).json({ success: true, count: shipments.length, data: { shipments } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   GET /api/logistics
// @desc    Get all active/verified logistics firms
// ─────────────────────────────────────────────
const getPublicLogisticsFirms = async (req, res, next) => {
  try {
    const firms = await LogisticsCompany.find({ is_verified: true })
      .select('company_name contact_email contact_phone service_regions vehicle_types');
    res.status(200).json({ success: true, count: firms.length, data: { firms } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   GET /api/logistics/zones
// @desc    Get all logistic zones (Regions & Quartiers)
// ─────────────────────────────────────────────
const getZones = async (req, res, next) => {
  try {
    const zones = await LogisticZone.find({ is_active: true }).populate('parent_id', 'name').sort('name');
    res.status(200).json({ success: true, data: { zones } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   GET /api/logistics/profile
// @desc    Get current logistics firm profile & pricing
// ─────────────────────────────────────────────
const getProfile = async (req, res, next) => {
  try {
    let firm = await LogisticsCompany.findOne({ user_id: req.user._id });
    if (!firm) return res.status(404).json({ success: false, message: 'Logistics profile not found.' });

    // Auto-heal: if the company paid their subscription but is_verified was never set
    // (e.g. paid before the auto-verify fix), set it now so they appear at checkout.
    if (!firm.is_verified) {
      const UserSubscription = require('../models/UserSubscription.model');
      const activeSub = await UserSubscription.findOne({
        user_id: req.user._id,
        role: 'logistics',
        status: 'active',
      });
      if (activeSub) {
        firm = await LogisticsCompany.findByIdAndUpdate(
          firm._id,
          { $set: { is_verified: true } },
          { returnDocument: "after" }
        );
      }
    }

    res.status(200).json({ success: true, data: { firm } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   PATCH /api/logistics/profile
// @desc    Update logistics firm name, contact, logo/banner
// ─────────────────────────────────────────────
const updateProfile = async (req, res, next) => {
  try {
    const { company_name, contact_email, contact_phone, logo, banner } = req.body;

    const firm = await LogisticsCompany.findOneAndUpdate(
      { user_id: req.user._id },
      {
        company_name,
        contact_email,
        contact_phone,
        logo,
        banner
      },
      { returnDocument: 'after', runValidators: true }
    );

    if (!firm) return res.status(404).json({ success: false, message: 'Logistics profile not found.' });

    res.status(200).json({ success: true, message: 'Logistics profile updated successfully.', data: { firm } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────
// @route   PATCH /api/logistics/pricing
// @desc    Update route pricing & pickup regions
// ─────────────────────────────────────────────
const updatePricing = async (req, res, next) => {
  try {
    const { quartier_prices, supported_pickup_regions } = req.body;

    const sanitizedPrices = (quartier_prices || []).map(p => ({
      quartier: p.quartier,
      price:    Number(p.price)
    }));

    const firm = await LogisticsCompany.findOneAndUpdate(
      { user_id: req.user._id },
      {
        quartier_prices: sanitizedPrices,
        supported_pickup_regions: supported_pickup_regions || []
      },
      { returnDocument: 'after', runValidators: true }
    );

    if (!firm) return res.status(404).json({ success: false, message: 'Logistics profile not found.' });

    res.status(200).json({ success: true, message: 'Pricing matrix updated successfully.', data: { firm } });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getFirmAnalytics,
  onboardLogistics,
  getFirmShipments,
  getFirmShipmentById,
  getVendorShipments,
  modifyShipmentStatus,
  getSearchCompatibleFirms,
  getPublicLogisticsFirms,
  getZones,
  getProfile,
  updateProfile,
  updatePricing
};
