/**
 * models/User.model.js
 * Auradime — User Schema
 *
 * Supports all platform roles:
 *   - customer    → buys products
 *   - vendor      → sells products
 *   - logistics   → handles shipments
 *   - admin       → manages the platform
 */

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const UserSchema = new mongoose.Schema(
  {
    // ── Basic Info ──────────────────────────────
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      maxlength: [80, 'Name cannot exceed 80 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please enter a valid email address'],
    },
    password: {
      type: String,
      minlength: [6, 'Password must be at least 6 characters'],
      select: false, // Never return password in queries by default
    },
    phone: {
      type: String,
      trim: true,
      match: [/^\+?[0-9]{7,15}$/, 'Please enter a valid phone number'],
    },
    username: {
      type: String,
      unique: true,
      sparse: true,
      lowercase: true,
      trim: true,
      match: [/^[a-z0-9._]{3,20}$/, 'Username: 3–20 chars, lowercase letters/numbers/./_ only'],
      validate: {
        validator(v) {
          if (!v) return true;
          return !/^[._]|[._]$|[._]{2}/.test(v);
        },
        message: 'Username cannot start/end with or have consecutive . or _',
      },
    },
    username_changed_at: {
      type: Date,
      default: null,
    },

    // ── Platform Role ────────────────────────────
    role: {
      type: String,
      enum: {
        values: ['customer', 'vendor', 'logistics', 'manager', 'admin'],
        message: 'Role must be: customer, vendor, logistics, manager, or admin',
      },
      default: 'customer',
    },
    // Stored when promoting to manager so demotion restores the original role
    subscription_revision: { type: Number, default: 0, select: false },
    previous_role: {
      type: String,
      enum: ['customer', 'vendor', 'logistics'],
      default: null,
    },
    // Manager workspace notification preferences (only used when role = manager)
    notification_preferences: {
      push_orders: { type: Boolean, default: true }, push_messages: { type: Boolean, default: true },
      push_payments: { type: Boolean, default: true }, push_promos: { type: Boolean, default: false },
      email_orders: { type: Boolean, default: true }, email_messages: { type: Boolean, default: false },
      email_payments: { type: Boolean, default: true }, email_promos: { type: Boolean, default: false },
    },
    // WhatsApp updates are opt-in only (Meta policy). Replying STOP sets opted_in false.
    whatsapp: {
      opted_in: { type: Boolean, default: false },
      number: { type: String, default: null }, // E.164 without "+", e.g. 237677123456
      opted_in_at: { type: Date, default: null },
      opted_out_at: { type: Date, default: null },
    },
    manager_settings: {
      notify_email: { type: Boolean, default: true },
      notify_push:  { type: Boolean, default: true },
      daily_digest: { type: Boolean, default: false },
    },

    // ── Wallet ───────────────────────────────────
    // Cancellation fees owed from cash-on-delivery bookings cancelled after a rider set off.
    delivery_debt: { type: Number, default: 0, min: 0 },
    wallet_balance: {
      type: Number,
      default: 0,
      // No min constraint — Phase 3 Step 5: restaurant refund clawbacks can drive
      // balance negative. Withdrawals are blocked when balance < 0 (withdrawal.controller.js).
    },

    // ── Verification ─────────────────────────────
    verification_status: {
      type: String,
      enum: ['unverified', 'pending', 'verified', 'rejected', 'held'],
      default: 'unverified',
    },
    is_active: {
      type: Boolean,
      default: true,
    },
    // Hidden customer created by instant Buy Now for a visitor with no account.
    is_guest: { type: Boolean, default: false, index: true },
    // Set when a real account took over this guest's orders (guest is then inactive).
    guest_claimed_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    auth_provider: {
      type: String,
      enum: ['email_otp', 'password'],
      default: 'email_otp',
    },
    token_version: {
      type: Number,
      default: 0,
      min: 0,
      select: false,
    },

    // ── Profile ──────────────────────────────────
    avatar: {
      type: String,
      default: null,
    },
    branding: {
      logo: { type: String, default: null },
      banner: { type: String, default: null },
    },
    addresses: [
      {
        label: String,           // 'Home', 'Office', etc.
        street: String,
        city: String,
        region: String,
        quartier: String,        // Neighbourhood / zone name
        isDefault: { type: Boolean, default: false },
        // Phase 3 Step 3 additions
        zone_id: {               // District-level LogisticZone — set at first checkout
          type: mongoose.Schema.Types.ObjectId,
          ref: 'LogisticZone',
          default: null,
        },
        landmark_description: String, // Required at first checkout, not at signup
        contact_phone: String,        // Delivery contact (may differ from account phone)
        recipient_name: String,       // Name of person receiving the order
        // Exact spot from the place search / map pin. Addresses saved before this
        // have none; checkout asks once and saves it here.
        place_name: String,
        location: {
        lat: Number,
        lng: Number,
        source: { type: String, enum: ['search', 'pin', 'gps', 'saved'] },
        confirmed_at: Date,
      },
        // Last time this address was used (checkout, packages). Addresses are saved
        // automatically when used; at the limit the least recently used one makes room.
        last_used_at: Date,
      }
    ],
    // User's home district — set during signup zone grid (skippable).
    // Used to personalise the discovery feed without asking for GPS.
    default_zone_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LogisticZone',
      default: null,
    },
    preferred_currency: {
      type: String,
      default: 'XAF',
      enum: ['XAF', 'USD', 'EUR', 'NGN', 'GHS']
    },
    preferred_language: {
      type: String,
      default: 'en',
      enum: ['en', 'fr', 'sw', 'ha']
    },

    // ── Security (2FA) ───────────────────────────
    two_factor_enabled: {
      type: Boolean,
      default: false
    },
    two_factor_secret: {
      type: String,
      select: false // Hide by default
    },

    // ── Onboarding & Personalization ──────────────
    onboarded: {
      type: Boolean,
      default: false,
    },
    liked_categories: [{
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Category',
    }],
    onboarding_location: {
      city: String,
      zone: String,            // District / Zone level (e.g. "Bastos")
      quartier: String,        // Sub-quartier under the zone
      address_description: String,
      // Exact spot from the place search (Profile → home / base location).
      zone_id: { type: mongoose.Schema.Types.ObjectId, ref: 'LogisticZone', default: null },
      place_name: String,
      location: { lat: Number, lng: Number, source: { type: String, enum: ['search', 'pin', 'gps', 'saved'] }, confirmed_at: Date },
    },

    // ── Referral System ──────────────────────────
    referral_code: {
      type: String,
      unique: true,
      sparse: true, // allows multiple nulls
    },
    referred_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },

    // ── Loyalty Points ───────────────────────────
    loyalty_points: {
      type: Number,
      default: 0,
    },

    // ── Presence Tracking ────────────────────────
    is_online: {
      type: Boolean,
      default: false,
    },
    last_seen: {
      type: Date,
      default: Date.now,
    },

    // ── Password Reset ───────────────────────────
    reset_password_token: String,
    reset_password_expires: Date,
  },
  {
    timestamps: true, // adds createdAt and updatedAt automatically
  }
);

