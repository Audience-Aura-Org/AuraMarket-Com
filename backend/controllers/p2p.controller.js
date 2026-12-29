/**
 * controllers/p2p.controller.js
 * Auradime — P2P Pickup & Delivery Controller
 */

const mongoose = require('mongoose');
const crypto = require('crypto');
const Shipment = require('../models/Shipment.model');
const User = require('../models/User.model');
const Transaction = require('../models/Transaction.model');
const PlatformSettings = require('../models/PlatformSettings.model');
const { generateTrackingCode } = require('../services/logistics.service');
const { isShipmentParty, redactShipmentForPublic } = require('../utils/trackingPrivacy');
const { confirmedPoint } = require('../utils/geoPoint');
const { rememberLater } = require('../services/savedAddress.service');
const { withMobileMoneyFallback } = require('../services/payment/mobileMoneyFallback');
const {normalizeStops,quoteTrip,nextStop} = require('../services/deliveryStops');
const { getQuotes, getQuoteForProvider } = require('../services/p2p.service');
const LogisticsCompany = require('../models/LogisticsCompany.model');
const { creditBalance } = require('../services/wallet.service');
const { sendNotification } = require('../utils/notifier');
const { sendEmail } = require('../utils/emailService');
const { uploadToS3, isS3Enabled } = require('../utils/s3');
const pawapay = require('../services/payment/gateways/pawapay.gateway');
const payunit = require('../services/payunit.service');
const eversend = require('../services/eversend.service');
const { applyMobileMoneyCollectionFee } = require('../utils/mobileMoneyFees');

const JWT_SECRET = process.env.JWT_SECRET;

// ── Helpers ────────────────────────────────────────────────────────────

const hashOtp = (otp) =>
  crypto.createHmac('sha256', JWT_SECRET).update(String(otp)).digest('hex');

const genRef = (prefix) => `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

/**
 * Sanitize phone to E.164 format (Cameroon default).
 */
const sanitizePhone = (phone, country = 'CM') => {
  if (!phone) return phone;
  let cleaned = String(phone).replace(/[^\d+]/g, '');
  if (cleaned.startsWith('00')) cleaned = '+' + cleaned.slice(2);
  if (!cleaned.startsWith('+')) {
    if (cleaned.startsWith('0')) cleaned = cleaned.slice(1);
    cleaned = cleaned.startsWith('237') ? `+${cleaned}` : `+237${cleaned}`;
  }
  return cleaned;
};

/**
 * Initiate a mobile money collection for a P2P shipment.
 * Called AFTER the shipment has been committed to the DB.
 * Creates a pending Transaction linked to the shipment and triggers the
 * USSD push on the subscriber's phone.
 *
 * @returns {{ gateway, reference, checkout_url, collection_fee, gross_amount }}
 */
const initiateP2PGatewayPayment = async ({ gateway, phone, amount, platformFee, user, shipment, trackingCode, req }) => {
  const currency = 'XAF';
  const provider = gateway === 'pawapay' && phone ? pawapay.detectProvider(phone) : null;
  const feeBreakdown = applyMobileMoneyCollectionFee(amount, gateway, currency, { provider });

  const sharedMeta = {
    shipment_id: shipment._id,
    tracking_code: trackingCode,
    net_amount: feeBreakdown.netAmount,
    collection_fee: feeBreakdown.collectionFee,
    gross_amount: feeBreakdown.grossAmount,
    platform_fee: platformFee,
    type: 'p2p',
  };

  // ── PawaPay ────────────────────────────────────────────────────────
  if (gateway === 'pawapay') {
    const correspondent = pawapay.detectProvider(phone);
    if (!pawapay.isSupportedCameroonProvider(correspondent)) {
      throw new Error(pawapay.UNSUPPORTED_PROVIDER_MESSAGE);
    }
    // pawapay.initialize() creates the deposit + Transaction internally
    const result = await pawapay.initialize({
      user,
      amount: feeBreakdown.grossAmount,
      currency,
      orderIds: [],
      fields: { phone, provider: correspondent, feeBreakdown, paymentContext: sharedMeta },
      req,
    });
    return { gateway: 'pawapay', reference: result.reference, checkout_url: result.checkout_url, collection_fee: feeBreakdown.collectionFee, gross_amount: feeBreakdown.grossAmount };
  }

  // ── PayUnit ────────────────────────────────────────────────────────
  if (gateway === 'payunit') {
    const publicWebUrl = process.env.WEB_CLIENT_URL || 'https://auradime.com';
    const apiUrl = process.env.API_PUBLIC_URL || process.env.BACKEND_PUBLIC_URL || `${req.protocol}://${req.hostname}`;
    const transactionRef = payunit.cleanTransactionId(('AU' + Date.now() + String(user._id).slice(-5)).toUpperCase());
    const returnUrl = `${publicWebUrl}/wallet/verify?gateway=payunit&ref=${transactionRef}`;
    const notifyUrl = `${apiUrl}/api/v1/payments/payunit/webhook`;

    await Transaction.create({
      user_id: user._id, type: 'payment', amount, currency, reference: transactionRef,
      gateway_transaction_id: transactionRef, status: 'pending', gateway: 'payunit',
      description: 'P2P delivery payment - ' + trackingCode,
      metadata: { ...sharedMeta, phone: payunit.normalizePhoneIntl(phone, 'CM') },
    });
    const init = await payunit.initializePayment({ amount: feeBreakdown.grossAmount, currency, transactionId: transactionRef, returnUrl, notifyUrl, country: 'CM' });

    let direct = null;
    const resolvedProvider = payunit.detectCmProvider(phone);
    try {
      direct = await payunit.makeMobilePayment({ amount: feeBreakdown.grossAmount, currency, transactionId: transactionRef, returnUrl, notifyUrl, phone, provider: resolvedProvider });
    } catch (mpeError) {
      if (payunit.isTimeoutError(mpeError)) {
        console.warn('[P2P PayUnit] makepayment timed out — may still process');
      } else if (mpeError.response?.status === 422 || mpeError.response?.status === 417) {
        throw new Error('A payment is already pending on your phone. Please approve the USSD prompt or wait a few minutes and try again.');
      } else {
        throw mpeError;
      }
    }

    const gatewayData = direct?.data || init?.data || {};
    await Transaction.updateOne({ reference: transactionRef }, { $set: {
      gateway_transaction_id: gatewayData.transaction_id || transactionRef,
      gateway_response: { initialize: init?.raw || null, makepayment: direct?.raw || null },
      'metadata.provider': resolvedProvider,
    } });

    return { gateway: 'payunit', reference: transactionRef, checkout_url: init?.data?.transaction_url || returnUrl, collection_fee: feeBreakdown.collectionFee, gross_amount: feeBreakdown.grossAmount };
  }

  // ── Eversend ───────────────────────────────────────────────────────
  if (gateway === 'eversend') {
    const transactionRef = `AURA-${Date.now()}-${user._id}`;
    const redirectUrl = `${process.env.WEB_CLIENT_URL || 'https://auradime.com'}/wallet/verify?gateway=eversend&ref=${transactionRef}`;
    const nameParts = (user.name || '').split(' ');
    const sanitized = sanitizePhone(phone);

    const isSandbox = process.env.EVERSEND_SANDBOX_MODE === 'true';
    let gatewayTxId = null;
    let checkoutUrl = null;

    await Transaction.create({
      user_id: user._id, type: 'payment', amount, currency, reference: transactionRef,
      status: 'pending', gateway: 'eversend', description: 'P2P delivery payment - ' + trackingCode,
      metadata: { ...sharedMeta, ...(isSandbox ? { is_sandbox: true } : {}) },
    });

    if (isSandbox) {
      gatewayTxId = `SBX-${Date.now()}`;
      checkoutUrl = `${redirectUrl}&sandbox=true`;
    } else {
      const result = await eversend.initiateCollection({
        amount: feeBreakdown.grossAmount, currency, phone: sanitized, country: 'CM',
        firstName: nameParts[0] || 'Aura', lastName: nameParts.slice(1).join(' ') || 'User',
        email: user.email, redirectUrl, transactionRef,
      });
      if (!result || result.success === false) throw new Error(result?.message || 'Eversend payment initiation failed');
      const rd = result?.data || result;
      gatewayTxId = rd?.transactionId || rd?.transaction_id || null;
      checkoutUrl = rd?.checkoutUrl || rd?.checkout_url || rd?.paymentUrl || null;
    }

    await Transaction.updateOne({ reference: transactionRef }, { $set: { gateway_transaction_id: gatewayTxId } });

    return { gateway: 'eversend', reference: transactionRef, checkout_url: checkoutUrl || redirectUrl, collection_fee: feeBreakdown.collectionFee, gross_amount: feeBreakdown.grossAmount };
  }

  throw new Error(`Unsupported payment gateway: ${gateway}`);
};

