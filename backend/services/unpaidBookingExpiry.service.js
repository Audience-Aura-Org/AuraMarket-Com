'use strict';
/**
 * Unpaid P2P bookings are cancelled after 24 hours, as other delivery apps do with
 * orders never paid for: they leave My deliveries and can never be confirmed late.
 * A payment arriving after this is caught at settlement (refund review).
 */
const Shipment = require('../models/Shipment.model');

const EXPIRE_AFTER_MS = 24 * 3600 * 1000;
const INTERVAL_MS = 30 * 60 * 1000;

async function expireUnpaidBookings(now = Date.now()) {
  const r = await Shipment.updateMany(
    { type: 'p2p', status: 'pending', payment_status: { $in: ['pending', 'unpaid'] }, createdAt: { $lte: new Date(now - EXPIRE_AFTER_MS) } },
    { $set: { status: 'cancelled' }, $push: { shipment_logs: { status: 'cancelled', timestamp: new Date(now), note: 'Cancelled: not paid within 24 hours' } } },
  );
  return r.modifiedCount || 0;
}

function startUnpaidBookingExpiryWorker() {
  if (process.env.NODE_ENV === 'test') return null;
  const run = () => expireUnpaidBookings().then((n) => { if (n) console.log(`[unpaidBookingExpiry] cancelled ${n} unpaid booking(s)`); })
    .catch((e) => console.error('[unpaidBookingExpiry]', e.message));
  setTimeout(run, 60_000).unref?.();
  const t = setInterval(run, INTERVAL_MS);
  t.unref?.();
  return t;
}

module.exports = { expireUnpaidBookings, startUnpaidBookingExpiryWorker };
