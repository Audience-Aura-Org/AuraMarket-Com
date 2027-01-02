import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const m = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useAuthStore: (select) => select({ user: { _id: 'l1', role: 'logistics' } }) }));
vi.mock('@/services/api', () => ({ default: { get: m.get } }));
vi.mock('react-hot-toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const at = (q) => ({ quartier: q, city: 'Yaoundé' });
const waiting = { _id: 's1', tracking_code: 'AUR-1', status: 'pending', price: 1500, payment_status: 'paid', pickup_address: at('Etoug-Ebe'), delivery_address: at('Simbock') };
const riding = { _id: 's2', tracking_code: 'AUR-2', status: 'out_for_delivery', rider_id: { _id: 'r1', name: 'Grace Nkeng' }, price: 1200, payment_status: 'pending', pickup_address: at('Mvog-Mbi'), delivery_address: at('Ngousso') };
const done = { _id: 's3', tracking_code: 'AUR-3', status: 'delivered', price: 1800, payment_status: 'paid', proof_of_delivery: { receiver_name: 'Jean' }, pickup_address: at('Akwa'), delivery_address: at('Bonapriso') };
const counts = { pending: 1, active: 1, delivered: 16, failed: 1 };

beforeEach(() => {
  m.get.mockReset();
  m.get.mockImplementation(async (_url, { params }) => ({ data: { success: true, total: 1, pages: 1, meta: { counts },
    data: { shipments: params.status === 'open' ? [waiting, riding] : params.status === 'delivered' ? [done] : [done] } } }));
});
afterEach(cleanup);

import Shipments from './page';

it('groups shipments by what to do, in plain words', async () => {
  render(<Shipments />);
  const needs = await screen.findByRole('region', { name: 'Needs a rider' });
  expect(within(needs).getByText('Simbock, Yaoundé')).toBeTruthy();
  expect(within(needs).getByRole('button', { name: 'Assign' })).toBeTruthy();
  const road = screen.getByRole('region', { name: 'On the road' });
  expect(within(road).getByText(/Grace is delivering · not paid yet/)).toBeTruthy();
  expect(within(screen.getByRole('region', { name: 'Delivered' })).getByText(/Received by Jean/)).toBeTruthy();
  expect(screen.getByRole('button', { name: /1 failed delivery to check/ })).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/📅|📦|Recent orders|All statuses/);
});

it('switches to one list from the filter menu, and back', async () => {
  render(<Shipments />);
  await screen.findByRole('region', { name: 'Needs a rider' });
  fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Delivered' }));
  await waitFor(() => expect(m.get).toHaveBeenLastCalledWith('/logistics/shipments/firm', expect.objectContaining({ params: expect.objectContaining({ status: 'delivered', limit: 12 }) })));
  expect(screen.queryByRole('region', { name: 'Needs a rider' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Delivered/ }));
  expect(await screen.findByRole('region', { name: 'Needs a rider' })).toBeTruthy();
});