// ── GET QUOTE ──────────────────────────────────────────────────────────

const getP2PQuote = async (req, res) => {
  try {
    const { pickup_zone_id, dropoff_zone_id, weight_tier, pickup_location, dropoff_location } = req.body;

    if (!confirmedPoint(pickup_location) || !confirmedPoint(dropoff_location)) return res.status(400).json({success:false,message:'Select pickup and delivery addresses from search.'});
    if (!mongoose.isValidObjectId(pickup_zone_id) || !mongoose.isValidObjectId(dropoff_zone_id)) {
      return res.status(400).json({ success: false, message: 'Select supported pickup and delivery addresses.' });
    }

    const stops = normalizeStops(req.body.extra_stops);
    if (!stops) return res.status(400).json({success:false,message:'Choose up to two additional pinned stops.'});
    const result = await quoteTrip(getQuotes, {
      pickup_zone_id,
      dropoff_zone_id,
      weight_tier: weight_tier || 'light',
      pickup_location: confirmedPoint(pickup_location),
      dropoff_location: confirmedPoint(dropoff_location),
    }, stops);

    const settings = await PlatformSettings.getSettings();
    return res.json({ success: true, data: { ...result, cash_on_delivery: codOffer(settings) } });
  } catch (err) {
    console.error('[p2p] getP2PQuote error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to get quote' });
  }
};

// ── CREATE P2P SHIPMENT ────────────────────────────────────────────────

// What the booking screen may offer: cash on delivery on/off and its ceiling (0 = none).
const codOffer = (settings) => ({ enabled: settings.p2p_cod_enabled !== false, max_amount: Number(settings.p2p_cod_max_amount) || 0 });

/**
 * Why this account may not book cash on delivery right now (null = it may):
 * a debt from a late cash cancellation (cleared from the wallet when it can be),
 * too many open cash bookings, or cash deliveries refused at the door.
 */
const COD_REFUSALS_ALLOWED = 2;
const COD_REFUSAL_WINDOW_DAYS = 90;
const codBlockReason = async (user, settings) => {
  const User = require('../models/User.model');
  const fresh = await User.findById(user._id).select('delivery_debt wallet_balance').lean();
  const debt = Number(fresh?.delivery_debt) || 0;
  if (debt > 0) {
    const { debitBalance } = require('../services/wallet.service');
    const paid = (fresh.wallet_balance || 0) >= debt && await debitBalance(user._id, debt);
    if (paid) {
      await User.updateOne({ _id: user._id }, { $inc: { delivery_debt: -debt } });
      await Transaction.create({ user_id: user._id, type: 'payment', amount: debt, reference: genRef('P2P-DEBT'), status: 'completed',
        description: 'Cancellation fee from an earlier cash delivery', gateway: 'wallet', metadata: { kind: 'cancellation_fee_debt' } });
    } else {
      return `You owe ${debt.toLocaleString('en-US')} XAF from a cancelled cash delivery. Top up your wallet to clear it, or pay this delivery with Mobile Money.`;
    }
  }
  const maxOpen = Number(settings.p2p_cod_max_open ?? 2);
  if (maxOpen > 0) {
    const open = await Shipment.countDocuments({ booked_by: user._id, type: 'p2p', payment_method: 'cash_on_delivery', status: { $in: ['assigned', 'picked_up', 'in_transit', 'out_for_delivery'] } });
    if (open >= maxOpen) return `You already have ${maxOpen} open cash deliveries. Pay this one with Mobile Money, or wait until one is delivered.`;
  }
  const refused = await Shipment.countDocuments({ booked_by: user._id, type: 'p2p', payment_method: 'cash_on_delivery', status: 'failed',
    updatedAt: { $gte: new Date(Date.now() - COD_REFUSAL_WINDOW_DAYS * 864e5) } });
  if (refused >= COD_REFUSALS_ALLOWED) return 'Cash on delivery is off for your account after cash deliveries were refused. Pay with Mobile Money.';
  return null;
};

