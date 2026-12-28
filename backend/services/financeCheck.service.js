/**
 * Daily balance check (docs/FINANCE_PLAN.md, step 3).
 *
 * Compares the real money held at the payment providers with what Auradime owes:
 *
 *   owed = user wallets + escrow held + withdrawals taken from wallets but not yet paid
 *   status
 *     ok          provider money ≥ owed
 *     shortfall   provider money < owed, and every provider balance was read
 *     incomplete  some provider balance could not be read (PayUnit has no balance API):
 *                 the shortfall shown is the most it could be
 *
 * A shortfall or an incomplete check notifies the finance approvers.
 * Read-only: it never changes a balance. Results are kept in FinanceCheck.
 */
const mongoose = require('mongoose');

const DAY_MS = 24 * 60 * 60 * 1000;
let timer = null;

const FinanceCheckSchema = new mongoose.Schema({
  ran_at: { type: Date, default: Date.now, index: true },
  trigger: { type: String, enum: ['daily', 'manual'], default: 'daily' },
  providers: [{ name: String, balance: Number, read: Boolean, note: String }],
  provider_total: Number,
  owed: { wallets: Number, escrow: Number, withdrawals: Number, total: Number },
  // Money credited by hand (admin adjustments) that no customer paid in: credits − debits, all time.
  manual_net: Number,
  difference: Number,
  status: { type: String, enum: ['ok', 'shortfall', 'incomplete'] },
}, { timestamps: false });
const FinanceCheck = mongoose.models.FinanceCheck || mongoose.model('FinanceCheck', FinanceCheckSchema);

const sumField = async (Model, match, field) => {
  const [row] = await Model.aggregate([{ $match: match }, { $group: { _id: null, total: { $sum: `$${field}` } } }]);
  return Math.round(row?.total || 0);
};

/** What Auradime owes right now. */
const computeOwed = async () => {
  const User = require('../models/User.model');
  const Escrow = require('../models/Escrow.model');
  const WithdrawalRequest = require('../models/WithdrawalRequest.model');
  const [wallets, escrow, withdrawals] = await Promise.all([
    sumField(User, { wallet_balance: { $gt: 0 } }, 'wallet_balance'),
    sumField(Escrow, { status: { $in: ['held', 'pending_release', 'disputed'] } }, 'amount'),
    // Taken from the wallet already, still sitting at the provider until paid out.
    sumField(WithdrawalRequest, { status: { $in: ['pending', 'approved', 'processing_error'] }, balance_deducted: true }, 'amount'),
  ]);
  return { wallets, escrow, withdrawals, total: wallets + escrow + withdrawals };
};

/** PawaPay XAF balance for Cameroon. */
const readPawaPay = async () => {
  if (!process.env.PAWAPAY_API_TOKEN) return { name: 'PawaPay', balance: 0, read: false, note: 'Not configured' };
  try {
    const list = await require('./payment/gateways/pawapay.gateway').getWalletBalances('CMR');
    const xaf = list.filter((b) => String(b.currency).toUpperCase() === 'XAF');
    if (!xaf.length) return { name: 'PawaPay', balance: 0, read: false, note: 'No XAF wallet returned' };
    return { name: 'PawaPay', balance: Math.round(xaf.reduce((sum, b) => sum + Number(b.balance || 0), 0)), read: true };
  } catch {
    return { name: 'PawaPay', balance: 0, read: false, note: 'Balance API did not answer' };
  }
};

/** Eversend XAF wallet. */
const readEversend = async () => {
  try {
    const wallets = await require('./eversend.service').getWallets();
    const list = wallets?.data || wallets || [];
    const xaf = (Array.isArray(list) ? list : []).filter((w) => String(w.currency).toUpperCase() === 'XAF');
    return { name: 'Eversend', balance: Math.round(xaf.reduce((s, w) => s + Number(w.balance ?? w.amount ?? 0), 0)), read: true };
  } catch {
    return { name: 'Eversend', balance: 0, read: false, note: 'Balance API did not answer' };
  }
};

/** PayUnit publishes no balance API: always counted as unread. */
const readPayUnit = async () => ({ name: 'PayUnit', balance: 0, read: false, note: 'No balance API: check the PayUnit dashboard' });

const classify = (providerTotal, owed, allRead) => {
  const difference = providerTotal - owed;
  if (difference >= 0) return { difference, status: 'ok' };
  return { difference, status: allRead ? 'shortfall' : 'incomplete' };
};

const fmt = (n) => `${Math.round(n).toLocaleString('en-US')} XAF`;

const notifyApprovers = async (app, check) => {
  const PlatformSettings = require('../models/PlatformSettings.model');
  const { sendNotification, notifyAdmins } = require('../utils/notifier');
  const settings = await PlatformSettings.getSettings();
  const ids = (settings.finance_approvers || []).map(String);
  const data = {
    title: check.status === 'shortfall' ? 'Finance: money short at the providers' : 'Finance: balance check incomplete',
    message: check.status === 'shortfall'
      ? `Providers hold ${fmt(check.provider_total)} but Auradime owes ${fmt(check.owed.total)}: short by ${fmt(-check.difference)}.`
      : `Providers read: ${fmt(check.provider_total)}; owed ${fmt(check.owed.total)}. Some balances could not be read (${check.providers.filter((p) => !p.read).map((p) => p.name).join(', ')}): check them by hand.`,
    type: 'system_alert',
    sendEmail: check.status === 'shortfall',
    metadata: { link: '/admin/settings#finance' },
  };
  if (ids.length) await Promise.allSettled(ids.map((id) => sendNotification(app, id, data)));
  else await notifyAdmins(app, data).catch(() => {});
};

/** Run one check, store it, alert when needed. */
const runFinanceCheck = async (app, { trigger = 'daily' } = {}) => {
  const [owed, manualNet, ...providers] = await Promise.all([computeOwed(), computeManualNet().catch(() => 0), readPawaPay(), readEversend(), readPayUnit()]);
  const providerTotal = providers.reduce((s, p) => s + (p.read ? p.balance : 0), 0);
  const { difference, status } = classify(providerTotal, owed.total, providers.every((p) => p.read));
  const check = await FinanceCheck.create({ trigger, providers, provider_total: providerTotal, owed, manual_net: manualNet, difference, status });
  if (status !== 'ok' && app) await notifyApprovers(app, check).catch((e) => console.error('[financeCheck] notify failed:', e.message));
  return check.toObject();
};

/** Net of admin balance adjustments (credits − debits): money the platform itself funded. */
const computeManualNet = async () => {
  const Transaction = require('../models/Transaction.model');
  const [row] = await Transaction.aggregate([
    { $match: { 'metadata.admin_balance_adjustment': true, status: 'completed' } },
    { $group: { _id: null, net: { $sum: { $cond: [{ $eq: ['$metadata.operation', 'debit'] }, { $multiply: ['$amount', -1] }, '$amount'] } } } },
  ]);
  return Math.round(row?.net || 0);
};

const latestFinanceCheck = () => FinanceCheck.findOne().sort({ ran_at: -1 }).lean();

const startFinanceCheck = (app) => {
  if (timer || process.env.NODE_ENV === 'test') return;
  const { withLock } = require('../utils/locks');
  const tick = () => withLock('worker:finance-check', 600, () => runFinanceCheck(app)).catch((e) => console.error('[financeCheck]', e.message));
  setTimeout(tick, 10 * 60 * 1000).unref?.(); // first run 10 min after boot
  timer = setInterval(tick, DAY_MS);
  timer.unref?.();
};

module.exports = { runFinanceCheck, latestFinanceCheck, startFinanceCheck, computeOwed, classify };
