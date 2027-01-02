import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const m = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useAuthStore: (select) => select({ user: { _id: 'l1', role: 'logistics' } }) }));
vi.mock('@/services/api', () => ({ default: { get: m.get } }));
vi.mock('react-hot-toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const ship = { _id: 'a1b2c3d4e5f60001', tracking_code: 'AUR-7Q2K', status: 'pending', price: 1500, payment_status: 'paid', pickup_address: { quartier: 'Akwa', city: 'Douala' }, delivery_address: { quartier: 'Bonapriso', city: 'Douala' }, package_details: { category: 'Documents' } };
m.get.mockImplementation(async () => ({ data: { success: true, data: { shipments: [ship] }, total: 1, pages: 1, meta: { counts: { pending: 1, active: 0, delivered: 0 } } } }));

import Manifests from './page';

afterEach(cleanup);

it('filters with small status tabs and a compact sort, no big emoji dropdowns', async () => {
  const { container } = render(<Manifests />);
  await screen.findByText('Bonapriso, Douala');
  expect(container.textContent).not.toMatch(/📅|📦|Recent orders|All statuses/);
  expect(screen.getByRole('tab', { name: /All/ }).getAttribute('aria-selected')).toBe('true');

  fireEvent.click(screen.getByRole('tab', { name: /On the road/ }));
  await waitFor(() => expect(m.get).toHaveBeenLastCalledWith('/logistics/shipments/firm', expect.objectContaining({ params: expect.objectContaining({ status: 'active' }) })));

  fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'assignment' } });
  await waitFor(() => expect(m.get).toHaveBeenLastCalledWith('/logistics/shipments/firm', expect.objectContaining({ params: expect.objectContaining({ sortBy: 'assignment' }) })));
});
