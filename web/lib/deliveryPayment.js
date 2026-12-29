/**
 * Reads one Mobile Money payment check (/payments/:gateway/verify/:reference) for a delivery.
 * A declined payment comes back as HTTP 400 with status FAILED: that is an answer, not a
 * network error, so the booking screen must stop waiting and say so.
 */
const DECLINED = {
  INSUFFICIENT_FUNDS: 'Not enough money on this Mobile Money account. Top up, or pay the rider in cash.',
};

export function readPaymentCheck({ res, err } = {}) {
  const data = res?.data || err?.response?.data || {};
  const status = data.status || data.data?.status;
  if (status === 'SUCCESSFUL') return { status: 'paid' };
  if (status === 'FAILED') return { status: 'failed', reason: DECLINED[data.code] || 'Mobile Money declined the payment. Nothing was charged.' };
  return { status: 'waiting' };
}