const createP2PShipment = async (req, res) => {
  if (!req.user) return res.status(401).json({ success: false, message: 'Sign in to book a delivery.' });
  // Cash on delivery: the rider collects the price at drop-off, so no Mobile Money request.
  const cashOnDelivery = req.body?.payment_method === 'cash_on_delivery';
  if (!cashOnDelivery && !['pawapay', 'payunit', 'eversend'].includes(req.body?.payment_method)) {
    return res.status(400).json({ success: false, message: 'Pay with Mobile Money or cash on delivery.' });
  }
  const stops = normalizeStops(req.body.extra_stops,true);
  if (!stops) return res.status(400).json({success:false,message:'Confirm an address, name and phone for each extra stop.'});
  const bookingKey = req.body.booking_key;
  if (bookingKey !== undefined && (typeof bookingKey !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(bookingKey))) {
    return res.status(400).json({ success:false, message:'Invalid booking identifier.' });
  }
  const momoPhone = String(req.body.momo_phone || req.user.phone || '').replace(/[()\s-]/g, '');
  if (!cashOnDelivery && !/^(?:(?:\+|00)?237)?6\d{8}$/.test(momoPhone)) {
    return res.status(400).json({ success: false, message: 'Enter a valid Cameroon Mobile Money number.' });
  }
  if (req.body.scheduled_pickup && !(Date.parse(req.body.scheduled_pickup) > Date.now())) {
    return res.status(400).json({ success: false, message: 'Choose a future pickup time.' });
  }
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const settings = await PlatformSettings.getSettings(session);

    if (!settings.p2p_enabled) {
      await session.abortTransaction();
      return res.status(400).json({ success: false, message: 'P2P delivery is not currently available' });
    }

    const {
      direction,
      pickup_address,
      dropoff_address,
      package_details,
      other_party,
      scheduled_pickup,
      payment_method,
      provider_id,
    } = req.body;

    // Validate provider selection
    if (!provider_id) {
      await session.abortTransaction();
      return res.status(400).json({ success: false, message: 'provider_id is required — select a delivery provider' });
    }

    // Validate direction
    if (!['send', 'request_pickup'].includes(direction)) {
      await session.abortTransaction();
      return res.status(400).json({ success: false, message: 'direction must be "send" or "request_pickup"' });
    }

    // Validate prohibited items confirmation
    if (!package_details?.prohibited_items_confirmed) {
      await session.abortTransaction();
      return res.status(400).json({ success: false, message: 'You must confirm no prohibited items are included' });
    }

    // KYC check for high-value packages
    const declaredValue = package_details?.declared_value || 0;
    if (declaredValue > settings.p2p_kyc_threshold) {
      if (!req.user) {
        await session.abortTransaction();
        return res.status(400).json({ success: false, message: 'Account with KYC verification required for high-value packages' });
      }
      if (req.user.verification_status !== 'verified') {
        await session.abortTransaction();
        return res.status(400).json({ success: false, message: 'KYC verification required for packages above ' + settings.p2p_kyc_threshold + ' XAF' });
      }
    }

    // Validate zone IDs
    if (!confirmedPoint(pickup_address?.location) || !confirmedPoint(dropoff_address?.location)) {
      await session.abortTransaction();
      return res.status(400).json({success:false,message:'Select pickup and delivery addresses from search.'});
    }
    if (!mongoose.isValidObjectId(pickup_address?.zone_id) || !mongoose.isValidObjectId(dropoff_address?.zone_id)) {
      await session.abortTransaction();
      return res.status(400).json({ success: false, message: 'Select supported pickup and delivery addresses.' });
    }

    // Validate provider is enabled and get quote for this specific provider
    const quote = await quoteTrip(getQuoteForProvider, {
      provider_id,
      pickup_zone_id: pickup_address.zone_id,
      dropoff_zone_id: dropoff_address.zone_id,
      weight_tier: package_details?.weight_tier || 'light',
      pickup_location: confirmedPoint(pickup_address.location),
      dropoff_location: confirmedPoint(dropoff_address.location),
    }, stops);

    if (!quote.coverage) {
      await session.abortTransaction();
      return res.status(400).json({ success: false, message: quote.reason || 'No coverage for this route' });
    }

    if (cashOnDelivery) {
      const cod = codOffer(settings);
      if (!cod.enabled) {
        await session.abortTransaction();
        return res.status(400).json({ success: false, message: 'Cash on delivery is not available right now. Pay with Mobile Money.' });
      }
      if (cod.max_amount > 0 && quote.price > cod.max_amount) {
        await session.abortTransaction();
        return res.status(400).json({ success: false, message: `Cash on delivery is for deliveries up to ${cod.max_amount.toLocaleString('en-US')} XAF. Pay with Mobile Money.` });
      }
      const blocked = await codBlockReason(req.user, settings);
      if (blocked) {
        await session.abortTransaction();
        return res.status(400).json({ success: false, message: blocked });
      }
    }
    if (req.body.quoted_price != null && req.body.quoted_price !== quote.price) {
      await session.abortTransaction();
      return res.status(409).json({success:false,message:'The delivery price changed. Refresh the courier quotes before paying.'});
    }
    // Fetch provider doc for shipment reference
    const provider = await LogisticsCompany.findById(provider_id).lean();
    if (!provider) {
      await session.abortTransaction();
      return res.status(400).json({ success: false, message: 'Selected delivery provider not found' });
    }

    const trackingCode = await generateTrackingCode();
    console.log(`[P2P] Booking shipment ${trackingCode} → provider ${provider._id} (${provider.company_name})`);

    // Build shipment data
    const shipmentData = {
      extra_stops: stops,
      require_pickup_pin: req.body.require_pickup_pin === true,
      pickup_pin: req.body.require_pickup_pin === true ? crypto.randomInt(100000,1000000).toString() : undefined,
      booking_key: bookingKey,
      quoted_road_km: quote.road_km || undefined,
      type: 'p2p',
      direction,
      logistics_id: provider._id,
      tracking_code: trackingCode,
      // Mobile Money bookings reach the agency once paid; cash bookings are confirmed now.
      status: cashOnDelivery ? 'assigned' : 'pending',
      payment_status: cashOnDelivery ? 'unpaid' : 'pending',
      payment_method: cashOnDelivery ? 'cash_on_delivery' : 'mobile_money',
      cash_on_delivery: cashOnDelivery ? { amount: quote.price } : undefined,
      booked_by: req.user._id,
      paid_by: cashOnDelivery ? undefined : req.user._id,
      price: quote.price,
      base_price: quote.base_price || quote.price,
      platform_fee: quote.platform_fee || 0,
      pickup_address: {
        street: pickup_address.street,
        city: pickup_address.city,
        region: pickup_address.region,
        quartier: pickup_address.quartier,
        phone: pickup_address.phone,
        zone_id: pickup_address.zone_id || null,
        landmark: typeof pickup_address.landmark === 'string' ? pickup_address.landmark.slice(0, 200) : null,
        location: confirmedPoint(pickup_address.location) || undefined,
      },
      delivery_address: {
        street: dropoff_address.street,
        city: dropoff_address.city,
        region: dropoff_address.region,
        quartier: dropoff_address.quartier,
        phone: dropoff_address.phone,
        zone_id: dropoff_address.zone_id || null,
        landmark: typeof dropoff_address.landmark === 'string' ? dropoff_address.landmark.slice(0, 200) : null,
        location: confirmedPoint(dropoff_address.location) || undefined,
      },
      delivery_description: pickup_address.landmark_description || dropoff_address.landmark_description || null,
      package_details: {
        category: package_details.category,
        preferred_vehicle: package_details.preferred_vehicle || undefined,
        weight_tier: package_details.weight_tier || 'light',
        declared_value: declaredValue,
        description: package_details.description,
        prohibited_items_confirmed: true,
      },
      scheduled_pickup: scheduled_pickup || null,
      estimated_delivery: quote.estimated_delivery_minutes
        ? new Date((scheduled_pickup ? Date.parse(scheduled_pickup) : Date.now()) + quote.estimated_delivery_minutes * 60_000)
        : null,
      shipment_logs: [{
        status: cashOnDelivery ? 'assigned' : 'pending',
        updated_by: req.user._id,
        note: cashOnDelivery ? 'Booked with cash on delivery' : 'Waiting for Mobile Money confirmation',
      }],
    };

    // Set other party
    if (other_party) {
      shipmentData.other_party = {
        user_id: other_party.user_id || null,
        name: other_party.name,
        phone: other_party.phone,
        email: other_party.email,
        address: other_party.address || null,
      };
    }

    const gatewayPayment = {
      gateway: payment_method, phone: momoPhone.replace(/^00237/, '+237'),
      amount: quote.price, platformFee: quote.platform_fee || 0,
    };

    const [shipment] = await Shipment.create([shipmentData], { session });
    await session.commitTransaction();

    if (cashOnDelivery) {
      rememberLater(req.user._id, pickup_address, dropoff_address);
      require('../services/riderDispatch.service').dispatchAfterPayment({ _id: shipment._id }, { app: req.app });
      return res.status(201).json({
        success: true,
        message: 'Delivery booked — pay the rider in cash at drop-off',
        data: { shipment: {
          _id: shipment._id, tracking_code: shipment.tracking_code, status: shipment.status, price: shipment.price,
          payment_status: shipment.payment_status, payment_method: shipment.payment_method, direction: shipment.direction,
        } },
      });
    }

    console.log(`✅ [P2P] Shipment ${trackingCode} created successfully with status=${shipment.status}, logistics_id=${shipment.logistics_id}`);

    // Initiate gateway payment AFTER DB commit (external API calls must not be
    // inside the Mongo transaction — a rollback can't undo a PawaPay deposit).
    let paymentResult = null;
    try {
      // The customer chose "Mobile Money": start with the gateway picked for their
      // number and fall back (PawaPay → PayUnit → Eversend) only when one clearly
      // failed before charging. A gateway given up on has its pending record closed.
      const { amount: gwAmount, gateway: firstGateway } = gatewayPayment;
      paymentResult = await withMobileMoneyFallback(firstGateway, gwAmount, (gateway) => initiateP2PGatewayPayment({
        ...gatewayPayment,
        gateway,
        user: req.user,
        shipment,
        trackingCode,
        req,
      }), {
        onFallback: (gateway, err) => Transaction.updateMany(
          { 'metadata.shipment_id': shipment._id, gateway, status: 'pending' },
          { $set: { status: 'failed', 'metadata.failure_reason': `Not started (${String(err.message).slice(0, 120)}); tried the next Mobile Money route` } },
        ).catch(() => {}),
      });
      // Store payment reference on shipment
      await Shipment.findByIdAndUpdate(shipment._id, {
        $set: { payment_reference: paymentResult.reference },
      });
      console.log(`[P2P] Gateway payment initiated for ${trackingCode}: ${paymentResult.gateway} ref=${paymentResult.reference}`);
    } catch (paymentErr) {
      console.error(`[P2P] Gateway payment initiation failed for ${trackingCode}:`, paymentErr.message);
      // Shipment exists but payment failed — caller can retry payment
      return res.status(201).json({
        success: true,
        message: 'Shipment created but payment could not be initiated. Please try again.',
        data: {
          shipment: {
            _id: shipment._id,
            tracking_code: shipment.tracking_code,
            status: shipment.status,
            price: shipment.price,
            payment_status: shipment.payment_status,
            direction: shipment.direction,
          },
          payment_error: paymentErr.message,
        },
      });
    }

    const responseData = {
      shipment: {
        _id: shipment._id,
        tracking_code: shipment.tracking_code,
        status: shipment.status,
        price: shipment.price,
        payment_status: shipment.payment_status,
        direction: shipment.direction,
      },
    };
    if (paymentResult) {
      responseData.payment = paymentResult;
    }

    // Both places come back as saved addresses next time (up to 5 per account).
    rememberLater(req.user._id, pickup_address, dropoff_address);
    return res.status(201).json({
      success: true,
      message: paymentResult
        ? 'Delivery booked — approve the payment on your phone'
        : 'P2P shipment created',
      data: responseData,
    });
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    if (err.code === 11000 && err.keyPattern?.booking_key) {
      return res.status(409).json({ success:false, message:'This booking already exists. Check My deliveries for payment status.' });
    }
    console.error('[p2p] createP2PShipment error:', err.message);
    return res.status(500).json({ success: false, message: err.message || 'Failed to create shipment' });
  } finally {
    session.endSession();
  }
};

