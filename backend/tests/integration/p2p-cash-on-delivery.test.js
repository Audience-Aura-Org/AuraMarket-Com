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
      .send({ status: 'delivered', note: 'Handed to Jean', proof_image: 'https://cdn.example/door.jpg' })
    expect(res.status).toBe(200)
    const saved = await Shipment.findById(shipment._id).lean()
    expect(saved.payment_status).toBe('paid')
    expect(saved.cash_on_delivery.collected_amount).toBe(saved.price)
    const owed = await AgencySettlement.findOne({ shipment_id: saved._id, kind: 'collection' }).lean()
    expect(owed).toMatchObject({ amount_collected: saved.price, amount_due: saved.platform_fee, status: 'outstanding' })
    expect(saved.platform_fee).toBeGreaterThan(0)
    expect(await Transaction.countDocuments({ type: 'payout' })).toBe(0)
  })

  it('is refused while an admin has switched cash on delivery off', async () => {
    await PlatformSettings.updateOne({}, { $set: { p2p_cod_enabled: false } })
    const res = await book()
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(/Cash on delivery is not available/)
    expect(await Shipment.countDocuments()).toBe(0)
  })

  it('is refused above the admin’s maximum amount, and allowed at or below it', async () => {
    await PlatformSettings.updateOne({}, { $set: { p2p_cod_max_amount: 1000 } })
    const res = await book()
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(/up to 1,000 XAF/)
    await PlatformSettings.updateOne({}, { $set: { p2p_cod_max_amount: 5000 } })
    expect((await book()).status).toBe(201)
  })

  it('tells the booking screen whether cash on delivery is offered', async () => {
    await PlatformSettings.updateOne({}, { $set: { p2p_cod_max_amount: 5000 } })
    const res = await request(app).post('/api/v1/p2p/quote').send({ pickup_zone_id: akwa._id, dropoff_zone_id: bonamoussadi._id,
      pickup_location: { ...AKWA, source: 'search' }, dropoff_location: { ...BONAMOUSSADI, source: 'search' } })
    expect(res.body.data.cash_on_delivery).toEqual({ enabled: true, max_amount: 5000 })
  })

  it('lets an admin change both settings', async () => {
    const { createAdmin } = require('../factories')
    const admin = await createAdmin()
    const res = await request(app).patch('/api/v1/admin/settings').set(authHeader(signToken(admin))).send({ p2p_cod_enabled: false, p2p_cod_max_amount: 3000 })
    expect(res.status).toBe(200)
    const saved = await PlatformSettings.findOne().lean()
    expect(saved).toMatchObject({ p2p_cod_enabled: false, p2p_cod_max_amount: 3000 })
  })

  it('still refuses wallet and plain cash', async () => {
    for (const payment_method of ['wallet', 'cash']) expect((await book({ payment_method })).status).toBe(400)
  })
})

describe('Delivery confirmed with the recipient’s code', () => {
  const crypto = require('crypto')
  const withCode = (id) => Shipment.updateOne({ _id: id }, { $set: { status: 'out_for_delivery',
    pod_otp_hash: crypto.createHmac('sha256', process.env.JWT_SECRET).update('123456').digest('hex'), pod_otp_expires: new Date(Date.now() + 600000), pod_otp_attempts: 0 } })
  const confirm = (id) => request(app).post(`/api/v1/p2p/${id}/pod-otp/verify`).set(authHeader(signToken(owner))).send({ otp: '123456' })

  it('records the cash and the fee owed for a cash booking, with no wallet payout', async () => {
    const { shipment } = (await book()).body.data
    await withCode(shipment._id)
    expect((await confirm(shipment._id)).status).toBe(200)
    const saved = await Shipment.findById(shipment._id).lean()
    expect(saved).toMatchObject({ status: 'delivered', payment_status: 'paid' })
    expect(await Transaction.countDocuments({ type: 'payout' })).toBe(0)
    expect(await AgencySettlement.findOne({ shipment_id: saved._id, kind: 'collection' }).lean()).toMatchObject({ amount_due: saved.platform_fee })
  })

  it('pays the agency its share (price minus the platform fee) for a paid booking, once', async () => {
    const { shipment } = (await book()).body.data
    await Shipment.updateOne({ _id: shipment._id }, { $set: { payment_status: 'paid', payment_method: 'mobile_money' }, $unset: { cash_on_delivery: 1 } })
    await withCode(shipment._id)
    expect((await confirm(shipment._id)).status).toBe(200)
    const saved = await Shipment.findById(shipment._id).lean()
    const payouts = await Transaction.find({ type: 'payout' }).lean()
    expect(payouts).toHaveLength(1)
    expect(payouts[0].amount).toBe(saved.base_price)
  })
})

