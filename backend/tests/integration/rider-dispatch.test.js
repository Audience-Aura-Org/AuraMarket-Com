'use strict'
/**
 * Phase 4 — offering deliveries to riders: manual and automatic, reject/timeout
 * retries, one rider per delivery, and the rider's delivery steps.
 */
const request = require('supertest')
const crypto = require('crypto')
const { faker } = require('@faker-js/faker')
const { buildApp } = require('../setup/app')
const { createUser, createLogisticsUser } = require('../factories')
const { signToken, authHeader } = require('../helpers/auth')

const LogisticsCompany = require('../../models/LogisticsCompany.model')
const PlatformSettings = require('../../models/PlatformSettings.model')
const Shipment = require('../../models/Shipment.model')
const RiderProfile = require('../../models/RiderProfile.model')
const DeliveryAssignment = require('../../models/DeliveryAssignment.model')
const dispatch = require('../../services/riderDispatch.service')

let app
// The one-rider rule is a unique index: make sure it exists before racing offers.
beforeAll(async () => { app = buildApp(); await DeliveryAssignment.init() })

let owner, firm, otherFirm, near, far, cyclist, outsider
const setMode = (mode) => PlatformSettings.updateOne({}, { $set: { features: { rider_accounts: true, auto_rider_dispatch: mode } } })
const rider = async (agency, name, { vehicle = 'motorcycle', at = null } = {}) => {
  const user = await createUser({ name })
  await RiderProfile.create({ user_id: user._id, agency_id: agency._id, status: 'active', availability: 'online', vehicle_type: vehicle,
    availability_changed_at: new Date(), last_location: at ? { ...at, at: new Date() } : undefined })
  return user
}
const parcel = (extra = {}) => Shipment.create({
  type: 'agency', logistics_id: firm._id, tracking_code: `AURA-${crypto.randomBytes(4).toString('hex').toUpperCase()}`, status: 'pending', price: 1500, payment_status: 'paid',
  pickup_address: { quartier: 'Akwa', city: 'Douala', location: { lat: 4.0483, lng: 9.6966 } }, delivery_address: { quartier: 'Bonamoussadi', city: 'Douala' },
  other_party: { name: 'Jean', phone: '699987654' }, package_details: { category: 'clothing', weight_tier: 'light', description: 'Shoes' },
  shipment_logs: [{ status: 'pending', timestamp: new Date() }], ...extra,
})
// Rings exhausted: the whole agency is searched (riders beyond 3 km are eligible at once).
const longSearch = () => ({ dispatch: { search_started_at: new Date(Date.now() - 600_000) } })
const waitFor = async (fn, ms = 3000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)) } return v }

beforeEach(async () => {
  await PlatformSettings.create([{ commission_rate: 0, commission_type: 'percentage', features: { rider_accounts: true, auto_rider_dispatch: 'off' } }])
  owner = await createLogisticsUser()
  firm = await LogisticsCompany.create({ user_id: owner._id, company_name: 'FastShip', contact_email: faker.internet.email().toLowerCase(), contact_phone: '+237600000099', service_regions: ['Douala'], vehicle_types: ['motorcycle'] })
  otherFirm = await LogisticsCompany.create({ user_id: (await createLogisticsUser())._id, company_name: 'Other', contact_email: faker.internet.email().toLowerCase(), contact_phone: '+237600000098', service_regions: ['Douala'], vehicle_types: ['motorcycle'] })
  near = await rider(firm, 'Near Rider', { at: { lat: 4.0490, lng: 9.6970 } })     // ~0.1 km from pickup
  far = await rider(firm, 'Far Rider', { at: { lat: 4.0946, lng: 9.7427 } })       // ~7 km
  cyclist = await rider(firm, 'Cyclist', { vehicle: 'bicycle' })
  outsider = await rider(otherFirm, 'Other Agency Rider', { at: { lat: 4.0484, lng: 9.6967 } }) // closest of all, wrong agency
})