// ── MY DELIVERIES ──────────────────────────────────────────────────────

const getMyDeliveries = async (req, res) => {
  try {
    const userId = req.user._id;
    const { status, page = 1, limit = 20 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    const filter = {
      type: 'p2p',
      $or: [
        { booked_by: userId },
        { 'other_party.user_id': userId },
      ],
    };
    if (status) filter.status = status;

    const [shipments, total] = await Promise.all([
      Shipment.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .select('tracking_code status direction price payment_status pickup_address delivery_address package_details.category package_details.weight_tier booked_by other_party guest_booker estimated_delivery createdAt')
        .populate('booked_by', 'name phone')
        .lean(),
      Shipment.countDocuments(filter),
    ]);

    // Annotate with role (sent/received)
    const annotated = shipments.map(s => ({
      ...s,
      role: s.booked_by?.toString() === userId.toString() ? 'booker' : 'recipient',
    }));

    return res.json({
      success: true,
      data: { shipments: annotated },
      total,
      page: parseInt(page),
      pages: Math.ceil(total / parseInt(limit)),
    });
  } catch (err) {
    console.error('[p2p] getMyDeliveries error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch deliveries' });
  }
};

// ── GUEST DELIVERIES ───────────────────────────────────────────────────

const getGuestDeliveries = async (req, res) => {
  try {
    const { sessionId } = req.params;
    if (!sessionId) {
      return res.status(400).json({ success: false, message: 'Session ID required' });
    }

    const shipments = await Shipment.find({
      type: 'p2p',
      'guest_booker.guest_session_id': sessionId,
    })
      .sort({ createdAt: -1 })
      .select('tracking_code status direction price payment_status pickup_address.city delivery_address.city package_details.category createdAt')
      .lean();

    return res.json({ success: true, data: { shipments } });
  } catch (err) {
    console.error('[p2p] getGuestDeliveries error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch deliveries' });
  }
};

