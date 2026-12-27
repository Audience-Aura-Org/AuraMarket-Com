'use strict'
const { ringRadiusKm } = require('../../services/dispatchRings')

const t0 = new Date('2026-12-27T10:00:00Z')
const at = (s) => new Date(t0.getTime() + s * 1000)

describe('ringRadiusKm', () => {
  afterEach(() => { delete process.env.DISPATCH_RINGS_KM; delete process.env.DISPATCH_RING_SECONDS })

  it('starts at the first ring', () => expect(ringRadiusKm(t0, at(0))).toBe(3))
  it('widens one ring per step', () => {
    expect(ringRadiusKm(t0, at(60))).toBe(6)
    expect(ringRadiusKm(t0, at(125))).toBe(10)
  })
  it('becomes unlimited after the last ring', () => expect(ringRadiusKm(t0, at(180))).toBe(Infinity))
  it('treats a missing start as the first ring', () => expect(ringRadiusKm(null, at(999))).toBe(3))
  it('reads env overrides', () => {
    process.env.DISPATCH_RINGS_KM = '2,4'
    process.env.DISPATCH_RING_SECONDS = '30'
    expect(ringRadiusKm(t0, at(31))).toBe(4)
    expect(ringRadiusKm(t0, at(61))).toBe(Infinity)
  })
  it('ignores a bad env value', () => {
    process.env.DISPATCH_RINGS_KM = 'abc'
    expect(ringRadiusKm(t0, at(0))).toBe(3)
  })
})
