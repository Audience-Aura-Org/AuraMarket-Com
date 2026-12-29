import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const m = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock('@/services/api', () => ({ default: { post: m.post, get: m.get } }));
vi.mock('@/services/paymentProvider', () => ({ resolveConfiguredCameroonMobileMoneyGateway: () => Promise.resolve({ gateway: 'pawapay' }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuthStore: () => ({ user: { phone: '677123456' } }) }));

import PayNow from './PayNow';

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });
const shipment = { _id: 's1', tracking_code: 'AURA-YZHDCNRX', price: 1450, can_pay: true, cash_on_delivery_offer: { enabled: true, max_amount: 0 } };

it('sends a new Mobile Money prompt and reports when it is paid', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const onPaid = vi.fn();
  m.post.mockResolvedValue({ data: { success: true, data: { payment: { gateway: 'pawapay', reference: 'R1' } } } });
  m.get.mockResolvedValue({ data: { status: 'SUCCESSFUL' } });
  render(<PayNow shipment={shipment} onPaid={onPaid} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Pay 1,450 XAF with Mobile Money/ })); });
  expect(m.post).toHaveBeenCalledWith('/p2p/s1/pay', { payment_method: 'pawapay', momo_phone: '677123456' });
  expect(screen.getByText('Approve on your phone')).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
  expect(onPaid).toHaveBeenCalled();
});

it('shows a declined payment and lets you try again', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  m.post.mockResolvedValue({ data: { success: true, data: { payment: { gateway: 'pawapay', reference: 'R1' } } } });
  m.get.mockRejectedValue({ response: { status: 400, data: { status: 'FAILED', code: 'INSUFFICIENT_FUNDS' } } });
  render(<PayNow shipment={shipment} onPaid={() => {}} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /with Mobile Money/ })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
  expect(screen.getByText(/Not enough money/)).toBeTruthy();
  expect(screen.getByRole('button', { name: /with Mobile Money/ })).toBeTruthy();
});

it('switches to cash on delivery when offered, and hides it when not', async () => {
  const onPaid = vi.fn();
  m.post.mockResolvedValue({ data: { success: true } });
  const { rerender } = render(<PayNow shipment={shipment} onPaid={onPaid} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pay cash on delivery instead' })); });
  expect(m.post).toHaveBeenCalledWith('/p2p/s1/pay', { payment_method: 'cash_on_delivery' });
  expect(onPaid).toHaveBeenCalled();
  rerender(<PayNow shipment={{ ...shipment, cash_on_delivery_offer: { enabled: true, max_amount: 1000 } }} onPaid={onPaid} />);
  expect(screen.queryByRole('button', { name: 'Pay cash on delivery instead' })).toBeNull();
});