// ── TRACK SHIPMENT ─────────────────────────────────────────────────────

const trackP2PShipment = async (req, res) => {
  try {
    const { trackingCode } = req.params;
    const shipment = await Shipment.findOne({
      tracking_code: trackingCode.toUpperCase(),
      type: 'p2p',
    })
      .select('tracking_code type status direction price payment_status payment_method pickup_address delivery_address package_details shipment_logs proof_of_delivery estimated_delivery createdAt booked_by guest_booker other_party logistics_id scheduled_pickup rider_id extra_stops +pickup_pin')
      .populate('booked_by', 'name email phone')
      .populate('logistics_id', 'company_name avg_delivery_minutes user_id')
      .lean();

    if (!shipment) {
      return res.status(404).json({ success: false, message: 'Shipment not found' });
    }
    res.set('Cache-Control','private, no-store');
    // The booking-time promise, for existing shipments that lack it
    if (!shipment.estimated_delivery && shipment.logistics_id?.avg_delivery_minutes && shipment.createdAt) {
      shipment.estimated_delivery = new Date(
        new Date(shipment.scheduled_pickup || shipment.createdAt).getTime() + shipment.logistics_id.avg_delivery_minutes * 60_000
      );
    }
    // Up-to-date arrival (live GPS route, road time, or the promise): see services/arrival.service.js.
    shipment.arrival = await require('../services/arrival.service').arrivalForShipment(shipment);
    const booker = req.user && String(req.user._id) === String(shipment.booked_by?._id);
    if (!booker || shipment.status !== 'assigned' || (shipment.payment_status !== 'paid' && shipment.payment_method !== 'cash_on_delivery')) delete shipment.pickup_pin;
    if (!booker) delete shipment.extra_stops;
    shipment.has_rider = Boolean(shipment.rider_id);
    delete shipment.rider_id;

    // A tracking code alone only reveals progress; personal details need a party account.
    const visible = isShipmentParty(req.user, shipment) ? shipment : redactShipmentForPublic(shipment);
    if (visible.logistics_id) delete visible.logistics_id.user_id;
    // Not paid yet, so not with the courier: the page says so instead of promising a time.
    visible.awaiting_payment = shipment.type === 'p2p' && shipment.status === 'pending';
    // The booker can still pay an unpaid booking from here (new prompt, or cash on delivery).
    if (booker && shipment.status === 'pending' && ['pending', 'unpaid'].includes(shipment.payment_status)) {
      visible.can_pay = true;
      visible.cash_on_delivery_offer = codOffer(await PlatformSettings.getSettings());
    }

    return res.json({ success: true, data: { shipment: visible } });
  } catch (err) {
    console.error('[p2p] trackP2PShipment error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to track shipment' });
  }
};

// ── CANCEL P2P SHIPMENT ────────────────────────────────────────────────

