'use strict'
/**
 * Delivery loopholes closed the way established delivery apps handle them:
 *  - proof at drop-off: the recipient's code or a photo, never just a note
 *  - no customer cancellation after pickup; a late cash cancellation is charged to the
 *    wallet or owed, and cash is blocked until it is paid
 *  - cash limits: open cash bookings per account, and no cash after refusals at the door
 *  - a short cash collection needs a reason and is recorded
 *  - unpaid bookings expire
 */
const request = require('supertest')
const { faker } = require('@faker-js/faker')
const { buildApp } = require('../setup/app')
const { createUser, createLogisticsUser } = require('../factories')
const { signToken, authHeader } = require('../helpers/auth')

const LogisticsCompany = require('../../models/LogisticsCompany.model')
const LogisticZone = require('../../models/LogisticZone.model')
const PlatformSettings = require('../../models/PlatformSettings.model')
const Shipment = require('../../models/Shipment.model')
const Transaction = require('../../models/Transaction.model')
const User = require('../../models/User.model')
const AgencySettlement = require('../../models/AgencySettlement.model')
const { expireUnpaidBookings } = require('../../services/unpaidBookingExpiry.service')

const AKWA = { lat: 4.0483, lng: 9.6966 }
const BONAMOUSSADI = { lat: 4.0946, lng: 9.7427 }

let app
beforeAll(() => { app = buildApp() })

let owner, firm, customer, akwa, bonamoussadi
beforeEach(async () => {
  owner = await createLogisticsUser()
  const douala = await LogisticZone.create({ name: 'Douala', type: 'city', level: 0 })
  const q = (name, p) => LogisticZone.create({ name, type: 'quartier', level: 1, parent_id: douala._id, ancestors: [douala._id], centroid: { type: 'Point', coordinates: [p.lng, p.lat] } })
  akwa = await q('Akwa', AKWA); bonamoussadi = await q('Bonamoussadi', BONAMOUSSADI)
  firm = await LogisticsCompany.create({ user_id: owner._id, company_name: 'FastShip', contact_email: faker.internet.email().toLowerCase(), contact_phone: '+237600000099',
    service_regions: ['Douala'], vehicle_types: ['motorcycle'], is_verified: true,
    quartier_prices: [{ quartier: 'Bonamoussadi', price: 1500, zone_id: bonamoussadi._id }] })
  await PlatformSettings.create([{ commission_rate: 0, commission_type: 'percentage', p2p_enabled: true, p2p_logistics_provider_ids: [firm._id], p2p_commission_percent: 10, p2p_cancellation_fee: 500 }])
  customer = await createUser({ phone: '677123456' })
})

const book = (who = customer) => request(app).post('/api/v1/p2p/book').set(authHeader(signToken(who))).send({
  payment_method: 'cash_on_delivery', direction: 'send', provider_id: firm._id,
  pickup_address: { zone_id: akwa._id, quartier: 'Akwa', city: 'Douala', street: 'Rue 1', phone: '677123456', location: { ...AKWA, source: 'search' } },
  dropoff_address: { zone_id: bonamoussadi._id, quartier: 'Bonamoussadi', city: 'Douala', street: 'Rue 2', phone: '699987654', location: { ...BONAMOUSSADI, source: 'search' } },
  package_details: { category: 'clothing', weight_tier: 'light', description: 'Shoes', prohibited_items_confirmed: true },
  other_party: { name: 'Jean Mbarga', phone: '699987654' },
})
const deliver = (id, body) => request(app).patch(`/api/v1/logistics/shipments/${id}/status`).set(authHeader(signToken(owner))).send({ status: 'delivered', ...body })
const cancel = (id) => request(app).post(`/api/v1/p2p/${id}/cancel`).set(authHeader(signToken(customer))).send({})

describe('Proof at drop-off', () => {
  it('refuses a P2P delivery confirmed with only a note, and accepts a photo', async () => {
    const { shipment } = (await book()).body.data
    const res = await deliver(shipment._id, { note: 'Done' })
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(/photo|recipient’s code/)
    expect((await deliver(shipment._id, { note: 'Done', proof_image: 'https://cdn.example/door.jpg' })).status).toBe(200)
  })
})

