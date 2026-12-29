import { describe, expect, it } from 'vitest';
import { readPaymentCheck } from './deliveryPayment';

describe('readPaymentCheck', () => {
  it('reads a confirmed and a still-waiting payment', () => {
    expect(readPaymentCheck({ res: { data: { status: 'SUCCESSFUL' } } })).toEqual({ status: 'paid' });
    expect(readPaymentCheck({ res: { data: { status: 'PENDING' } } })).toEqual({ status: 'waiting' });
  });

  it('treats a declined payment as failed even when it comes back as an HTTP error', () => {
    const err = { response: { status: 400, data: { status: 'FAILED', code: 'INSUFFICIENT_FUNDS', reason: 'Your Auradime wallet has not been credited.' } } };
    expect(readPaymentCheck({ err })).toEqual({ status: 'failed', reason: 'Not enough money on this Mobile Money account. Top up, or pay the rider in cash.' });
    expect(readPaymentCheck({ err: { response: { status: 400, data: { status: 'FAILED', code: 'PAYMENT_DECLINED' } } } }))
      .toEqual({ status: 'failed', reason: 'Mobile Money declined the payment. Nothing was charged.' });
  });

  it('keeps waiting on a network error', () => {
    expect(readPaymentCheck({ err: new Error('Network Error') })).toEqual({ status: 'waiting' });
    expect(readPaymentCheck({ err: { response: { status: 502, data: {} } } })).toEqual({ status: 'waiting' });
  });
});