const cancelP2PShipment = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const shipment = await Shipment.findOne({
      _id: req.params.id,
      type: 'p2p',
    }).session(session);

    if (!shipment) {
      await session.abortTransaction();
      return res.status(404).json({ success: false, message: 'Shipment not found' });
    }

    // Verify ownership
    const isOwner = req.user
      ? shipment.booked_by?.toString() === req.user._id.toString()
      : shipment.guest_booker?.guest_session_id === req.body.guest_session_id;

    if (!isOwner && req.user?.role !== 'admin') {
      await session.abortTransaction();
      return res.status(403).json({ success: false, message: 'Not authorized to cancel this shipment' });
    }

    if (['delivered', 'cancelled'].includes(shipment.status)) {
      await session.abortTransaction();
      return res.status(400).json({ success: false, message: `Cannot cancel a ${shipment.status} shipment` });
    }

    // Once the rider has the package it is on its way: the customer cannot cancel it
    // (as in other delivery apps); support or an admin can.
    if (['picked_up', 'in_transit', 'out_for_delivery'].includes(shipment.status) && req.user?.role !== 'admin') {
      await session.abortTransaction();
      return res.status(409).json({ success: false, message: 'The rider already has the package. Contact support to stop this delivery.' });
    }

    const settings = await PlatformSettings.getSettings(session);

    // Free while no rider is on the way; the fee once one is.
    let cancellationFee = 0;
    if (shipment.rider_id || ['picked_up', 'in_transit', 'out_for_delivery'].includes(shipment.status)) {
      cancellationFee = settings.p2p_cancellation_fee || 0;
    }
    // Cash bookings have no payment to keep the fee from: charged after the cancellation
    // is saved (wallet, else owed), so it never conflicts with other writes to the account.
    const chargeCashFee = cancellationFee > 0 && shipment.payment_method === 'cash_on_delivery' && shipment.booked_by;

    const refundAmount = shipment.payment_status === 'paid' && shipment.paid_by
      ? Math.max(0, shipment.price - cancellationFee) : 0;

    // Refund to booker if paid
    if (shipment.payment_status === 'paid' && refundAmount > 0 && shipment.paid_by) {
      await creditBalance(shipment.paid_by, refundAmount, session);
      await Transaction.create([{
        user_id: shipment.paid_by,
        type: 'refund',
        amount: refundAmount,
        reference: genRef('P2P-REFUND'),
        status: 'completed',
        description: `P2P delivery cancelled — ${shipment.tracking_code}${cancellationFee > 0 ? ` (fee: ${cancellationFee} XAF)` : ''}`,
        gateway: 'wallet',
        metadata: { tracking_code: shipment.tracking_code, cancellation_fee: cancellationFee },
      }], { session });
    }

    shipment.status = 'cancelled';
    shipment.payment_status = refundAmount > 0 ? 'refunded' : shipment.payment_status;
    shipment.cancellation_fee = cancellationFee;
    shipment.shipment_logs.push({
      status: 'cancelled',
      updated_by: req.user?._id || null,
      note: cancellationFee > 0 ? `Cancelled after dispatch (fee: ${cancellationFee} XAF)` : 'Cancelled before dispatch',
    });

    await shipment.save({ session });
    await session.commitTransaction();

    if (chargeCashFee) {
      try {
        const { debitBalance } = require('../services/wallet.service');
        if (await debitBalance(shipment.booked_by, cancellationFee)) {
          await Transaction.create({ user_id: shipment.booked_by, type: 'payment', amount: cancellationFee, reference: genRef('P2P-CANCEL'), status: 'completed',
            description: `Cancellation fee — ${shipment.tracking_code}`, gateway: 'wallet',
            metadata: { kind: 'cancellation_fee', tracking_code: shipment.tracking_code, shipment_id: shipment._id } });
        } else {
          await require('../models/User.model').updateOne({ _id: shipment.booked_by }, { $inc: { delivery_debt: cancellationFee } });
        }
      } catch (e) { console.error('[p2p] cancellation fee for', shipment.tracking_code, e.message); }
    }

    return res.json({
      success: true,
      message: 'Shipment cancelled',
      data: {
        refund_amount: refundAmount,
        cancellation_fee: cancellationFee,
      },
    });
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    console.error('[p2p] cancelP2PShipment error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to cancel shipment' });
  } finally {
    session.endSession();
  }
};

// ── POD OTP — SEND ─────────────────────────────────────────────────────

// ── PAY FOR AN EXISTING, UNPAID BOOKING ─────────────────────────────────
// The first Mobile Money prompt failed or was ignored: send a new prompt for the same
// booking, or switch it to cash on delivery. A late payment for an older prompt is
// caught at settlement (refund review), so it can never be taken twice unnoticed.
const payExistingP2PShipment = async (req, res) => {
  try {
    const shipment = await Shipment.findOne({ _id: req.params.id, type: 'p2p' });
    if (!shipment) return res.status(404).json({ success: false, message: 'Delivery not found.' });
    if (String(shipment.booked_by) !== String(req.user._id)) return res.status(403).json({ success: false, message: 'Only the person who booked can pay for this delivery.' });
    if (shipment.status !== 'pending' || !['pending', 'unpaid'].includes(shipment.payment_status)) {
      return res.status(409).json({ success: false, message: 'This delivery is not waiting for payment.' });
    }
    const settings = await PlatformSettings.getSettings();
    if (!settings.p2p_enabled) return res.status(400).json({ success: false, message: 'P2P delivery is not currently available' });

    if (req.body?.payment_method === 'cash_on_delivery') {
      const cod = codOffer(settings);
      if (!cod.enabled) return res.status(400).json({ success: false, message: 'Cash on delivery is not available right now. Pay with Mobile Money.' });
      if (cod.max_amount > 0 && shipment.price > cod.max_amount) {
        return res.status(400).json({ success: false, message: `Cash on delivery is for deliveries up to ${cod.max_amount.toLocaleString('en-US')} XAF. Pay with Mobile Money.` });
      }
      const blocked = await codBlockReason(req.user, settings);
      if (blocked) return res.status(400).json({ success: false, message: blocked });
      const switched = await Shipment.findOneAndUpdate(
        { _id: shipment._id, status: 'pending', payment_status: { $in: ['pending', 'unpaid'] } },
        { $set: { status: 'assigned', payment_status: 'unpaid', payment_method: 'cash_on_delivery', 'cash_on_delivery.amount': shipment.price },
          $unset: { paid_by: 1 },
          $push: { shipment_logs: { status: 'assigned', updated_by: req.user._id, timestamp: new Date(), note: 'Switched to cash on delivery' } } },
        { returnDocument: 'after' }
      );
      if (!switched) return res.status(409).json({ success: false, message: 'This delivery is not waiting for payment.' });
      require('../services/riderDispatch.service').dispatchAfterPayment({ _id: shipment._id }, { app: req.app });
      return res.json({ success: true, message: 'Switched to cash on delivery — pay the rider at drop-off', data: { shipment: {
        _id: switched._id, tracking_code: switched.tracking_code, status: switched.status, price: switched.price,
        payment_status: switched.payment_status, payment_method: switched.payment_method } } });
    }

    if (!['pawapay', 'payunit', 'eversend'].includes(req.body?.payment_method)) {
      return res.status(400).json({ success: false, message: 'Pay with Mobile Money or cash on delivery.' });
    }
    const momoPhone = String(req.body.momo_phone || req.user.phone || '').replace(/[()\s-]/g, '');
    if (!/^(?:(?:\+|00)?237)?6\d{8}$/.test(momoPhone)) return res.status(400).json({ success: false, message: 'Enter a valid Cameroon Mobile Money number.' });

    const gatewayPayment = { gateway: req.body.payment_method, phone: momoPhone.replace(/^00237/, '+237'), amount: shipment.price, platformFee: shipment.platform_fee || 0 };
    const payment = await withMobileMoneyFallback(gatewayPayment.gateway, gatewayPayment.amount, (gateway) => initiateP2PGatewayPayment({
      ...gatewayPayment, gateway, user: req.user, shipment, trackingCode: shipment.tracking_code, req,
    }), {
      onFallback: (gateway, err) => Transaction.updateMany(
        { 'metadata.shipment_id': shipment._id, gateway, status: 'pending' },
        { $set: { status: 'failed', 'metadata.failure_reason': `Not started (${String(err.message).slice(0, 120)}); tried the next Mobile Money route` } },
      ).catch(() => {}),
    });
    await Shipment.updateOne({ _id: shipment._id }, { $set: { payment_reference: payment.reference, payment_status: 'pending', payment_method: 'mobile_money', paid_by: req.user._id } });
    return res.json({ success: true, message: 'Approve the payment on your phone', data: { payment, shipment: { _id: shipment._id, tracking_code: shipment.tracking_code, price: shipment.price } } });
  } catch (err) {
    console.error('[p2p] payExistingP2PShipment error:', err.message);
    return res.status(502).json({ success: false, message: err.message || 'Could not start the payment. Try again.' });
  }
};