describe('Automatic dispatch', () => {
  it('offers the nearest eligible rider of the shipment’s own agency', async () => {
    await setMode('on')
    const s = await parcel()
    const r = await dispatch.autoDispatch(s._id)
    expect(r.offered.toString()).toBe(near._id.toString())
    expect(r.reason).toMatch(/km from pickup/)
  })

  it('never offers heavy parcels to cyclists', async () => {
    await setMode('on')
    await RiderProfile.updateMany({ user_id: { $in: [near._id, far._id] } }, { $set: { availability: 'offline' } })
    const s = await parcel({ package_details: { category: 'household', weight_tier: 'heavy', description: 'Fridge' } })
    expect((await dispatch.autoDispatch(s._id)).reason).toBe('no_eligible_rider')
  })

  it('in shadow mode only records a suggestion', async () => {
    await setMode('shadow')
    const s = await parcel()
    await dispatch.autoDispatch(s._id)
    const after = await Shipment.findById(s._id).lean()
    expect(after.dispatch.suggested_rider_id.toString()).toBe(near._id.toString())
    expect(await DeliveryAssignment.countDocuments()).toBe(0)
  })

  it('does nothing while off, and never dispatches unpaid P2P bookings', async () => {
    const s = await parcel()
    expect((await dispatch.autoDispatch(s._id)).skipped).toBe('off')
    await setMode('on')
    await parcel({ type: 'p2p', payment_status: 'unpaid' })
    expect(await dispatch.sweepUndispatched()).toBe(1) // only the paid agency parcel
    expect(await DeliveryAssignment.countDocuments({ shipment_id: s._id })).toBe(1)
  })

  it('moves to the next rider on reject and on timeout, never re-offering the same rider', async () => {
    await setMode('on')
    const s = await parcel(longSearch())
    const first = await dispatch.autoDispatch(s._id)
    await request(app).post(`/api/v1/riders/me/offers/${first.assignment_id}/reject`).set(authHeader(signToken(near))).send({ reason: 'Flat tyre' }).expect(200)
    const second = await DeliveryAssignment.findOne({ shipment_id: s._id, active: true })
    expect(second.rider_id.toString()).not.toBe(near._id.toString())

    await DeliveryAssignment.updateOne({ _id: second._id }, { $set: { expires_at: new Date(Date.now() - 1000) } })
    await dispatch.expireDueOffers()
    expect((await DeliveryAssignment.findById(second._id)).status).toBe('expired')
    const third = await DeliveryAssignment.findOne({ shipment_id: s._id, active: true })
    expect([near._id, second.rider_id].map(String)).not.toContain(third.rider_id.toString())
  })
})

describe('Manual assignment and the one-rider rule', () => {
  it('lets two simultaneous offers through only once', async () => {
    const s = await parcel()
    const [a, b] = await Promise.all([
      dispatch.manualOffer({ shipmentId: s._id, agencyId: firm._id, riderProfileId: (await RiderProfile.findOne({ user_id: near._id }))._id, actorId: owner._id }).then(() => 'ok', (e) => e.status),
      dispatch.manualOffer({ shipmentId: s._id, agencyId: firm._id, riderProfileId: (await RiderProfile.findOne({ user_id: far._id }))._id, actorId: owner._id }).then(() => 'ok', (e) => e.status),
    ])
    expect([a, b].sort()).toEqual([409, 'ok'])
    expect(await DeliveryAssignment.countDocuments({ shipment_id: s._id, active: true })).toBe(1)
  })

  it('cannot offer another agency’s rider, and lists ranked riders for the agency', async () => {
    const s = await parcel()
    const outsiderProfile = await RiderProfile.findOne({ user_id: outsider._id })
    const bad = await request(app).post(`/api/v1/logistics/shipments/${s._id}/assign`).set(authHeader(signToken(owner))).send({ rider_id: outsiderProfile._id })
    expect(bad.status).toBe(404)
    const view = await request(app).get(`/api/v1/logistics/shipments/${s._id}/assignment`).set(authHeader(signToken(owner)))
    expect(view.body.data.riders[0]).toMatchObject({ name: 'Near Rider', rank: 1, eligible: true })
    expect(view.body.data.riders.map((r) => r.name)).not.toContain('Other Agency Rider')
  })
})

