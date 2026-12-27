'use strict'
/**
 * Dispatch reliability: the rider search widens in rings around the pickup, and
 * an accepted rider whose phone goes silent before pickup loses the delivery.
 */
const crypto = require('crypto')
const mongoose = require('mongoose')
const request = require('supertest')
const { buildApp } = require('../setup/app')
const { signToken, authHeader } = require('../helpers/auth')
const { faker } = require('@faker-js/faker')
const { createUser, createLogisticsUser } = require('../factories')

const LogisticsCompany = require('../../models/LogisticsCompany.model')
const PlatformSettings = require('../../models/PlatformSettings.model')
const Shipment = require('../../models/Shipment.model')
const RiderProfile = require('../../models/RiderProfile.model')
const DeliveryAssignment = require('../../models/DeliveryAssignment.model')
const dispatch = require('../../services/riderDispatch.service')

let app
beforeAll(async () => { app = buildApp(); await DeliveryAssignment.init() })

let firm, near, far, cyclist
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

beforeEach(async () => {
  await PlatformSettings.create([{ commission_rate: 0, commission_type: 'percentage', features: { rider_accounts: true, auto_rider_dispatch: 'off' } }])
  const owner = await createLogisticsUser()
  firm = await LogisticsCompany.create({ user_id: owner._id, company_name: 'FastShip', contact_email: faker.internet.email().toLowerCase(), contact_phone: '+237600000099', service_regions: ['Douala'], vehicle_types: ['motorcycle'] })
  near = await rider(firm, 'Near Rider', { at: { lat: 4.0490, lng: 9.6970 } }) // ~0.1 km from pickup
  far = await rider(firm, 'Far Rider', { at: { lat: 4.0946, lng: 9.7427 } })   // ~7 km
  cyclist = await rider(firm, 'Cyclist', { vehicle: 'bicycle' })                 // no location
})

describe('Widening search', () => {
  it('does not offer a rider 7 km away while the search is inside 3 km', async () => {
    await setMode('on'); await RiderProfile.deleteOne({ user_id: near._id })
    const s = await parcel()
    const r = await dispatch.autoDispatch(s._id)
    expect(r).toMatchObject({ assigned: false, reason: 'widening_search', radius_km: 3 })
    expect((await Shipment.findById(s._id)).dispatch.search_started_at).toBeInstanceOf(Date)
  })

  it('offers the far rider once the rings reach 10 km', async () => {
    await setMode('on'); await RiderProfile.deleteOne({ user_id: near._id })
    const s = await parcel({ dispatch: { search_started_at: new Date(Date.now() - 125_000) } })
    expect((await dispatch.autoDispatch(s._id)).offered.toString()).toBe(far._id.toString())
  })

  it('keeps the first search start on later sweeps', async () => {
    await setMode('on'); await RiderProfile.deleteOne({ user_id: near._id })
    const s = await parcel(); await dispatch.autoDispatch(s._id)
    const first = (await Shipment.findById(s._id)).dispatch.search_started_at
    await dispatch.autoDispatch(s._id)
    expect((await Shipment.findById(s._id)).dispatch.search_started_at.getTime()).toBe(first.getTime())
  })

  it('does not alert the agency until the search is unlimited', async () => {
    await setMode('on'); await RiderProfile.deleteOne({ user_id: near._id })
    const s = await parcel(); await dispatch.autoDispatch(s._id)
    expect((await Shipment.findById(s._id)).dispatch.unassigned_alerted_at).toBeUndefined()
  })

  it('only considers riders without a location once the search is unlimited', async () => {
    await setMode('on'); await RiderProfile.deleteMany({ user_id: { $in: [near._id, far._id] } })
    const s = await parcel()
    expect((await dispatch.autoDispatch(s._id)).reason).toBe('widening_search')
    await Shipment.updateOne({ _id: s._id }, { $set: { 'dispatch.search_started_at': new Date(Date.now() - 600_000) } })
    expect((await dispatch.autoDispatch(s._id)).offered.toString()).toBe(cyclist._id.toString())
  })

  it('starts the search clock at the scheduled pickup, not at booking', async () => {
    await setMode('on')
    const s = await parcel({ type: 'p2p', scheduled_pickup: new Date(Date.now() + 3 * 86400_000) })
    await dispatch.autoDispatch(s._id)
    expect((await Shipment.findById(s._id)).dispatch?.search_started_at).toBeUndefined()
  })

  it('applies no ring when the pickup has no coordinates', async () => {
    await setMode('on'); await RiderProfile.deleteOne({ user_id: near._id })
    const s = await parcel({ pickup_address: { quartier: 'Nowhere-Unknown', city: 'Douala' } })
    expect((await dispatch.autoDispatch(s._id)).offered).toBeTruthy()
  })
})

