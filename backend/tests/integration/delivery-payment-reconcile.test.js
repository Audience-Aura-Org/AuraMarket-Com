'use strict'
/**
 * A delivery paid by PawaPay whose webhook never arrives must still be settled
 * as a delivery (paid + dispatched), never as a wallet top-up.
 */
const crypto = require('crypto')
const { faker } = require('@faker-js/faker')
const { createUser, createLogisticsUser } = require('../factories')
const LogisticsCompany = require('../../models/LogisticsCompany.model')
const PlatformSettings = require('../../models/PlatformSettings.model')
const Shipment = require('../../models/Shipment.model')
const Transaction = require('../../models/Transaction.model')
const User = require('../../models/User.model')
const pawapay = require('../../services/payment/gateways/pawapay.gateway')
const cleanup = require('../../services/staleTransactionCleanup.service')

let payer, firm
const minutesAgo = (n) => new Date(Date.now() - n * 60_000)

const booking = async ({ status = 'pending', ageMinutes = 5 } = {}) => {
  const tracking = `AURA-${crypto.randomBytes(4).toString('hex').toUpperCase()}`
  const shipment = await Shipment.create({
    type: 'p2p', logistics_id: firm._id, tracking_code: tracking, status, price: 1500, payment_status: status === 'cancelled' ? 'unpaid' : 'pending', booked_by: payer._id,
    pickup_address: { quartier: 'Akwa', city: 'Douala', location: { lat: 4.0483, lng: 9.6966 } }, delivery_address: { quartier: 'Bonamoussadi', city: 'Douala' },
    other_party: { name: 'Jean', phone: '699987654' }, package_details: { category: 'clothing', weight_tier: 'light', description: 'Shoes' },
    shipment_logs: [{ status, timestamp: new Date() }],
  })
  const depositId = crypto.randomUUID()
  const txn = await Transaction.create({
    user_id: payer._id, type: 'payment', amount: 1500, currency: 'XAF', reference: `AURA-PP-${depositId}`, gateway_transaction_id: depositId,
    status: 'pending', gateway: 'pawapay', description: 'Delivery payment',
    metadata: { type: 'p2p', shipment_id: shipment._id, tracking_code: tracking, depositId, net_amount: 1500, platform_fee: 0 },
  })
  await Transaction.collection.updateOne({ _id: txn._id }, { $set: { createdAt: minutesAgo(ageMinutes) } })
  return { shipment, txn }
}

beforeEach(async () => {
  // Collections cannot be created inside the settlement transaction on a fresh test DB.
  await Promise.all([require('../../models/AuditLog.model'), Transaction, Shipment, PlatformSettings].map((m) => m.createCollection().catch(() => {})))
  await PlatformSettings.create([{ commission_rate: 0, commission_type: 'percentage', features: { rider_accounts: true, auto_rider_dispatch: 'off' } }])
  firm = await LogisticsCompany.create({ user_id: (await createLogisticsUser())._id, company_name: 'FastShip', contact_email: faker.internet.email().toLowerCase(), contact_phone: '+237600000099', service_regions: ['Douala'], vehicle_types: ['motorcycle'] })
  payer = await createUser({ name: 'Payer' })
  await User.updateOne({ _id: payer._id }, { $set: { wallet_balance: 0 } })
})
afterEach(() => vi.restoreAllMocks())

const wallet = async () => (await User.findById(payer._id).lean()).wallet_balance || 0

describe('Delivery payment reconciliation', () => {
  it('marks the delivery paid and leaves the wallet alone when PawaPay says SUCCESSFUL', async () => {
    vi.spyOn(pawapay, 'getDepositStatus').mockResolvedValue({ status: 'COMPLETED' })
    const { shipment, txn } = await booking()
    const r = await cleanup.reconcileDeliveryPayments()
    expect(r.settled).toBe(1)
    const s = await Shipment.findById(shipment._id).lean()
    expect(s).toMatchObject({ payment_status: 'paid', status: 'assigned', payment_reference: txn.reference })
    expect((await Transaction.findById(txn._id)).status).toBe('completed')
    expect(await wallet()).toBe(0)
  })

  it('fails the payment when PawaPay says FAILED', async () => {
    vi.spyOn(pawapay, 'getDepositStatus').mockResolvedValue({ status: 'FAILED' })
    const { shipment, txn } = await booking()
    expect((await cleanup.reconcileDeliveryPayments()).failed).toBe(1)
    expect((await Transaction.findById(txn._id)).status).toBe('failed')
    expect((await Shipment.findById(shipment._id)).payment_status).toBe('pending')
  })

  it('leaves it pending when PawaPay is unreachable', async () => {
    vi.spyOn(pawapay, 'getDepositStatus').mockRejectedValue(new Error('timeout of 15000ms exceeded'))
    const { txn } = await booking()
    await cleanup.reconcileDeliveryPayments()
    expect((await Transaction.findById(txn._id)).status).toBe('pending')
  })

  it('ignores payments younger than 2 minutes', async () => {
    const spy = vi.spyOn(pawapay, 'getDepositStatus').mockResolvedValue({ status: 'COMPLETED' })
    await booking({ ageMinutes: 1 })
    await cleanup.reconcileDeliveryPayments()
    expect(spy).not.toHaveBeenCalled()
  })

  it('sends a late payment for a cancelled delivery to refund review, never to the wallet', async () => {
    vi.spyOn(pawapay, 'getDepositStatus').mockResolvedValue({ status: 'COMPLETED' })
    const { txn } = await booking({ status: 'cancelled' })
    await cleanup.reconcileDeliveryPayments()
    expect(await Transaction.exists({ reference: `P2P-REVIEW-${txn._id}` })).toBeTruthy()
    expect(await wallet()).toBe(0)
  })

  it('the slow 4-hour sweep also settles a delivery payment as a delivery', async () => {
    vi.spyOn(pawapay, 'getDepositStatus').mockResolvedValue({ status: 'COMPLETED' })
    const { shipment } = await booking({ ageMinutes: 300 })
    await cleanup.runCleanup()
    expect((await Shipment.findById(shipment._id)).payment_status).toBe('paid')
    expect(await wallet()).toBe(0)
  })
})