// Only the delivery's agency, the rider carrying it, or an admin handle the delivery code.
const handlesDelivery = async (user, shipment) => {
  if (!user || !shipment) return false;
  if (user.role === 'admin') return true;
  if (shipment.rider_id && String(shipment.rider_id) === String(user._id)) return true;
  const firm = await require('../models/LogisticsCompany.model').findOne({ user_id: user._id }).select('_id').lean();
  return Boolean(firm && String(firm._id) === String(shipment.logistics_id));
};

const sendPodOtp = async (req, res) => {
  try {
    const shipment = await Shipment.findOne({
      _id: req.params.id,
      type: 'p2p',
      status: 'out_for_delivery',
    });

    if (!shipment) {
      return res.status(404).json({ success: false, message: 'Shipment not found or not out for delivery' });
    }
    if (!(await handlesDelivery(req.user, shipment))) {
      return res.status(403).json({ success: false, message: 'Only the delivery’s agency or rider can do this.' });
    }

    // Generate 6-digit OTP
    const otp = crypto.randomInt(100000, 999999).toString();
    shipment.pod_otp_hash = hashOtp(otp);
    shipment.pod_otp_expires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
    shipment.pod_otp_attempts = 0;
    await shipment.save();

    // Send OTP via email to recipient
    const recipientEmail = shipment.other_party?.email || shipment.delivery_address?.phone;
    if (shipment.other_party?.email) {
      await sendEmail({
        to: shipment.other_party.email,
        subject: `Delivery OTP — ${shipment.tracking_code}`,
        html: `<p>Your delivery confirmation code is: <strong style="font-size:24px;letter-spacing:4px">${otp}</strong></p><p>Share this code with the rider to confirm delivery.</p><p>This code expires in 10 minutes.</p>`,
      });
    }

    // Notify recipient via app if they have an account
    if (shipment.other_party?.user_id) {
      await sendNotification(req.app, shipment.other_party.user_id, {
        title: 'Delivery Arriving — Confirm with OTP',
        message: `Your delivery ${shipment.tracking_code} is here. Check your email for the confirmation code.`,
        type: 'p2p_delivery',
        metadata: { target_id: shipment._id, tracking_code: shipment.tracking_code },
      });
    }

    return res.json({ success: true, message: 'Delivery OTP sent to recipient' });
  } catch (err) {
    console.error('[p2p] sendPodOtp error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to send OTP' });
  }
};

// ── POD OTP — VERIFY ───────────────────────────────────────────────────