// ─────────────────────────────────────────────
// Pre-save Hook: Hash password before saving
// (Mongoose 8+ / bcryptjs 3 compatible — promise-based, no next())
// ─────────────────────────────────────────────
UserSchema.pre('save', async function () {
  // Only hash if password field was modified
  if (!this.isModified('password') || !this.password) return;

  const salt = await bcrypt.genSalt(12);
  this.password = await bcrypt.hash(this.password, salt);
});

// ─────────────────────────────────────────────
// Pre-save Hook: every real (non-guest) account has a username.
// Covers every way an account is created or a guest becomes a real account,
// so no sign-up path can forget it. Existing accounts: migrations/17.
// ─────────────────────────────────────────────
UserSchema.pre('save', async function () {
  if (this.username || this.is_guest) return;
  const { generateUsername } = require('../utils/username');
  const Model = this.constructor;
  this.username = await generateUsername(
    this.name,
    (candidate) => Model.exists({ username: candidate, _id: { $ne: this._id } }).then(Boolean),
    String(this.email || '').split('@')[0],
  );
});

// ─────────────────────────────────────────────
// Instance Method: Compare entered password with hashed
// ─────────────────────────────────────────────
UserSchema.methods.comparePassword = async function (enteredPassword) {
  if (!this.password) return false;
  return await bcrypt.compare(enteredPassword, this.password);
};

// ─────────────────────────────────────────────
// Instance Method: Generate a unique referral code
// ─────────────────────────────────────────────
UserSchema.methods.generateReferralCode = function () {
  return `AURA-${this._id.toString().slice(-6).toUpperCase()}`;
};

module.exports = mongoose.model('User', UserSchema);