describe('Rider delivery steps', () => {
  it('accept → pickup → delivered with cash collected, then the rider is free again', async () => {
    const s = await parcel({ payment_status: 'unpaid', agency_package: { payer: 'recipient', payment_arrangement: 'pay_on_delivery', amount_due_on_delivery: 1500, fee_source: 'district' } })
    const profile = await RiderProfile.findOne({ user_id: near._id })
    const offered = await request(app).post(`/api/v1/logistics/shipments/${s._id}/assign`).set(authHeader(signToken(owner))).send({ rider_id: profile._id })
    expect(offered.status).toBe(201)
    const auth = authHeader(signToken(near))

    const mine = await request(app).get('/api/v1/riders/me/deliveries').set(auth)
    expect(mine.body.data.offers[0].shipment).toMatchObject({ tracking_code: s.tracking_code, cash_to_collect: 1500 })

    await request(app).post(`/api/v1/riders/me/offers/${offered.body.data.assignment._id}/accept`).set(auth).expect(200)
    let after = await Shipment.findById(s._id).lean()
    expect(after).toMatchObject({ status: 'assigned' })
    expect(after.rider_id.toString()).toBe(near._id.toString())
    expect((await RiderProfile.findOne({ user_id: near._id })).availability).toBe('busy')

    // A rider cannot cancel, and another rider cannot touch this delivery.
    expect((await request(app).post(`/api/v1/riders/me/deliveries/${s._id}/status`).set(auth).send({ status: 'cancelled' })).status).toBe(400)
    expect((await request(app).post(`/api/v1/riders/me/deliveries/${s._id}/status`).set(authHeader(signToken(far))).send({ status: 'picked_up' })).status).toBe(403)

    await request(app).post(`/api/v1/riders/me/deliveries/${s._id}/status`).set(auth).send({ status: 'picked_up', note: 'Collected' }).expect(200)
    await request(app).post(`/api/v1/riders/me/deliveries/${s._id}/status`).set(auth).send({ status: 'delivered', note: 'Handed to Jean', cash_collected: 1500 }).expect(200)

    after = await Shipment.findById(s._id).lean()
    expect(after).toMatchObject({ status: 'delivered', payment_status: 'paid', agency_package: { collected_amount: 1500 } })
    expect(after.agency_package.collected_by.toString()).toBe(near._id.toString())
    const done = await waitFor(async () => { const a = await DeliveryAssignment.findOne({ shipment_id: s._id, status: 'completed' }); return a })
    expect(done.active).toBe(false)
    expect((await waitFor(async () => { const p = await RiderProfile.findOne({ user_id: near._id }); return p.availability === 'online' && p }))?.availability).toBe('online')
  })
})