describe('Cancelling', () => {
  it('does not let the customer cancel once the package is picked up', async () => {
    const { shipment } = (await book()).body.data
    await Shipment.updateOne({ _id: shipment._id }, { $set: { status: 'picked_up' } })
    const res = await cancel(shipment._id)
    expect(res.status).toBe(409)
    expect((await Shipment.findById(shipment._id).lean()).status).toBe('picked_up')
  })

  it('cancels a cash booking for free while no rider is on the way', async () => {
    const { shipment } = (await book()).body.data
    expect((await cancel(shipment._id)).body.data.cancellation_fee).toBe(0)
  })

  it('takes the fee from the wallet when a rider is already on the way', async () => {
    await User.updateOne({ _id: customer._id }, { $set: { wallet_balance: 2000 } })
    const { shipment } = (await book()).body.data
    await Shipment.updateOne({ _id: shipment._id }, { $set: { rider_id: owner._id } })
    expect((await cancel(shipment._id)).body.data.cancellation_fee).toBe(500)
    expect((await User.findById(customer._id).lean()).wallet_balance).toBe(1500)
    expect(await Transaction.countDocuments({ user_id: customer._id, 'metadata.kind': 'cancellation_fee' })).toBe(1)
  })

  it('records the fee as owed without wallet funds, and blocks cash until it is paid', async () => {
    const { shipment } = (await book()).body.data
    await Shipment.updateOne({ _id: shipment._id }, { $set: { rider_id: owner._id } })
    await cancel(shipment._id)
    expect((await User.findById(customer._id).lean()).delivery_debt).toBe(500)
    const res = await book()
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(/owe 500 XAF/)
  })
})

describe('Cash limits', () => {
  it('allows two open cash bookings per account', async () => {
    expect((await book()).status).toBe(201)
    expect((await book()).status).toBe(201)
    const res = await book()
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(/2 open cash deliveries/)
  })

  it('turns cash off for an account that refused two cash deliveries at the door', async () => {
    for (let i = 0; i < 2; i += 1) {
      const { shipment } = (await book()).body.data
      await Shipment.updateOne({ _id: shipment._id }, { $set: { status: 'failed', failure_reason: 'other' } })
    }
    const res = await book()
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(/refused/)
  })
})

describe('Short cash collection', () => {
  it('needs a reason and is recorded against the agency', async () => {
    const { shipment } = (await book()).body.data
    const photo = { note: 'Done', proof_image: 'https://cdn.example/door.jpg' }
    const res = await deliver(shipment._id, { ...photo, cash_collected: 1000 })
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(/reason/)
    expect((await deliver(shipment._id, { ...photo, cash_collected: 1000, cash_note: 'Customer had only 1000' })).status).toBe(200)
    const saved = await Shipment.findById(shipment._id).lean()
    expect(saved.cash_on_delivery.shortfall).toBe(saved.price - 1000)
    const owed = await AgencySettlement.findOne({ shipment_id: saved._id }).lean()
    expect(owed.amount_due).toBe(saved.platform_fee)
    expect(owed.note).toMatch(/Short by/)
  })
})

describe('Unpaid bookings', () => {
  it('are cancelled after 24 hours', async () => {
    const make = async (hoursAgo) => {
      const { shipment } = (await book()).body.data
      await Shipment.collection.updateOne({ _id: new (require('mongoose').Types.ObjectId)(shipment._id) }, { $set: { status: 'pending', payment_status: 'pending', payment_method: 'mobile_money', createdAt: new Date(Date.now() - hoursAgo * 3600e3) }, $unset: { cash_on_delivery: 1 } })
      return shipment._id
    }
    const old = await make(25)
    const fresh = await make(2)
    expect(await expireUnpaidBookings()).toBe(1)
    expect((await Shipment.findById(old).lean()).status).toBe('cancelled')
    expect((await Shipment.findById(fresh).lean()).status).toBe('pending')
  })
})