describe('Silent rider release', () => {
  const { releaseStalledRiders } = require('../../services/stalledRiderRelease.service')
  const min = (n) => new Date(Date.now() - n * 60_000)
  const accepted = async (riderUser, { acceptedAgo = 10, seenAgo = 10, status = 'assigned' } = {}) => {
    const s = await parcel({ status, rider_id: riderUser._id, rider_assigned_at: min(acceptedAgo) })
    const a = await DeliveryAssignment.create({ shipment_id: s._id, agency_id: firm._id, rider_id: riderUser._id, status: 'accepted', active: true,
      mode: 'auto', offered_at: min(acceptedAgo), responded_at: min(acceptedAgo), expires_at: min(acceptedAgo - 2) })
    await RiderProfile.updateOne({ user_id: riderUser._id }, { $set: { availability: 'busy', 'last_location.at': min(seenAgo) } })
    return { s, a }
  }

  it('warns first and does not release on the first pass', async () => {
    await setMode('on'); const { s, a } = await accepted(near)
    expect(await releaseStalledRiders()).toEqual({ warned: 1, released: 0 })
    expect((await DeliveryAssignment.findById(a._id)).stall_warned_at).toBeInstanceOf(Date)
    expect((await Shipment.findById(s._id)).rider_id.toString()).toBe(near._id.toString())
  })

  it('releases after the grace period and offers the next rider', async () => {
    await setMode('on'); const { s, a } = await accepted(near)
    const neighbour = await rider(firm, 'Neighbour', { at: { lat: 4.0486, lng: 9.6969 } }) // inside the first ring
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    await Shipment.updateOne({ _id: s._id }, { $set: { 'dispatch.search_started_at': min(10) } })
    expect((await releaseStalledRiders()).released).toBe(1)
    expect((await DeliveryAssignment.findOne({ shipment_id: s._id, active: true })).rider_id.toString()).toBe(neighbour._id.toString())
    const after = await DeliveryAssignment.findById(a._id)
    expect(after).toMatchObject({ status: 'cancelled', active: false, reject_reason: 'unreachable' })
    expect((await Shipment.findById(s._id)).rider_id).toBeNull()
    expect((await RiderProfile.findOne({ user_id: near._id })).availability).toBe('offline')
    const next = await DeliveryAssignment.findOne({ shipment_id: s._id, active: true })
    expect(next.rider_id.toString()).not.toBe(near._id.toString())
  })

  it('keeps the rider when a location fix arrived after the warning', async () => {
    await setMode('on'); const { a } = await accepted(near, { seenAgo: 1 })
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    expect((await releaseStalledRiders()).released).toBe(0)
    expect((await DeliveryAssignment.findById(a._id)).active).toBe(true)
  })

  it('never releases after pickup', async () => {
    await setMode('on'); const { a } = await accepted(near, { status: 'picked_up' })
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    expect(await releaseStalledRiders()).toEqual({ warned: 0, released: 0 })
  })

  it('leaves a just-accepted rider alone', async () => {
    await setMode('on'); await accepted(near, { acceptedAgo: 2, seenAgo: 10 })
    expect(await releaseStalledRiders()).toEqual({ warned: 0, released: 0 })
  })

  it('releases every delivery of a silent rider and sets them offline once', async () => {
    await setMode('on'); const one = await accepted(near); const two = await accepted(near)
    await DeliveryAssignment.updateMany({ _id: { $in: [one.a._id, two.a._id] } }, { $set: { stall_warned_at: min(4) } })
    expect((await releaseStalledRiders()).released).toBe(2)
    expect((await RiderProfile.findOne({ user_id: near._id })).availability).toBe('offline')
  })

  it('is a no-op when the agency cancelled the assignment in the meantime', async () => {
    await setMode('on'); const { a } = await accepted(near)
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4), active: false, status: 'cancelled' } })
    expect((await releaseStalledRiders()).released).toBe(0)
  })

  it('does not re-offer the same shipment to the released rider', async () => {
    await setMode('on'); const { s, a } = await accepted(near)
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    await RiderProfile.updateOne({ user_id: far._id }, { $set: { status: 'inactive' } })
    await releaseStalledRiders()
    await RiderProfile.updateOne({ user_id: near._id }, { $set: { availability: 'online', 'last_location.at': new Date() } })
    await dispatch.autoDispatch(s._id)
    expect(await DeliveryAssignment.exists({ shipment_id: s._id, rider_id: near._id, active: true })).toBeNull()
  })

  it('does nothing while automatic dispatch is off (hand-assigned riders keep their deliveries)', async () => {
    await setMode('off'); const { a } = await accepted(near)
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    expect(await releaseStalledRiders()).toEqual({ warned: 0, released: 0 })
    expect((await DeliveryAssignment.findById(a._id)).active).toBe(true)
  })

  it('a rider who opens the app is reachable even without moving', async () => {
    await setMode('on'); const { a } = await accepted(near)
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    await request(app).get('/api/v1/riders/me/deliveries').set(authHeader(signToken(near))).expect(200)
    expect((await DeliveryAssignment.findById(a._id)).stall_warned_at).toBeNull()
    expect(await releaseStalledRiders()).toEqual({ warned: 0, released: 0 })
  })

  it('a location report from the app clears the warning', async () => {
    await setMode('on'); const { a } = await accepted(near)
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    await request(app).post('/api/v1/riders/me/location').set(authHeader(signToken(near))).send({ lat: 4.0491, lng: 9.6971, accuracy_m: 10 }).expect(200)
    expect((await DeliveryAssignment.findById(a._id)).stall_warned_at).toBeNull()
    expect((await releaseStalledRiders()).released).toBe(0)
  })

  it('finds a silent rider even behind many deliveries that are already picked up', async () => {
    await setMode('on')
    const old = min(30)
    await DeliveryAssignment.insertMany(Array.from({ length: 120 }, () => ({ shipment_id: new mongoose.Types.ObjectId(), agency_id: firm._id, rider_id: far._id,
      status: 'accepted', active: true, mode: 'auto', offered_at: old, responded_at: old, expires_at: old })))
    await accepted(near)
    expect((await releaseStalledRiders()).warned).toBe(1)
  })

  it('restarts the nearby search after a handover', async () => {
    await setMode('on'); const { s, a } = await accepted(near)
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    await Shipment.updateOne({ _id: s._id }, { $set: { 'dispatch.search_started_at': min(30) } })
    await releaseStalledRiders()
    const started = (await Shipment.findById(s._id)).dispatch.search_started_at
    expect(Date.now() - started.getTime()).toBeLessThan(60_000)
  })

  it('a fresh location report clears the warning', async () => {
    const { clearStallWarnings } = require('../../services/stalledRiderRelease.service')
    await setMode('on'); const { a } = await accepted(near)
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    await clearStallWarnings(near._id)
    expect((await DeliveryAssignment.findById(a._id)).stall_warned_at).toBeNull()
  })
})
