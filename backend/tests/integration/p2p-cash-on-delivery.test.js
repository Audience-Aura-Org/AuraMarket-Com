'use strict'
/**
 * P2P bookings paid in cash at drop-off: confirmed to the agency at once, the rider
 * collects the price, and the agency then owes the platform its fee.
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
const AgencySettlement = require('../../models/AgencySettlement.model')
const RiderProfile = require('../../models/RiderProfile.model')
const DeliveryAssignment = require('../../models/DeliveryAssignment.model')
const dispatch = require('../../services/riderDispatch.service')

const AKWA = { lat: 4.0483, lng: 9.6966 }
const BONAMOUSSADI = { lat: 4.0946, lng: 9.7427 }

let app
beforeAll(async () => { app = buildApp(); await DeliveryAssignment.init() })

let owner, firm, customer, akwa, bonamoussadi
beforeEach(async () => {
  owner = await createLogisticsUser()
  const douala = await LogisticZone.create({ name: 'Douala', type: 'city', level: 0 })
  const q = (name, p) => LogisticZone.create({ name, type: 'quartier', level: 1, parent_id: douala._id, ancestors: [douala._id], centroid: { type: 'Point', coordinates: [p.lng, p.lat] } })
  akwa = await q('Akwa', AKWA); bonamoussadi = await q('Bonamoussadi', BONAMOUSSADI)
  firm = await LogisticsCompany.create({ user_id: owner._id, company_name: 'FastShip', contact_email: faker.internet.email().toLowerCase(), contact_phone: '+237600000099',
    service_regions: ['Douala'], vehicle_types: ['motorcycle'], is_verified: true,
    quartier_prices: [{ quartier: 'Bonamoussadi', price: 1500, zone_id: bonamoussadi._id }] })
  await PlatformSettings.create([{ commission_rate: 0, commission_type: 'percentage', p2p_enabled: true, p2p_logistics_provider_ids: [firm._id], p2p_commission_percent: 10,
    features: { rider_accounts: true, auto_rider_dispatch: 'on' } }])
  customer = await createUser({ phone: '677123456' })
})

const book = (extra = {}) => request(app).post('/api/v1/p2p/book').set(authHeader(signToken(customer))).send({
  payment_method: 'cash_on_delivery', direction: 'send', provider_id: firm._id,
  pickup_address: { zone_id: akwa._id, quartier: 'Akwa', city: 'Douala', street: 'Rue 1', phone: '677123456', location: { ...AKWA, source: 'search' } },
  dropoff_address: { zone_id: bonamoussadi._id, quartier: 'Bonamoussadi', city: 'Douala', street: 'Rue 2', phone: '699987654', location: { ...BONAMOUSSADI, source: 'search' } },
  package_details: { category: 'clothing', weight_tier: 'light', description: 'Shoes', prohibited_items_confirmed: true },
  other_party: { name: 'Jean Mbarga', phone: '699987654' },
  ...extra,
})

describe('P2P cash on delivery', () => {
  it('confirms the booking to the agency at once, without a Mobile Money request', async () => {
    const res = await book()
    expect(res.status).toBe(201)
    const { shipment } = res.body.data
    expect(shipment).toMatchObject({ status: 'assigned', payment_status: 'unpaid', payment_method: 'cash_on_delivery' })
    expect(res.body.data.payment).toBeUndefined()
    const saved = await Shipment.findById(shipment._id).lean()
    expect(saved.cash_on_delivery.amount).toBe(saved.price)
    expect(await Transaction.countDocuments()).toBe(0)
    const list = await request(app).get('/api/v1/logistics/shipments/firm').set(authHeader(signToken(owner)))
    expect(JSON.stringify(list.body.data)).toContain(shipment.tracking_code)
  })

  it('is ready for a rider and shows the cash to collect', async () => {
    const rider = await createUser({ name: 'Near Rider' })
    await RiderProfile.create({ user_id: rider._id, agency_id: firm._id, status: 'active', availability: 'online', vehicle_type: 'motorcycle',
      availability_changed_at: new Date(), last_location: { ...AKWA, at: new Date() } })
    await PlatformSettings.updateOne({}, { $set: { 'features.auto_rider_dispatch': 'off' } })
    const { shipment } = (await book()).body.data
    const open = await dispatch.openDeliveries(rider)
    expect(open.find((d) => String(d.id) === String(shipment._id))?.cash_to_collect).toBe(shipment.price)
    await PlatformSettings.updateOne({}, { $set: { 'features.auto_rider_dispatch': 'on' } })
    const r = await dispatch.autoDispatch(shipment._id)
    expect(r.offered?.toString()).toBe(rider._id.toString())
  })

  it('records the cash at drop-off and what the agency owes the platform, without a wallet payout', async () => {
    const { shipment } = (await book()).body.data
    const res = await request(app).patch(`/api/v1/logistics/shipments/${shipment._id}/status`).set(authHeader(signToken(owner)))
      .send({ status: 'delivered', note: 'Handed to Jean' })
    expect(res.status).toBe(200)
    const saved = await Shipment.findById(shipment._id).lean()
    expect(saved.payment_status).toBe('paid')
    expect(saved.cash_on_delivery.collected_amount).toBe(saved.price)
    const owed = await AgencySettlement.findOne({ shipment_id: saved._id, kind: 'collection' }).lean()
    expect(owed).toMatchObject({ amount_collected: saved.price, amount_due: saved.platform_fee, status: 'outstanding' })
    expect(saved.platform_fee).toBeGreaterThan(0)
    expect(await Transaction.countDocuments({ type: 'payout' })).toBe(0)
  })

  it('still refuses wallet and plain cash', async () => {
    for (const payment_method of ['wallet', 'cash']) expect((await book({ payment_method })).status).toBe(400)
  })
})