describe('Proximity from live positions', () => {
  const LogisticZone = require('../../models/LogisticZone.model')
  const report = (user, body) => request(app).post('/api/v1/riders/me/location').set(authHeader(signToken(user))).send(body)

  it('without a pickup pin, ranks riders by distance to the pickup quartier centre', async () => {
    await LogisticZone.create({ name: 'Akwa', type: 'quartier', level: 3, centroid: { type: 'Point', coordinates: [9.6966, 4.0483] } })
    const s = await parcel({ pickup_address: { quartier: 'akwa', city: 'Douala' } })
    const [first] = await dispatch.rankRiders(s.toObject())
    expect(first.profile.user_id._id.toString()).toBe(near._id.toString())
    expect(first.reason).toMatch(/^~0\.\d km from pickup \(quartier centre\)$/)
  })

  it('online riders report their position while auto dispatch is on, and going offline forgets it', async () => {
    const fresh = await rider(firm, 'Fresh Rider')
    expect((await report(fresh, { lat: 4.05, lng: 9.70 })).status).toBe(403) // dispatch off, live tracking off
    await setMode('on')
    expect((await report(fresh, { lat: 4.05, lng: 9.70 })).body.data.stored).toBe(true)
    expect((await RiderProfile.findOne({ user_id: fresh._id }).lean()).last_location.lat).toBe(4.05)

    await request(app).patch('/api/v1/riders/me/availability').set(authHeader(signToken(fresh))).send({ availability: 'offline' })
    expect((await RiderProfile.findOne({ user_id: fresh._id }).lean()).last_location).toBeUndefined()
    expect((await report(fresh, { lat: 4.05, lng: 9.70 })).status).toBe(409) // offline and no delivery
  })

  it('a rider coming online picks up a waiting delivery straight away', async () => {
    await setMode('on')
    await RiderProfile.updateMany({}, { $set: { availability: 'offline' } })
    const s = await parcel(longSearch())
    await request(app).patch('/api/v1/riders/me/availability').set(authHeader(signToken(far))).send({ availability: 'online' })
    const offered = await waitFor(() => DeliveryAssignment.findOne({ shipment_id: s._id, status: 'offered' }).lean())
    expect(offered.rider_id.toString()).toBe(far._id.toString())
  })
})

describe('Rider map', () => {
  it('shows the rider, the stops of the delivery they accepted, and refuses non-riders', async () => {
    const s = await parcel({ delivery_address: { quartier: 'Bonamoussadi', city: 'Douala', location: { lat: 4.0946, lng: 9.7427 } } })
    const profile = await RiderProfile.findOne({ user_id: near._id })
    const offered = await request(app).post(`/api/v1/logistics/shipments/${s._id}/assign`).set(authHeader(signToken(owner))).send({ rider_id: profile._id })
    const auth = authHeader(signToken(near))
    await request(app).post(`/api/v1/riders/me/offers/${offered.body.data.assignment._id}/accept`).set(auth).expect(200)

    const res = await request(app).get('/api/v1/riders/me/map').set(auth)
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ availability: 'busy', vehicle_type: 'motorcycle', me: { lat: 4.049, lng: 9.697 } })
    expect(res.body.data.jobs).toHaveLength(1)
    expect(res.body.data.jobs[0]).toMatchObject({ tracking_code: s.tracking_code, status: 'assigned', pickup: { lat: 4.0483, lng: 9.6966, approx: false }, dropoff: { lat: 4.0946, lng: 9.7427, quartier: 'Bonamoussadi' } })

    const stranger = await createUser()
    expect((await request(app).get('/api/v1/riders/me/map').set(authHeader(signToken(stranger)))).status).toBe(403)
  })
})

