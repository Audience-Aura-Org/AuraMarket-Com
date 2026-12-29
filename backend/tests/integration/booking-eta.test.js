'use strict'
/**
 * The delivery time shown when booking comes from the trip itself: the road distance
 * pickup → drop-off, plus how far the agency's nearest online rider is from the pickup
 * (from the rider's live position), not from the agency's historical average.
 */
const { faker } = require('@faker-js/faker')
const { createUser, createLogisticsUser } = require('../factories')
const LogisticsCompany = require('../../models/LogisticsCompany.model')
const LogisticZone = require('../../models/LogisticZone.model')
const PlatformSettings = require('../../models/PlatformSettings.model')
const RiderProfile = require('../../models/RiderProfile.model')
const routing = require('../../services/routing.service')
const { getQuotes, getQuoteForProvider } = require('../../services/p2p.service')
const { bookingMinutes, CITY_KMH } = require('../../services/arrival.service')

const AKWA = { lat: 4.0483, lng: 9.6966 }
const BONAMOUSSADI = { lat: 4.0946, lng: 9.7427 }

let firm, akwa, bonamoussadi
beforeEach(async () => {
  vi.spyOn(routing, 'roadDistanceKm').mockResolvedValue({ km: 11, approx: false })
  const owner = await createLogisticsUser()
  const douala = await LogisticZone.create({ name: 'Douala', type: 'city', level: 0 })
  const q = (name) => LogisticZone.create({ name, type: 'quartier', level: 1, parent_id: douala._id, ancestors: [douala._id] })
  akwa = await q('Akwa'); bonamoussadi = await q('Bonamoussadi')
  firm = await LogisticsCompany.create({ user_id: owner._id, company_name: 'FastShip', contact_email: faker.internet.email().toLowerCase(), contact_phone: '+237600000099',
    service_regions: ['Douala'], vehicle_types: ['motorcycle'], is_verified: true, avg_delivery_minutes: 600,
    quartier_prices: [{ quartier: 'Bonamoussadi', price: 1500, zone_id: bonamoussadi._id }] })
  await PlatformSettings.create([{ commission_rate: 0, commission_type: 'percentage', p2p_enabled: true, p2p_logistics_provider_ids: [firm._id] }])
})
afterEach(() => vi.restoreAllMocks())

const trip = { pickup_location: AKWA, dropoff_location: BONAMOUSSADI }
const road = Math.round((11 / CITY_KMH) * 60)

it('uses the road distance and a standard pickup allowance when no rider position is known', async () => {
  const r = await bookingMinutes({ agencyId: firm._id, ...trip })
  expect(r.basis).toBe('distance')
  expect(r.minutes).toBe(25 + road + 5) // find a rider + reach pickup, the ride, handing over
})

it('uses the nearest online rider’s live position to the pickup', async () => {
  const rider = await createUser()
  await RiderProfile.create({ user_id: rider._id, agency_id: firm._id, status: 'active', availability: 'online', vehicle_type: 'motorcycle',
    availability_changed_at: new Date(), last_location: { lat: 4.0490, lng: 9.6970, at: new Date() } })
  const r = await bookingMinutes({ agencyId: firm._id, ...trip })
  expect(r.basis).toBe('rider')
  expect(r.minutes).toBeLessThan(25 + road + 5)
})

it('shows the trip-based time on every courier quote instead of the agency’s average', async () => {
  const { quotes } = await getQuotes({ pickup_zone_id: akwa._id, dropoff_zone_id: bonamoussadi._id, weight_tier: 'light', ...trip })
  expect(quotes[0].estimated_delivery_minutes).toBe(25 + road + 5)
  expect(quotes[0].eta_basis).toBe('distance')
  const one = await getQuoteForProvider({ provider_id: firm._id, pickup_zone_id: akwa._id, dropoff_zone_id: bonamoussadi._id, weight_tier: 'light', ...trip })
  expect(one.estimated_delivery_minutes).toBe(25 + road + 5)
})
