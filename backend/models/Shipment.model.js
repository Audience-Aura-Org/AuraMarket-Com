/**
 * models/Shipment.model.js
 * Auradime — Shipment Tracking Schema
 *
 * Bridges a Vendor's `Order` with a `LogisticsCompany` (marketplace shipments),
 * or represents a standalone P2P pickup & delivery booking.
 */

const mongoose = require('mongoose');

const ShipmentSchema = new mongoose.Schema(
  {
    // ── Shipment type ──────────────────────────────────────────────────
    type: {
      type: String,
      enum: ['marketplace', 'p2p', 'agency'], // agency = registered by the agency itself
      default: 'marketplace',
    },

    // ── Marketplace fields (optional for P2P) ──────────────────────────
    order_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      default: null,
    },
    vendor_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vendor',
      default: null,
    },

    logistics_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LogisticsCompany',
      required: true,
    },
    status: {
      type: String,
      enum: [
        'pending',           // Initial state
        'assigned',          // Assigned to carrier
        'picked_up',         // Logistics has the goods
        'in_transit',        // Moving to hub/destination
        'out_for_delivery',  // Final mile
        'delivered',         // Success
        'failed',            // Issue reported
        'cancelled',         // Aborted by vendor/admin/booker
      ],
      default: 'pending',
    },
    extra_stops: [{zone_id:mongoose.Schema.Types.ObjectId, contact:String, phone:String, quartier:String,
      city:String, landmark:String, place_name:String, location:{lat:Number,lng:Number}, completed_at:Date}],
    require_pickup_pin: Boolean,
    pickup_pin: {type:String, select:false},
    pickup_attempts: {type:Number,default:0},
    pickup_last_attempt: Date,
    quoted_road_km: {type:Number, min:0},
    booking_key: { type: String, select: false },
    tracking_code: {
      type: String,
      unique: true,
      required: true, // Format: AURA-xxxxxx
    },
    pickup_address: {
      street: String,
      city: String,
      region: String,
      quartier: String,
      phone: String,
      zone_id: { type: mongoose.Schema.Types.ObjectId, ref: 'LogisticZone', default: null },
      landmark: { type: String, default: null },
      // The place chosen in the search ("Tradex Simbock") and the written description
      // of the spot (gate, floor, shop next door), shown to agencies and riders.
      place_name: { type: String, default: null },
      description: { type: String, default: null },
      // Exact spot confirmed by the customer on the map; pricing still uses zone_id.
      location: {
        lat: Number,
        lng: Number,
        source: { type: String, enum: ['search', 'pin', 'gps', 'saved'] },
        confirmed_at: Date,
      },
    },
    delivery_address: {
      street: String,
      city: String,
      region: String,
      quartier: String,
      phone: String,
      zone_id: { type: mongoose.Schema.Types.ObjectId, ref: 'LogisticZone', default: null },
      landmark: { type: String, default: null },
      // The place chosen in the search ("Tradex Simbock") and the written description
      // of the spot (gate, floor, shop next door), shown to agencies and riders.
      place_name: { type: String, default: null },
      description: { type: String, default: null },
      // Exact spot confirmed by the customer on the map; pricing still uses zone_id.
      location: {
        lat: Number,
        lng: Number,
        source: { type: String, enum: ['search', 'pin', 'gps', 'saved'] },
        confirmed_at: Date,
      },
    },
    delivery_description: {
      type: String,
    },
    price: {
      type: Number,
      required: true,
    },
    base_price: {
      type: Number,
      default: 0,
    },
    platform_fee: {
      type: Number,
      default: 0,
    },
    proof_of_delivery: {
      image_url: String,
      note: String,
      receiver_name: String,
      timestamp: Date,
    },
    failure_reason: {
      type: String,
      enum: ['unreachable', 'wrong address', 'other', null],
      default: null,
    },
    shipment_logs: [
      {
        status: String,
        updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        timestamp: { type: Date, default: Date.now },
        note: String,
      },
    ],
    estimated_delivery: {
      type: Date,
      default: null,
    },

    // ── P2P-specific fields ────────────────────────────────────────────
    direction: {
      type: String,
      enum: ['send', 'request_pickup'],
      default: null, // null for marketplace shipments
    },
    booked_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    guest_booker: {
      name: String,
      phone: String,
      email: String,
      guest_session_id: String,
    },
    other_party: {
      user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      name: String,
      phone: String,
      email: String,
      address: {
        street: String,
        city: String,
        region: String,
        quartier: String,
        zone_id: { type: mongoose.Schema.Types.ObjectId, ref: 'LogisticZone', default: null },
        landmark_description: String,
      },
    },
    package_details: {
      preferred_vehicle: {type:String, enum:['motorcycle','car','van','truck']},
      category: {
        type: String,
        enum: ['document', 'fragile', 'food', 'electronics', 'clothing', 'household', 'other'],
      },
      weight_tier: {
        type: String,
        enum: ['light', 'medium', 'heavy', 'extra_heavy'],
      },
      declared_value: { type: Number, default: 0 },
      description: String,
      prohibited_items_confirmed: { type: Boolean, default: false },
    },
    scheduled_pickup: { type: Date, default: null },
    paid_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    payment_status: {
      type: String,
      enum: ['unpaid', 'pending', 'paid', 'refunded'],
      default: 'unpaid',
    },
    payment_reference: String,
    // P2P bookings: Mobile Money up front, or cash handed to the rider at drop-off.
    payment_method: { type: String, enum: ['mobile_money', 'cash_on_delivery'], default: undefined },
    cash_on_delivery: {
      amount: { type: Number, default: undefined },
      collected_amount: { type: Number, default: undefined },
      collected_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: undefined },
      collected_at: { type: Date, default: undefined },
      shortfall: { type: Number, default: undefined },
      note: { type: String, default: undefined },
    },
    // Rider currently carrying the delivery (set when a rider accepts an offer).
    rider_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rider_assigned_at: { type: Date, default: null },
    // Dispatch engine record: in "shadow" mode it only suggests, humans still assign.
    dispatch: {
      mode: { type: String, enum: ['manual', 'auto', 'shadow'], default: undefined },
      suggested_rider_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: undefined },
      suggested_at: { type: Date, default: undefined },
      reason: { type: String, default: undefined },
      attempts: { type: Number, default: 0 },
      last_checked_at: Date,
      unassigned_alerted_at: { type: Date, default: undefined },
      // When the rider search started (once ready for a rider); drives the widening rings.
      search_started_at: { type: Date, default: undefined },
    },
    // Secure share link (/delivery/track?t=): only the SHA-256 of the token is stored.
    tracking_token_hash: { type: String, default: undefined, select: false },
    tracking_token_issued_at: { type: Date, default: null },
    // Packages an agency registers itself (type: 'agency').
    agency_package: {
      reference: { type: String, default: null },
      payer: { type: String, enum: ['sender', 'recipient'] },
      payment_arrangement: { type: String, enum: ['paid_to_agency', 'pay_on_delivery', 'agency_account'] },
      amount_due_on_delivery: { type: Number, default: 0 },
      collected_amount: { type: Number, default: null },
      collected_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      collected_at: { type: Date, default: null },
      fee_source: { type: String, enum: ['district', 'distance', 'manual'] },
      photo_url: { type: String, default: null },
      created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    },
    cancellation_fee: { type: Number, default: 0 },
    pod_otp_hash: String,
    pod_otp_expires: Date,
    pod_otp_attempts: { type: Number, default: 0 },
  },
  {
    timestamps: true,
  }
);

// ── Indexes ──────────────────────────────────────────────────────────
ShipmentSchema.index({ booked_by: 1, booking_key: 1 }, { unique: true, partialFilterExpression: { booking_key: { $type: 'string' } } });
ShipmentSchema.index({ vendor_id: 1, status: 1, createdAt: -1 });
ShipmentSchema.index({ logistics_id: 1, status: 1, createdAt: -1 });
ShipmentSchema.index({ tracking_token_hash: 1 }, { unique: true, sparse: true });
ShipmentSchema.index({ order_id: 1, status: 1 }, { sparse: true });
// P2P indexes
ShipmentSchema.index({ type: 1, booked_by: 1, createdAt: -1 });
ShipmentSchema.index({ type: 1, 'other_party.user_id': 1, createdAt: -1 });
ShipmentSchema.index({ type: 1, 'guest_booker.guest_session_id': 1 }, { sparse: true });

module.exports = mongoose.model('Shipment', ShipmentSchema);