const verifyPodOtp = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { otp, photo, receiver_name } = req.body;
    if (!otp || !/^\d{6}$/.test(otp)) {
      await session.abortTransaction();
      return res.status(400).json({ success: false, message: 'Valid 6-digit OTP required' });
    }

    const shipment = await Shipment.findOne({
      _id: req.params.id,
      type: 'p2p',
      status: 'out_for_delivery',
    }).session(session);

    if (!shipment) {
      await session.abortTransaction();
      return res.status(404).json({ success: false, message: 'Shipment not found or not out for delivery' });
    }

    if (!(await handlesDelivery(req.user, shipment))) {
      await session.abortTransaction();
      return res.status(403).json({ success: false, message: 'Only the delivery’s agency or rider can do this.' });
    }
    if (nextStop(shipment)) {
      await session.abortTransaction();
      return res.status(409).json({success:false,message:'Finish the intermediate deliveries first.'});
    }
    // Check attempts
    if (shipment.pod_otp_attempts >= 3) {
      await session.abortTransaction();
      return res.status(429).json({ success: false, message: 'Too many attempts. Request a new OTP.' });
    }

    // Check expiry
    if (!shipment.pod_otp_expires || shipment.pod_otp_expires < new Date()) {
      await session.abortTransaction();
      return res.status(400).json({ success: false, message: 'OTP expired. Request a new one.' });
    }

    // Verify OTP
    const inputHash = hashOtp(otp);
    const isValid = crypto.timingSafeEqual(
      Buffer.from(inputHash, 'hex'),
      Buffer.from(shipment.pod_otp_hash, 'hex')
    );

    if (!isValid) {
      shipment.pod_otp_attempts += 1;
      await shipment.save({ session });
      await session.commitTransaction();
      return res.status(400).json({ success: false, message: 'Invalid OTP', attempts_remaining: 3 - shipment.pod_otp_attempts });
    }

    // OTP valid — mark as delivered
    shipment.status = 'delivered';
    const podData = {
      note: 'Confirmed via OTP',
      receiver_name: receiver_name || shipment.other_party?.name || 'Recipient',
      timestamp: new Date(),
    };

    // Upload photo to S3 if provided
    if (photo && isS3Enabled()) {
      try {
        const photoBuffer = Buffer.from(photo.split(',')[1] || photo, 'base64');
        const fileName = `pod-${shipment._id}-${Date.now()}.jpg`;
        const s3Result = await uploadToS3(photoBuffer, fileName, 'proof-of-delivery', 'image/jpeg');
        podData.image_url = s3Result.url;
        console.log('[p2p] Photo uploaded to S3:', s3Result.url);
      } catch (photoErr) {
        console.warn('[p2p] Photo upload failed (non-blocking):', photoErr.message);
        // Non-critical — POD is valid without photo
      }
    }

    shipment.proof_of_delivery = podData;
    shipment.pod_otp_hash = undefined;
    shipment.pod_otp_expires = undefined;
    shipment.pod_otp_attempts = 0;
    shipment.shipment_logs.push({
      status: 'delivered',
      updated_by: req.user?._id || null,
      note: `Delivery confirmed via OTP${podData.image_url ? ' with photo' : ''}`,
    });

    // Same money rules as any other delivery confirmation (cash recorded, or the agency's share paid).
    const settlement = require('../services/p2pDeliverySettlement');
    settlement.recordCashAtDropoff(shipment, { actorId: req.user?._id || null });
    await shipment.save({ session });
    const firm = await require('../models/LogisticsCompany.model').findById(shipment.logistics_id).select('user_id').session(session).lean();
    await settlement.settleP2PDelivery(shipment, { firmUserId: firm?.user_id, actorId: req.user?._id || null, session });
    await session.commitTransaction();

    // Non-blocking notifications
    setImmediate(async () => {
      try {
        if (shipment.booked_by) {
          await sendNotification(req.app, shipment.booked_by, {
            title: 'Delivery Confirmed',
            message: `Your delivery ${shipment.tracking_code} has been successfully delivered.`,
            type: 'p2p_delivery',
            metadata: { target_id: shipment._id, tracking_code: shipment.tracking_code },
          });
        }
        if (shipment.other_party?.user_id) {
          await sendNotification(req.app, shipment.other_party.user_id, {
            title: 'Delivery Received',
            message: `Delivery ${shipment.tracking_code} confirmed. Thank you!`,
            type: 'p2p_delivery',
            metadata: { target_id: shipment._id, tracking_code: shipment.tracking_code },
          });
        }
      } catch (notifyErr) {
        console.error('[p2p] verifyPodOtp notification error:', notifyErr.message);
      }
    });

    return res.json({ success: true, message: 'Delivery confirmed' });
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    console.error('[p2p] verifyPodOtp error:', err.message);
    return res.status(500).json({ success: false, message: 'Failed to verify OTP' });
  } finally {
    session.endSession();
  }
};

// ── USER LOOKUP ────────────────────────────────────────────────────────

const lookupUser = async (req, res) => {
  try {
    const { q } = req.query;
    if (!q || q.length < 3) {
      return res.json({ success: true, data: { found: false } });
    }

    const query = q.trim().toLowerCase();
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // Search by username, phone, or email (case-insensitive) — return up to 10 matches
    const Vendor = require('../models/Vendor.model');
    const Store = require('../models/Store.model');

    const users = await User.find({
      is_active: true,
      $or: [
        { username: { $regex: `^${escaped}$`, $options: 'i' } },
        { phone: { $regex: `${escaped}$`, $options: 'i' } },
        { email: { $regex: `^${escaped}$`, $options: 'i' } },
      ],
    })
      .select('name username avatar branding phone email role onboarding_location addresses')
      .limit(10)
      .lean();

    if (!users.length) {
      return res.json({ success: true, data: { found: false } });
    }

    // Resolve each user's address and avatar
    const results = await Promise.all(users.map(async (user) => {
      const nameParts = user.name.split(' ');
      const displayName = nameParts.length > 1
        ? `${nameParts[0]} ${nameParts[1][0]}.`
        : nameParts[0];

      const defaultAddr = (user.addresses || []).find(a => a.isDefault) || (user.addresses || [])[0] || null;
      const loc = user.onboarding_location || {};

      const vendor = await Vendor.findOne({ user_id: user._id }).select('pickup_address').lean();
      const vendorAddr = vendor?.pickup_address || null;

      let resolvedAvatar = user.branding?.logo || user.avatar || null;
      if (!resolvedAvatar && vendor) {
        const store = await Store.findOne({ vendor_id: vendor._id }).select('logo').lean();
        if (store?.logo) resolvedAvatar = store.logo;
      }

      return {
        _id: user._id,
        name: displayName,
        username: user.username,
        role: user.role,
        avatar: resolvedAvatar,
        phone: user.phone || '',
        email: user.email || '',
        address: {
          street: defaultAddr?.street || vendorAddr?.address_description || vendorAddr?.street || loc.address_description || '',
          city: defaultAddr?.city || vendorAddr?.city || loc.city || '',
          district: defaultAddr?.region || vendorAddr?.district || loc.zone || '',
          quartier: defaultAddr?.quartier || vendorAddr?.quartier || loc.quartier || '',
          zone_id: defaultAddr?.zone_id || vendorAddr?.zone_id || '',
        },
      };
    }));

    // Backwards-compatible: single result → user field, multiple → users array
    return res.json({
      success: true,
      data: {
        found: true,
        user: results[0],
        users: results,
        multiple: results.length > 1,
      },
    });
  } catch (err) {
    console.error('[p2p] lookupUser error:', err.message);
    return res.status(500).json({ success: false, message: 'Lookup failed' });
  }
};

module.exports = {
  payExistingP2PShipment,
  initiateP2PGatewayPayment,
  getP2PQuote,
  createP2PShipment,
  getMyDeliveries,
  getGuestDeliveries,
  trackP2PShipment,
  cancelP2PShipment,
  sendPodOtp,
  verifyPodOtp,
  lookupUser,
};
