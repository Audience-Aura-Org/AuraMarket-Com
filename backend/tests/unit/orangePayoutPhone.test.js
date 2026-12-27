'use strict'
const { supportedPawaPayoutPhone } = require('../../utils/withdrawalAutomation')

describe('PawaPay payout phone support', () => {
  afterEach(() => { delete process.env.PAWAPAY_ORANGE_ENABLED })

  it('accepts MTN numbers whether or not Orange is enabled', () => {
    expect(supportedPawaPayoutPhone('677123456')).toBe(true)
    expect(supportedPawaPayoutPhone('650123456')).toBe(true)
  })

  it('refuses Orange numbers while Orange is off', () => {
    for (const n of ['655123456', '699123456', '620123456']) expect(supportedPawaPayoutPhone(n)).toBe(false)
  })

  it('accepts every Orange prefix PawaPay deposits accept (655-659, 69x, 62x) once Orange is on', () => {
    process.env.PAWAPAY_ORANGE_ENABLED = 'true'
    for (const n of ['655123456', '659123456', '699123456', '620123456', '629123456', '+237 690 12 34 56']) {
      expect(supportedPawaPayoutPhone(n)).toBe(true)
    }
  })

  it('still refuses numbers that are neither MTN nor Orange', () => {
    process.env.PAWAPAY_ORANGE_ENABLED = 'true'
    for (const n of ['611123456', '640123456', '12345']) expect(supportedPawaPayoutPhone(n)).toBe(false)
  })
})
