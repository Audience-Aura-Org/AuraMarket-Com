import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import ArrivalCard from './ArrivalCard';

afterEach(cleanup);
const inMinutes = (n) => new Date(Date.now() + n * 60000).toISOString();
const now = () => new Date().toISOString();

it('counts down a live arrival and marks it live', () => {
  render(<ArrivalCard arrival={{ basis: 'live', status: 'in_transit', at: inMinutes(12), minutes: 12, late: false, updated_at: now() }} />);
  expect(screen.getByText('12')).toBeTruthy();
  expect(screen.getByText('Live')).toBeTruthy();
  expect(screen.getByText(/rider’s position/)).toBeTruthy();
});

it('says "any minute now" instead of overdue, and owns up to running late', () => {
  render(<ArrivalCard arrival={{ basis: 'route', status: 'out_for_delivery', at: inMinutes(0), minutes: 3, late: true, promised_at: inMinutes(-40), updated_at: now() }} />);
  expect(screen.getByText('Any minute now')).toBeTruthy();
  expect(screen.getByText('Running late.')).toBeTruthy();
  expect(screen.queryByText(/Overdue/)).toBeNull();
});

it('shows long waits in hours and before pickup as the expected delivery', () => {
  render(<ArrivalCard arrival={{ basis: 'estimate', status: 'pending', at: inMinutes(150), minutes: 150, late: false, updated_at: now() }} />);
  expect(screen.getByText(/Expected delivery/)).toBeTruthy();
  expect(screen.getByText('2h 30')).toBeTruthy();
});

it('shows when it was delivered, and nothing for cancelled deliveries', () => {
  const { container, rerender } = render(<ArrivalCard arrival={{ basis: 'delivered', status: 'delivered', at: inMinutes(-5), minutes: 0, late: false, updated_at: now() }} />);
  expect(screen.getByText(/Delivered today at/)).toBeTruthy();
  rerender(<ArrivalCard arrival={{ basis: 'closed', status: 'cancelled', at: null }} />);
  expect(container.textContent).toBe('');
});

it('shows a date, not hundreds of hours, for a wait longer than a day', () => {
  render(<ArrivalCard arrival={{ basis: 'estimate', status: 'assigned', at: inMinutes(457 * 60 + 21), minutes: 27441, late: false, updated_at: now() }} />);
  expect(screen.queryByText(/457h/)).toBeNull();
  expect(screen.getByText(/around/)).toBeTruthy();
});

it('says it is waiting for payment instead of guessing an arrival', () => {
  render(<ArrivalCard awaitingPayment arrival={{ basis: 'estimate', status: 'pending', at: inMinutes(90), minutes: 90, late: false, updated_at: now() }} />);
  expect(screen.getByText('Waiting for payment')).toBeTruthy();
  expect(screen.getByText(/arrival time once the payment is confirmed/)).toBeTruthy();
  expect(screen.queryByText('1h 30')).toBeNull();
});
