'use strict'
/**
 * Dispatch reliability: the rider search widens in rings around the pickup, and
 * an accepted rider whose phone goes silent before pickup loses the delivery.
 */
const crypto = require('crypto')
const { faker } = require('@faker-js/faker')
const { createUser, createLogisticsUser } = require('../factories')

const LogisticsCompany = require('../../models/LogisticsCompany.model')
const PlatformSettings = require('../../models/PlatformSettings.model')
const Shipment = require('../../models/Shipment.model')
const RiderProfile = require('../../models/RiderProfile.model')
const DeliveryAssignment = require('../../models/DeliveryAssignment.model')
const dispatch = require('../../services/riderDispatch.service')

beforeAll(async () => { await DeliveryAssignment.init() })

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