describe('Several deliveries per rider', () => {
  const take = async (rider, s) => {
    const profile = await RiderProfile.findOne({ user_id: rider._id })
    const o = await request(app).post(`/api/v1/logistics/shipments/${s._id}/assign`).set(authHeader(signToken(owner))).send({ rider_id: profile._id })
    expect(o.status).toBe(201)
    await request(app).post(`/api/v1/riders/me/offers/${o.body.data.assignment._id}/accept`).set(authHeader(signToken(rider))).expect(200)
  }

  it('a rider on a delivery still gets offers, free riders first, up to the agency limit', async () => {
    await setMode('on')
    await RiderProfile.updateMany({ user_id: { $in: [far._id, cyclist._id] } }, { $set: { availability: 'offline' } })
    await take(near, await parcel())
    expect((await RiderProfile.findOne({ user_id: near._id })).availability).toBe('busy')

    // Near is busy but still the only one online: they get the next offer.
    const r = await dispatch.autoDispatch((await parcel())._id)
    expect(r.offered.toString()).toBe(near._id.toString())
    // A free rider comes online: they are preferred over the busy one, even farther away.
    await RiderProfile.updateOne({ user_id: far._id }, { $set: { availability: 'online' } })
    expect((await dispatch.autoDispatch((await parcel(longSearch()))._id)).offered.toString()).toBe(far._id.toString())

    // Limit of 2: near holds 1 accepted + 1 offer, so no more for near.
    await LogisticsCompany.updateOne({ _id: firm._id }, { $set: { max_active_per_rider: 2 } })
    await RiderProfile.updateOne({ user_id: far._id }, { $set: { availability: 'offline' } })
    expect((await dispatch.autoDispatch((await parcel())._id)).reason).toBe('no_eligible_rider')
  })

  it('accepts two deliveries, stays busy until both are done', async () => {
    const [a, b] = [await parcel(), await parcel()]
    await take(near, a)
    await take(near, b)
    const auth = authHeader(signToken(near))
    const mine = await request(app).get('/api/v1/riders/me/deliveries').set(auth)
    expect(mine.body.data.active).toHaveLength(2)
    for (const st of ['picked_up', 'out_for_delivery']) await request(app).post(`/api/v1/riders/me/deliveries/${a._id}/status`).set(auth).send({ status: st }).expect(200)
    await request(app).post(`/api/v1/riders/me/deliveries/${a._id}/status`).set(auth).send({ status: 'delivered', note: 'Handed over', receiver_name: 'Jean' }).expect(200)
    await waitFor(async () => (await DeliveryAssignment.findOne({ shipment_id: a._id })).status === 'completed')
    expect((await RiderProfile.findOne({ user_id: near._id })).availability).toBe('busy') // b is still on
  })

  it('lists deliveries waiting in the agency and lets a rider take one, even if offered to someone else', async () => {
    const waiting = await parcel()
    const offeredToFar = await parcel()
    const farProfile = await RiderProfile.findOne({ user_id: far._id })
    await request(app).post(`/api/v1/logistics/shipments/${offeredToFar._id}/assign`).set(authHeader(signToken(owner))).send({ rider_id: farProfile._id }).expect(201)
    await parcel({ type: 'p2p', payment_status: 'pending' }) // unpaid P2P: never listed

    const auth = authHeader(signToken(near))
    const open = await request(app).get('/api/v1/riders/me/open').set(auth)
    const codes = open.body.data.deliveries.map((d) => d.tracking_code)
    expect(codes).toEqual(expect.arrayContaining([waiting.tracking_code, offeredToFar.tracking_code]))
    expect(codes).toHaveLength(2)
    const other = open.body.data.deliveries.find((d) => d.tracking_code === offeredToFar.tracking_code)
    expect(other).toMatchObject({ offered_to_other: true, distance_km: expect.any(Number) })
    expect(JSON.stringify(open.body.data)).not.toContain('699987654') // no contacts before taking it

    await request(app).post(`/api/v1/riders/me/open/${offeredToFar._id}/claim`).set(auth).expect(200)
    const s = await Shipment.findById(offeredToFar._id).lean()
    expect(s).toMatchObject({ status: 'assigned' })
    expect(s.rider_id.toString()).toBe(near._id.toString())
    expect(await DeliveryAssignment.findOne({ shipment_id: s._id, rider_id: far._id }).lean()).toMatchObject({ status: 'cancelled', active: false })
    // Too late for anyone else.
    expect((await request(app).post(`/api/v1/riders/me/open/${offeredToFar._id}/claim`).set(authHeader(signToken(far)))).status).toBe(409)
  })

  it('lets the agency set the limit (1 to 10)', async () => {
    const auth = authHeader(signToken(owner))
    expect((await request(app).get('/api/v1/logistics/rider-rules').set(auth)).body.data.max_active_per_rider).toBe(3)
    expect((await request(app).patch('/api/v1/logistics/rider-rules').set(auth).send({ max_active_per_rider: 0 })).status).toBe(400)
    expect((await request(app).patch('/api/v1/logistics/rider-rules').set(auth).send({ max_active_per_rider: 4 })).body.data.max_active_per_rider).toBe(4)
  })
})

