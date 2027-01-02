import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import DistancePricing from './DistancePricing';

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn() }));
vi.mock('@/services/api', () => ({ default: api }));
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('only offers distance pricing, even for an agency still saved as quartier-priced', async () => {
  api.get.mockResolvedValue({ data: { data: { pricing: { mode: 'district', base_fee: 500, per_km: 150, min_fee: 500, max_fee: 0, round_to: 50 }, service_regions: ['Douala'] } } });
  api.patch.mockResolvedValue({ data: { data: { pricing: { mode: 'distance', base_fee: 500, per_km: 200, min_fee: 500, max_fee: 0, round_to: 50 }, service_regions: ['Douala'] } } });
  render(<DistancePricing />);

  const perKm = await screen.findByLabelText('Price per km');
  expect(screen.queryByText('By quartier')).toBeNull();
  expect(screen.queryByRole('radiogroup')).toBeNull();

  fireEvent.change(perKm, { target: { value: '200' } });
  fireEvent.click(screen.getByRole('button', { name: /Save pricing/ }));
  await waitFor(() => expect(api.patch).toHaveBeenCalled());
  expect(api.patch.mock.calls[0][1].pricing).toMatchObject({ mode: 'distance', per_km: 200 });
});
