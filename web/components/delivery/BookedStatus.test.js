import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import BookedStatus from './BookedStatus';

afterEach(cleanup);
const booking = { tracking_code: 'AURA-6XERDX9V', price: 1500 };

it('asks to approve on the phone while Mobile Money is pending', () => {
  render(<BookedStatus booking={booking} payment={{ state: 'waiting', amount: 1549 }} />);
  expect(screen.getByRole('heading', { name: 'Approve on your phone' })).toBeTruthy();
  expect(screen.getByText('1,549 XAF')).toBeTruthy();
});

it('shows a declined payment with retry and cash on delivery, not the approve prompt', () => {
  const onRetry = vi.fn(); const onCash = vi.fn(); const onEdit = vi.fn();
  render(<BookedStatus booking={booking} payment={{ state: 'failed', reason: 'Not enough money on this Mobile Money account.' }} onRetry={onRetry} onPayCash={onCash} onEdit={onEdit} />);
  expect(screen.getByRole('heading', { name: 'Payment didn’t go through' })).toBeTruthy();
  expect(screen.getByText('Not enough money on this Mobile Money account.')).toBeTruthy();
  expect(screen.queryByText('Approve on your phone')).toBeNull();
  // Nothing to track for an unpaid booking.
  expect(screen.queryByText('AURA-6XERDX9V')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' })); expect(onRetry).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Pay cash on delivery instead' })); expect(onCash).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Change details' })); expect(onEdit).toHaveBeenCalled();
});

it('confirms a cash-on-delivery booking with the amount to hand the rider', () => {
  render(<BookedStatus booking={booking} payment={{ state: 'cash' }} onTrack={() => {}} onAnother={() => {}} />);
  expect(screen.getByRole('heading', { name: 'Booked · finding your rider' })).toBeTruthy();
  expect(screen.getByText('Pay 1,500 XAF in cash at drop-off')).toBeTruthy();
  expect(screen.getByText('AURA-6XERDX9V')).toBeTruthy();
});

it('confirms a paid booking', () => {
  render(<BookedStatus booking={{ ...booking, gross_amount: 1549 }} payment={{ state: 'paid' }} onTrack={() => {}} onAnother={() => {}} />);
  expect(screen.getByText('1,549 XAF paid')).toBeTruthy();
});

it('leaves out the cash option when cash on delivery is not allowed', () => {
  render(<BookedStatus booking={booking} payment={{ state: 'failed', reason: 'Declined.' }} onRetry={() => {}} onEdit={() => {}} />);
  expect(screen.queryByRole('button', { name: 'Pay cash on delivery instead' })).toBeNull();
});
