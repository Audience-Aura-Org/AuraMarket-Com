const mongoose = require('mongoose');

/**
 * models/PlatformSettings.model.js
 * Auradime — Global Platform Configurations
 */
const PlatformSettingsSchema = new mongoose.Schema(
  {
    commission_rate: {
      type: Number,
      default: 5,
      min: 0,
      max: 100
    },
    commission_type: {
      type: String,
      enum: ['percentage', 'amount'],
      default: 'percentage'
    },
    commission_value: {
      type: Number,
      default: 5,
      min: 0
    },
    escrow_fee_type: {
      type: String,
      enum: ['percentage', 'amount'],
      default: 'percentage'
    },
    escrow_fee_value: {
      type: Number,
      default: 0,
      min: 0
    },
    // Admin overrides for env defaults (null = use env). Read through utils/runtimeSettings.
    // Fixed XAF added to every mobile money payment on top of the gateway percentages.
    momo_fixed_fee_xaf: { type: Number, default: null, min: 0, max: 5000 },
    // Android app: newest version on the download page / oldest allowed to run.
    app_latest_version: { type: String, default: null, match: /^\d+\.\d+(\.\d+)?$/ },
    app_min_version: { type: String, default: null, match: /^\d+\.\d+(\.\d+)?$/ },
    // Not charged anywhere: withdrawals are covered by the mobile money payout reserve.
    // Not used: withdrawal costs are collected at deposit (utils/mobileMoneyFees). Kept for old documents.
    withdrawal_fee: {
      type: Number,
      default: 500,
      min: 0
    },
    min_withdrawal_amount: {
      type: Number,
      default: 10,
      min: 0
    },
    platform_wallet_balance: {
      type: Number,
      default: 0
    },
    // Finance settings: only these accounts can withdraw platform money to Mobile Money.
    // Set in Admin → Settings → Finance (controllers/finance.controller.js).
    finance_approvers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    subscription_required_roles: {
      customer: { type: Boolean, default: false },
      vendor: { type: Boolean, default: true },
      logistics: { type: Boolean, default: true },
      admin: { type: Boolean, default: false }
    },
    subscription_grace_days: {
      customer: { type: Number, default: 0, min: 0, max: 365 },
      vendor: { type: Number, default: 7, min: 0, max: 365 },
      logistics: { type: Number, default: 3, min: 0, max: 365 },
      admin: { type: Number, default: 0, min: 0, max: 365 }
    },

    // ── Withdrawal maintenance mode ─────────────────────────────────────────
    withdrawals_maintenance_mode: { type: Boolean, default: false },
    withdrawal_automation: {
      enabled: { type: Boolean, default: false },
      activated_at: { type: Date, default: null },
      activated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      epoch: { type: String, default: null },
    },

    // ── Phase 3 — Restaurant-specific settings ──────────────────────────────

    // Kitchen acceptance window: minutes the restaurant has to accept before auto-cancel.
    food_acceptance_timeout_minutes: {
      type: Number,
      default: 10,
      min: 1,
      max: 60,
    },

    // New-restaurant hold: number of successfully delivered food orders before
    // a restaurant graduates to instant settlement.
    new_restaurant_hold_order_count: {
      type: Number,
      default: 5,
      min: 0,
    },

    // Restaurant withdrawal gate
    restaurant_min_withdrawal_orders: {
      type: Number,
      default: 5,
      min: 0,
    },
    restaurant_min_withdrawal_age_days: {
      type: Number,
      default: 7,
      min: 0,
    },

    // Cancellation-rate monitor
    // Float 0–1 representing the max acceptable cancel+refund rate.
    // Vendors above this threshold are automatically flipped to held settlement.
    restaurant_cancel_rate_threshold: {
      type: Number,
      default: 0.25,
      min: 0,
      max: 1,
    },
    // Rolling window in days for the cancel-rate computation.
    restaurant_cancel_rate_window_days: {
      type: Number,
      default: 30,
      min: 1,
    },

    // ── Logistics / maps rollout flags (see utils/featureFlags.js) ─────
    // Mixed: booleans plus off|shadow|on modes for dispatch. Validated on write.
    features: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },

    // ── P2P Pickup & Delivery config ───────────────────────
    p2p_enabled: { type: Boolean, default: false },
    p2p_logistics_provider_ids: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LogisticsCompany',
    }],
    p2p_commission_percent: { type: Number, default: 0, min: 0, max: 100 },
    p2p_cancellation_fee: { type: Number, default: 500 },       // XAF, charged after rider dispatch
    p2p_kyc_threshold: { type: Number, default: 50000 },        // Declared value above this requires KYC
    // Cash on delivery for P2P bookings: on/off, and the most a booking may cost (0 = no limit).
    p2p_cod_enabled: { type: Boolean, default: true },
    p2p_cod_max_amount: { type: Number, default: 0, min: 0 },
    p2p_cod_max_open: { type: Number, default: 2, min: 0 },      // open cash bookings per account (0 = no limit)
    p2p_weight_multipliers: {
      light:       { type: Number, default: 1 },
      medium:      { type: Number, default: 1.3 },
      heavy:       { type: Number, default: 1.8 },
      extra_heavy: { type: Number, default: 2.5 },
    },
  },
  {
    timestamps: true
  }
);

// We only ever want one document in this collection
PlatformSettingsSchema.statics.getSettings = async function (session = null) {
  let query = this.findOne();
  if (session) query = query.session(session);

  let settings = await query;
  if (!settings) {
    const created = session ? await this.create([{}], { session }) : await this.create([{}]);
    settings = Array.isArray(created) ? created[0] : created;
  }
  return settings;
};

module.exports = mongoose.model('PlatformSettings', PlatformSettingsSchema);