describe('Delivery readiness', () => {
  it('keeps unpaid and future pickups out of automatic offers and open deliveries', async () => {
    await setMode('on')
    const pending = await parcel({ type: 'p2p', payment_status: 'pending' })
    const scheduled = await parcel({ type: 'p2p', scheduled_pickup: new Date(Date.now() + 60000) })
    for (const s of [pending, scheduled]) {
      expect(await dispatch.autoDispatch(s._id)).toEqual({ skipped: 'not_ready' })
    }
    expect(await dispatch.sweepUndispatched()).toBe(0)
    expect(await DeliveryAssignment.countDocuments()).toBe(0)
    await Shipment.updateOne({ _id: scheduled._id }, { scheduled_pickup: new Date(Date.now()-1000) })
    expect(await dispatch.sweepUndispatched()).toBe(1)
    expect(await DeliveryAssignment.countDocuments({ shipment_id: scheduled._id })).toBe(1)
  })
})

it('rejects wallet and cash before creating a delivery or contacting a payment provider', async () => {
  const customer = await createUser()
  for (const payment_method of ['wallet', 'cash', 'pay_on_delivery']) {
    const res = await request(app).post('/api/v1/p2p/book').set(authHeader(signToken(customer))).send({ payment_method })
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(/Mobile Money/)
  }
  expect(await Shipment.countDocuments()).toBe(0)
})

it('protects pickup and only accepts the next handoff on a multi-stop delivery', async () => {
  const s = await parcel({type:'p2p',status:'assigned',booked_by:owner._id,require_pickup_pin:true,pickup_pin:'284511',
    extra_stops:[{contact:'One',quartier:'First'},{contact:'Two',quartier:'Second'}]})
  const profile = await RiderProfile.findOne({user_id:near._id})
  const auth = authHeader(signToken(near))
  const offered = await request(app).post('/api/v1/logistics/shipments/'+s._id+'/assign').set(authHeader(signToken(owner))).send({rider_id:profile._id}).expect(201)
  await request(app).post('/api/v1/riders/me/offers/'+offered.body.data.assignment._id+'/accept').set(auth).expect(200)
  const track = '/api/v1/p2p/track/'+s.tracking_code
  const publicView = await request(app).get(track).expect(200)
  expect(publicView.body.data.shipment.pickup_pin).toBeUndefined()
  expect(publicView.body.data.shipment.extra_stops).toBeUndefined()
  const mine = await request(app).get(track).set(authHeader(signToken(owner))).expect(200)
  expect(mine.body.data.shipment.pickup_pin).toBe('284511')
  const step = body => request(app).post('/api/v1/riders/me/deliveries/'+s._id+'/status').set(auth).send(body)
  await step({status:'in_transit'}).expect(400)
  await step({status:'picked_up',pickup_pin:'111111'}).expect(400)
  await step({status:'picked_up',pickup_pin:'284511'}).expect(200)
  await step({status:'delivered',note:'Received'}).expect(409)
  const confirm = i => step({status:'stop_completed',stop_id:String(s.extra_stops[i]._id)})
  await confirm(1).expect(409)
  await confirm(0).expect(200)
  await confirm(0).expect(409)
  await confirm(1).expect(200)
  expect((await Shipment.findById(s._id)).extra_stops.every(x=>x.completed_at)).toBe(true)
})

it('sums every leg and only lists couriers covering the whole journey',async () => {
  const {quoteTrip,normalizeStops} = require('../../services/deliveryStops')
  expect(normalizeStops([{}, {}, {}])).toBeNull()
  const trip = {pickup_zone_id:'A',dropoff_zone_id:'C'}
  const quote = async leg => ({coverage:true,quotes:[{provider_id:'all',price:leg.pickup_zone_id==='A'?500:700,platform_fee:50,base_price:450},{provider_id:leg.pickup_zone_id,price:100}]})
  const result = await quoteTrip(quote,trip,[{zone_id:'B'}])
  expect(result.quotes).toHaveLength(1)
  expect(result.quotes[0]).toMatchObject({provider_id:'all',price:1200,platform_fee:100})
})
