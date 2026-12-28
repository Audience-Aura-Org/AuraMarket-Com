import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { checkPayoutNumber, localCmNumber, networkName } = require('../../utils/payoutNumber');
const { isAutoEligible } = require('../../utils/withdrawalAutomation');
const { classify } = require('../../services/financeCheck.service');

describe('wrong-number guard rails', () => {
  it('accepts real Cameroon MoMo numbers in any common format', () => {
    for (const n of ['677123456', '+237 677 12 34 56', '237677123456', '0677123456']) expect(localCmNumber(n)).toBe('677123456');
    expect(checkPayoutNumber({ phone: '+237677123456', confirmPhone: '677 12 34 56' })).toEqual({ ok: true, number: '677123456', confirmed: true });
    expect(networkName('699123456')).toBe('Orange Money');
    expect(networkName('677123456')).toBe('MTN Mobile Money');
  });

  it('rejects numbers that cannot be Mobile Money in Cameroon', () => {
    for (const n of ['12345', '777123456', '6771234567', '']) expect(checkPayoutNumber({ phone: n }).ok).toBe(false);
  });

  it('rejects a confirmation that does not match', () => {
    const r = checkPayoutNumber({ phone: '677123456', confirmPhone: '677123465' });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/do not match/);
  });

  it('without a confirmation (older app) the number is unconfirmed', () => {
    expect(checkPayoutNumber({ phone: '677123456' })).toEqual({ ok: true, number: '677123456', confirmed: false });
  });

  it('new or unconfirmed numbers are never paid automatically', () => {
    const policy = { enabled: true, epoch: 'e1', activated_at: new Date('2026-01-01') };
    const base = {
      auto_approval_epoch: 'e1', createdAt: new Date('2026-12-01'), status: 'pending', balance_deducted: true,
      withdrawal_method: 'momo', currency: 'XAF',
      recipient_details: { country: 'CM', phone_number: '677123456', number_confirmed: true, new_recipient: false },
    };
    expect(isAutoEligible(base, policy)).toBe(true);
    expect(isAutoEligible({ ...base, recipient_details: { ...base.recipient_details, new_recipient: true } }, policy)).toBe(false);
    expect(isAutoEligible({ ...base, recipient_details: { ...base.recipient_details, number_confirmed: false } }, policy)).toBe(false);
  });
});

describe('daily balance check', () => {
  it('ok when the providers hold at least what is owed', () => {
    expect(classify(1000, 900, true)).toEqual({ difference: 100, status: 'ok' });
  });
  it('shortfall only when every balance was read; otherwise check by hand', () => {
    expect(classify(800, 900, true)).toEqual({ difference: -100, status: 'shortfall' });
    expect(classify(800, 900, false)).toEqual({ difference: -100, status: 'incomplete' });
  });
});
