'use strict';
/**
 * Money at the end of a P2P delivery, the same whichever way it is confirmed
 * (agency/rider status update, or the recipient's delivery code):
 *   - cash on delivery: record the cash the rider took; the agency keeps it and owes the
 *     platform its fee (AgencySettlement collection). No wallet payout.
 *   - paid by Mobile Money: credit the agency its share (base_price), once.
 */
const crypto = require('crypto');
const Transaction = require('../models/Transaction.model');
const AgencySettlement = require('../models/AgencySettlement.model');
const { creditBalance } = require('./wallet.service');

/** Marks the cash collected on a cash-on-delivery shipment (mutates; caller saves). */
function recordCashAtDropoff(shipment, { actorId, cashCollected, cashNote } = {}) {
  if (shipment.type !== 'p2p' || !(shipment.cash_on_delivery?.amount > 0) || shipment.cash_on_delivery.collected_at) return;
  const due = Number(shipment.cash_on_delivery.amount) || 0;
  const collected = cashCollected === undefined ? due : Math.round(Number(cashCollected));
  if (!Number.isFinite(collected) || collected < 0) throw new Error('Enter the cash collected, in whole XAF.');
  // Less than due: the agency still answers for it, and must say why (recorded for review).
  const note = typeof cashNote === 'string' ? cashNote.trim().slice(0, 200) : '';
  if (collected < due && !note) throw new Error('Less cash than due: give a reason for the shortfall.');
  shipment.cash_on_delivery.shortfall = Math.max(0, due - collected);
  shipment.cash_on_delivery.note = note || undefined;
  shipment.cash_on_delivery.collected_amount = collected;
  shipment.cash_on_delivery.collected_by = actorId || null;
  shipment.cash_on_delivery.collected_at = new Date();
  if (collected >= due) shipment.payment_status = 'paid';
}

/** After the shipment is saved as delivered, inside the same session. */
async function settleP2PDelivery(shipment, { firmUserId, actorId = null, session }) {
  if (shipment.type !== 'p2p' || shipment.status !== 'delivered') return;

  if (shipment.cash_on_delivery?.amount > 0) {
    if (!shipment.cash_on_delivery.collected_at) return;
    await AgencySettlement.updateOne(
      { shipment_id: shipment._id, kind: 'collection' },
      { $setOnInsert: {
        agency_id: shipment.logistics_id?._id || shipment.logistics_id,
        rider_id: shipment.rider_id || null,
        amount_collected: shipment.cash_on_delivery.collected_amount || 0,
        amount_due: shipment.platform_fee || 0,
        reference: `AURA-COLL-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
        note: `Cash on delivery for ${shipment.tracking_code}${shipment.cash_on_delivery.shortfall > 0 ? ` · Short by ${shipment.cash_on_delivery.shortfall} XAF: ${shipment.cash_on_delivery.note || ''}` : ''}`,
        recorded_by: actorId,
      } },
      { upsert: true, session }
    );
    return;
  }

  if (shipment.payment_status !== 'paid' || !firmUserId) return;
  // The agency's share: base_price (the price without the platform fee).
  const payoutAmount = shipment.base_price ? shipment.base_price : (shipment.price - (shipment.platform_fee || 0));
  if (!(payoutAmount > 0)) return;
  const alreadyPaid = await Transaction.findOne({ user_id: firmUserId, type: 'payout', 'metadata.shipment_id': shipment._id }).session(session)
    || await Transaction.findOne({ user_id: firmUserId, type: 'payout', description: { $regex: shipment.tracking_code } }).session(session);
  if (alreadyPaid) return;
  if (!(await creditBalance(firmUserId, payoutAmount, session))) return;
  await Transaction.create([{
    user_id: firmUserId,
    type: 'payout',
    amount: payoutAmount,
    reference: `P2P-PAYOUT-${Date.now()}-${shipment.tracking_code}`,
    status: 'completed',
    description: `P2P delivery payout — ${shipment.tracking_code}`,
    gateway: 'wallet',
    metadata: { tracking_code: shipment.tracking_code, shipment_id: shipment._id, type: 'p2p' },
  }], { session, ordered: true });
}

module.exports = { recordCashAtDropoff, settleP2PDelivery };
