import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/api', () => ({ default: { get: vi.fn() } }));
const { DEFAULT_FEE_RATES, detectPawaPayProvider, estimateDeposit, estimateMobileMoneyFee } = await import('./mobileMoneyFees');
// The exact-formula checks run without the safety margin; it has its own test.
const NO_MARGIN = { ...DEFAULT_FEE_RATES, safety: 0 };

describe('estimateMobileMoneyFee', () => {
  it('matches the backend gross-up for PawaPay MTN', () => {
    expect(estimateMobileMoneyFee(10000, 'pawapay', { provider: 'MTN_MOMO_CMR', rates: NO_MARGIN })).toEqual({ netAmount: 10000, fee: 311, grossAmount: 10311 });
  });

  it('adds the 0.2% safety margin by default, like the server', () => {
    expect(estimateMobileMoneyFee(10000, 'pawapay', { provider: 'MTN_MOMO_CMR' }).grossAmount).toBe(Math.ceil((10000 * (1 + 0.013 + 0.002)) / (1 - 0.0175)));
  });

  it('uses the higher PawaPay rate when the network is unknown', () => {
    expect(estimateMobileMoneyFee(10000, 'pawapay').grossAmount).toBe(estimateMobileMoneyFee(10000, 'pawapay', { provider: 'ORANGE_MONEY_CMR' }).grossAmount);
  });

  it('charges nothing for wallet payments', () => {
    expect(estimateMobileMoneyFee(5000, 'wallet').fee).toBe(0);
  });

  it('can leave out the payout reserve (subscriptions)', () => {
    expect(estimateMobileMoneyFee(10000, 'pawapay', { provider: 'MTN_MOMO_CMR', payoutReserve: false, rates: NO_MARGIN }).grossAmount).toBe(Math.ceil(10000 / 0.9825));
  });
});

describe('detectPawaPayProvider', () => {
  it('detects Cameroon networks from the prefix', () => {
    expect(detectPawaPayProvider('677 12 34 56')).toBe('MTN_MOMO_CMR');
    expect(detectPawaPayProvider('+237 699 12 34 56')).toBe('ORANGE_MONEY_CMR');
    expect(detectPawaPayProvider('656123456')).toBe('ORANGE_MONEY_CMR');
    expect(detectPawaPayProvider('65')).toBeNull();
  });
});

describe('estimateDeposit', () => {
  const opts = { provider: 'MTN_MOMO_CMR', rates: NO_MARGIN };
  it('included: pays both fees, wallet gets the full amount (same as the server)', () => {
    const d = estimateDeposit(10000, 'pawapay', opts);
    expect(d.wallet).toBe(10000);
    expect(d.withdrawalFee).toBe(130);
    expect(d.pay).toBe(estimateMobileMoneyFee(10000, 'pawapay', opts).grossAmount);
  });
  it('not included: pays the deposit fee only, wallet gets amount minus the withdrawal fee', () => {
    const d = estimateDeposit(10000, 'pawapay', { ...opts, includeWithdrawalFee: false });
    expect(d.pay).toBe(Math.ceil(10000 / (1 - 0.0175)));
    expect(d.wallet).toBe(9870);
    expect(d.depositFee).toBe(d.pay - 10000);
  });
});
