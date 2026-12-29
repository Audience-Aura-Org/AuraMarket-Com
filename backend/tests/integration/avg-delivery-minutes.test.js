'use strict'
/**
 * The agency's usual delivery time must come from real trips: an old delivery that was
 * touched weeks later must not turn a 45-minute agency into a 19-day one.
 */
const { faker } = require('@faker-js/faker')
const { createLogisticsUser } = require('../factories')
const LogisticsCompany = require('../../models/LogisticsCompany.model')
const LogisticZone = require('../../models/LogisticZone.model')
const PlatformSettings = require('../../models/PlatformSettings.model')
const Shipment = require('../../models/Shipment.model')
const { runAvgDeliveryMinutesUpdate } = require('../../services/avgDeliveryMinutes.service')
const { getQuoteForProvider } = require('../../services/p2p.service')

let firm
beforeEach(async () => {
  const owner = await createLogisticsUser()
  firm = await LogisticsCompany.create({ user_id: owner._id, company_name: 'FastShip', contact_email: faker.internet.email().toLowerCase(),
    contact_phone: '+237600000099', service_regions: ['Douala'], vehicle_types: ['motorcycle'], is_verified: true })
})

const delivered = (minutes, i) => {
  const createdAt = new Date(Date.now() - 30 * 864e5 + i * 3600e3)
  return { type: 'p2p', status: 'delivered', logistics_id: firm._id, tracking_code: `AURA-AVG${i}`, price: 1500,
    createdAt, updatedAt: new Date(createdAt.getTime() + minutes * 60e3) }
}

it('ignores deliveries that took more than three days when averaging', async () => {
  await Shipment.collection.insertMany([delivered(40, 1), delivered(45, 2), delivered(50, 3), delivered(20 * 24 * 60, 4)])
  await runAvgDeliveryMinutesUpdate()
  expect((await LogisticsCompany.findById(firm._id).lean()).avg_delivery_minutes).toBe(45)
})

it('does not quote an implausible usual delivery time already stored', async () => {
  const douala = await LogisticZone.create({ name: 'Douala', type: 'city', level: 0 })
  const akwa = await LogisticZone.create({ name: 'Akwa', type: 'quartier', level: 1, parent_id: douala._id, ancestors: [douala._id] })
  await LogisticsCompany.updateOne({ _id: firm._id }, { $set: { avg_delivery_minutes: 27441, quartier_prices: [{ quartier: 'Akwa', price: 1500, zone_id: akwa._id }] } })
  await PlatformSettings.create([{ commission_rate: 0, commission_type: 'percentage', p2p_enabled: true, p2p_logistics_provider_ids: [firm._id] }])
  const q = await getQuoteForProvider({ provider_id: firm._id, pickup_zone_id: akwa._id, dropoff_zone_id: akwa._id, weight_tier: 'light' })
  expect(q.coverage).toBe(true)
  expect(q.estimated_delivery_minutes).toBeNull()
})
