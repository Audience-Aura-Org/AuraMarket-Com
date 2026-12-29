'use strict'
/**
 * A P2P booking reaches its agency only once it is paid (or booked as cash on delivery).
 * While it waits for Mobile Money it is invisible to the agency and cannot be confirmed by hand.
 */
const request = require('supertest')
const { faker } = require('@faker-js/faker')
const { buildApp } = require('../setup/app')
const { createLogisticsUser } = require('../factories')
const { signToken, authHeader } = require('../helpers/auth')

const LogisticsCompany = require('../../models/LogisticsCompany.model')
const PlatformSettings = require('../../models/PlatformSettings.model')
const Shipment = require('../../models/Shipment.model')

let app
beforeAll(() => { app = buildApp() })

let owner, firm, unpaid, paid
beforeEach(async () => {
  await PlatformSettings.create([{ commission_rate: 0, commission_type: 'percentage' }])
  owner = await createLogisticsUser()
  firm = await LogisticsCompany.create({ user_id: owner._id, company_name: 'FastShip', contact_email: faker.internet.email().toLowerCase(),
    contact_phone: '+237600000099', service_regions: ['Douala'], vehicle_types: ['motorcycle'], is_verified: true })
  const base = { type: 'p2p', logistics_id: firm._id, price: 1549, delivery_address: { city: 'Douala', quartier: 'Akwa' } }
  unpaid = await Shipment.create({ ...base, tracking_code: 'AURA-UNPAID01', status: 'pending', payment_status: 'pending' })
  paid = await Shipment.create({ ...base, tracking_code: 'AURA-PAID0001', status: 'assigned', payment_status: 'paid' })
})

const as = () => authHeader(signToken(owner))

describe('P2P payment gate for agencies', () => {
  it('leaves a booking that is waiting for payment out of the agency list and counts', async () => {
    const res = await request(app).get('/api/v1/logistics/shipments/firm').set(as())
    expect(res.status).toBe(200)
    const codes = JSON.stringify(res.body.data)
    expect(codes).toContain('AURA-PAID0001')
    expect(codes).not.toContain('AURA-UNPAID01')
  })

  it('does not open a booking that is waiting for payment', async () => {
    expect((await request(app).get(`/api/v1/logistics/shipments/${unpaid._id}`).set(as())).status).toBe(404)
    expect((await request(app).get(`/api/v1/logistics/shipments/${paid._id}`).set(as())).status).toBe(200)
  })

  it('refuses to confirm a booking by hand before it is paid', async () => {
    const res = await request(app).patch(`/api/v1/logistics/shipments/${unpaid._id}/status`).set(as()).send({ status: 'assigned' })
    expect(res.status).toBe(409)
    expect(res.body.message).toMatch(/payment/i)
    expect((await Shipment.findById(unpaid._id)).status).toBe('pending')
  })
})