it('lets only the delivery’s agency (or its rider) send or check the delivery code', async () => {
  const { shipment } = (await book()).body.data
  await Shipment.updateOne({ _id: shipment._id }, { $set: { status: 'out_for_delivery' } })
  const stranger = await createUser()
  const as = (u) => authHeader(signToken(u))
  expect((await request(app).post(`/api/v1/p2p/${shipment._id}/pod-otp/send`).set(as(stranger))).status).toBe(403)
  expect((await request(app).post(`/api/v1/p2p/${shipment._id}/pod-otp/verify`).set(as(stranger)).send({ otp: '123456' })).status).toBe(403)
  expect((await request(app).post(`/api/v1/p2p/${shipment._id}/pod-otp/send`).set(as(owner))).status).not.toBe(403)
})

describe('Paying for a booking that already exists', () => {
  const pawapay = require('../../services/payment/gateways/pawapay.gateway')
  const unpaid = async () => {
    const { shipment } = (await book()).body.data
    await Shipment.updateOne({ _id: shipment._id }, { $set: { status: 'pending', payment_status: 'pending', payment_method: 'mobile_money' }, $unset: { cash_on_delivery: 1 } })
    return shipment
  }
  const pay = (id, body, who = customer) => request(app).post(`/api/v1/p2p/${id}/pay`).set(authHeader(signToken(who))).send(body)

  it('sends a new Mobile Money prompt for the same booking', async () => {
    const s = await unpaid()
    const spy = vi.spyOn(pawapay, 'initialize').mockResolvedValue({ reference: 'REF-NEW-1' })
    const res = await pay(s._id, { payment_method: 'pawapay', momo_phone: '677123456' })
    expect(res.status).toBe(200)
    expect(res.body.data.payment).toMatchObject({ gateway: 'pawapay', reference: 'REF-NEW-1' })
    expect(spy).toHaveBeenCalled()
    expect((await Shipment.findById(s._id).lean()).payment_reference).toBe('REF-NEW-1')
    spy.mockRestore()
  })

  it('switches an unpaid booking to cash on delivery, confirming it to the agency', async () => {
    const s = await unpaid()
    const res = await pay(s._id, { payment_method: 'cash_on_delivery' })
    expect(res.status).toBe(200)
    const saved = await Shipment.findById(s._id).lean()
    expect(saved).toMatchObject({ status: 'assigned', payment_status: 'unpaid', payment_method: 'cash_on_delivery' })
    expect(saved.cash_on_delivery.amount).toBe(saved.price)
  })

  it('is for the person who booked, and only while it is unpaid', async () => {
    const s = await unpaid()
    expect((await pay(s._id, { payment_method: 'cash_on_delivery' }, await createUser())).status).toBe(403)
    await Shipment.updateOne({ _id: s._id }, { $set: { status: 'assigned', payment_status: 'paid' } })
    expect((await pay(s._id, { payment_method: 'cash_on_delivery' })).status).toBe(409)
  })

  it('tells only the booker, on the tracking page, that it can be paid and how', async () => {
    const s = await unpaid()
    const track = (who) => request(app).get(`/api/v1/p2p/track/${s.tracking_code}`).set(authHeader(signToken(who)))
    const mine = (await track(customer)).body.data.shipment
    expect(mine.can_pay).toBe(true)
    expect(mine.cash_on_delivery_offer).toEqual({ enabled: true, max_amount: 0 })
    expect((await track(await createUser())).body.data.shipment.can_pay).toBeFalsy()
  })

  it('does not switch to cash while an admin has it off', async () => {
    const s = await unpaid()
    await PlatformSettings.updateOne({}, { $set: { p2p_cod_enabled: false } })
    expect((await pay(s._id, { payment_method: 'cash_on_delivery' })).status).toBe(400)
  })
})

it('marks an unpaid booking as waiting for payment on the tracking page', async () => {
  const { shipment } = (await book()).body.data
  await Shipment.updateOne({ _id: shipment._id }, { $set: { status: 'pending', payment_status: 'pending' } })
  const res = await request(app).get(`/api/v1/p2p/track/${shipment.tracking_code}`)
  expect(res.body.data.shipment.awaiting_payment).toBe(true)
})
