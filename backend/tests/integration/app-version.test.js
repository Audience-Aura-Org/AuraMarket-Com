'use strict'
/**
 * Android app updates: the version check and recording each phone's app version.
 */
const request = require('supertest')
const { buildApp } = require('../setup/app')
const { createUser } = require('../factories')
const { signToken, authHeader } = require('../helpers/auth')
const PushSubscription = require('../../models/PushSubscription.model')

let app
beforeAll(() => { app = buildApp() })
const saved = {}
beforeEach(() => { for (const k of ['APP_LATEST_VERSION', 'APP_MIN_VERSION']) saved[k] = process.env[k]; process.env.APP_LATEST_VERSION = '1.7.1'; delete process.env.APP_MIN_VERSION })
afterEach(() => { for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v) })

describe('GET /app/version', () => {
  it('offers an update to older versions and forces it below the minimum', async () => {
    const old = await request(app).get('/api/v1/app/version').query({ v: '1.6.1' })
    expect(old.body.data).toMatchObject({ latest: '1.7.1', update_available: true, update_required: false, download_url: 'https://auradime.com/downloads/Auradime.apk' })
    expect((await request(app).get('/api/v1/app/version').query({ v: '1.7.1' })).body.data.update_available).toBe(false)
    expect((await request(app).get('/api/v1/app/version').query({ v: '1.10.0' })).body.data.update_available).toBe(false) // numeric, not string, comparison
    process.env.APP_MIN_VERSION = '1.7.0'
    expect((await request(app).get('/api/v1/app/version').query({ v: '1.6.1' })).body.data.update_required).toBe(true)
  })
})

describe('Android push token', () => {
  it('records the app version, and none for old apps', async () => {
    const u = await createUser()
    await request(app).post('/api/v1/push/native-token').set(authHeader(signToken(u))).send({ token: 'tok-new', platform: 'android', app_version: '1.7.1' })
    await request(app).post('/api/v1/push/native-token').set(authHeader(signToken(u))).send({ token: 'tok-old', platform: 'android' })
    await request(app).post('/api/v1/push/native-token').set(authHeader(signToken(u))).send({ token: 'tok-bad', platform: 'android', app_version: '<script>' })
    const rows = Object.fromEntries((await PushSubscription.find({ user_id: u._id }).lean()).map((r) => [r.fcm_token, r.app_version]))
    expect(rows).toEqual({ 'tok-new': '1.7.1', 'tok-old': null, 'tok-bad': null })
  })

  it('saves iPhone app tokens as iOS and refuses unknown platforms', async () => {
    const u = await createUser({ email: 'ios-push@test.cm' })
    const ok = await request(app).post('/api/v1/push/native-token').set(authHeader(signToken(u))).send({ token: 'ios-tok', platform: 'ios', app_version: '1.7.2' })
    expect(ok.status).toBe(200)
    const row = await PushSubscription.findOne({ fcm_token: 'ios-tok' }).lean()
    expect(row).toMatchObject({ channel: 'ios', device_type: 'ios', app_version: '1.7.2' })
    const bad = await request(app).post('/api/v1/push/native-token').set(authHeader(signToken(u))).send({ token: 'x', platform: 'windows' })
    expect(bad.status).toBe(400)
  })
})

describe('Admin overrides', () => {
  const { createAdmin } = require('../factories')
  const fees = require('../../utils/mobileMoneyFees')
  const runtime = require('../../utils/runtimeSettings')
  // The env default must not leak in from a local .env: start from no fixed fee.
  let envFixed
  beforeEach(() => { envFixed = process.env.MOMO_FEE_FIXED_XAF; delete process.env.MOMO_FEE_FIXED_XAF })
  afterEach(() => { runtime.apply({}); if (envFixed === undefined) delete process.env.MOMO_FEE_FIXED_XAF; else process.env.MOMO_FEE_FIXED_XAF = envFixed })

  it('sets the fixed mobile money fee and app versions from admin settings, and clears back to env', async () => {
    const admin = await createAdmin()
    const auth = authHeader(signToken(admin))
    const before = fees.applyMobileMoneyCollectionFee(10000, 'pawapay', 'XAF', { provider: 'MTN_MOMO_CMR' }).grossAmount
    const r = await request(app).patch('/api/v1/admin/settings').set(auth).send({ momo_fixed_fee_xaf: 50, app_latest_version: '1.8.0', app_min_version: '1.7.0' })
    expect(r.status).toBe(200)
    expect(fees.applyMobileMoneyCollectionFee(10000, 'pawapay', 'XAF', { provider: 'MTN_MOMO_CMR' }).grossAmount).toBe(before + 51) // 50 grossed up for the 1.75% cut
    const v = await request(app).get('/api/v1/app/version').query({ v: '1.6.1' })
    expect(v.body.data).toMatchObject({ latest: '1.8.0', minimum: '1.7.0', update_required: true })

    expect((await request(app).patch('/api/v1/admin/settings').set(auth).send({ app_latest_version: 'latest' })).status).toBe(400)
    expect((await request(app).patch('/api/v1/admin/settings').set(auth).send({ momo_fixed_fee_xaf: -5 })).status).toBe(400)

    await request(app).patch('/api/v1/admin/settings').set(auth).send({ momo_fixed_fee_xaf: '', app_latest_version: '', app_min_version: '' })
    expect((await request(app).get('/api/v1/app/version').query({ v: '1.6.1' })).body.data).toMatchObject({ latest: '1.7.1', minimum: null })
    expect(fees.applyMobileMoneyCollectionFee(10000, 'pawapay', 'XAF', { provider: 'MTN_MOMO_CMR' }).grossAmount).toBe(before)
  })
})
