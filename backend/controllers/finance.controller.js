/**
 * Finance settings.
 *
 * Admins can do everything with money except withdraw platform funds to
 * Mobile Money (treasury payouts). Only the finance approvers named here can.
 *
 * Who can change the approver list: while it is empty, any admin (first setup);
 * once set, only an approver. Every change is written to the audit log.
 * See docs/FINANCE_PLAN.md.
 */
const mongoose = require('mongoose');
const User = require('../models/User.model');
const AuditLog = require('../models/AuditLog.model');
const PlatformSettings = require('../models/PlatformSettings.model');

const idsOf = (list = []) => list.map((v) => String(v?._id || v));
const isApprover = (settings, userId) => idsOf(settings?.finance_approvers).includes(String(userId));
const canEditApprovers = (settings, userId) => !(settings?.finance_approvers || []).length || isApprover(settings, userId);

/** Route guard: only finance approvers may withdraw platform money. */
const requireFinanceApprover = async (req, res, next) => {
  try {
    const settings = await PlatformSettings.getSettings();
    if (isApprover(settings, req.user?._id)) return next();
    return res.status(403).json({
      success: false,
      code: 'FINANCE_APPROVER_ONLY',
      message: 'Only finance approvers can withdraw to Mobile Money. Set them in Settings → Finance.',
    });
  } catch (err) {
    return next(err);
  }
};

/** GET /admin/finance/settings */
const getFinanceSettings = async (req, res, next) => {
  try {
    const settings = await PlatformSettings.getSettings();
    const approverIds = idsOf(settings.finance_approvers);
    const [approvers, admins] = await Promise.all([
      User.find({ _id: { $in: approverIds } }).select('name email username role').lean(),
      User.find({ role: 'admin', is_guest: { $ne: true } }).select('name email username').sort({ name: 1 }).limit(200).lean(),
    ]);
    return res.json({
      success: true,
      data: {
        approvers,
        admins,
        can_withdraw: isApprover(settings, req.user._id),
        can_edit_approvers: canEditApprovers(settings, req.user._id),
      },
    });
  } catch (err) {
    return next(err);
  }
};

/** PUT /admin/finance/approvers  { user_ids: [...] } */
const updateFinanceApprovers = async (req, res, next) => {
  try {
    const settings = await PlatformSettings.getSettings();
    if (!canEditApprovers(settings, req.user._id)) {
      return res.status(403).json({ success: false, code: 'FINANCE_APPROVER_ONLY', message: 'Only a finance approver can change the approvers.' });
    }
    const requested = [...new Set((Array.isArray(req.body?.user_ids) ? req.body.user_ids : []).map(String))];
    if (requested.some((id) => !mongoose.Types.ObjectId.isValid(id))) {
      return res.status(400).json({ success: false, message: 'Invalid account in the approver list.' });
    }
    const admins = await User.find({ _id: { $in: requested }, role: 'admin' }).select('_id').lean();
    if (admins.length !== requested.length) {
      return res.status(400).json({ success: false, message: 'Finance approvers must be admin accounts.' });
    }
    const before = idsOf(settings.finance_approvers);
    settings.finance_approvers = requested;
    await settings.save();
    await AuditLog.create({
      user_id: req.user._id,
      action: 'finance_approvers_update',
      target_type: 'platform_settings',
      target_id: settings._id,
      changes: { old: before, new: requested },
      metadata: { ip: req.ip, user_agent: req.get?.('user-agent'), details: { by: req.user.email } },
    }).catch((e) => console.error('[finance] audit log failed:', e.message));
    return getFinanceSettings(req, res, next);
  } catch (err) {
    return next(err);
  }
};

/** GET /admin/finance/check: latest daily balance check. */
const getFinanceCheck = async (req, res, next) => {
  try {
    const { latestFinanceCheck } = require('../services/financeCheck.service');
    return res.json({ success: true, data: { check: await latestFinanceCheck() } });
  } catch (err) {
    return next(err);
  }
};

/** POST /admin/finance/check: run the balance check now. */
const runFinanceCheckNow = async (req, res, next) => {
  try {
    const { runFinanceCheck } = require('../services/financeCheck.service');
    return res.json({ success: true, data: { check: await runFinanceCheck(req.app, { trigger: 'manual' }) } });
  } catch (err) {
    return next(err);
  }
};

module.exports = { requireFinanceApprover, getFinanceSettings, updateFinanceApprovers, getFinanceCheck, runFinanceCheckNow, isApprover, canEditApprovers };
