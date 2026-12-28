import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import PickupSpotPrompt from './PickupSpotPrompt';

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock('@/services/api', () => ({ default: api }));
// The map screen is tested on its own: here it just confirms a spot.
vi.mock('@/components/location/AddressSheet', () => ({
  default: ({ open, onChange, onClose, confirmLabel }) => open ? (
    <div role="dialog">
      <button type="button" onClick={() => { onChange({ location: { lat: 4.05, lng: 9.7, source: 'pin' }, zone_id: 'z1', quartier: 'Akwa', city: 'Douala', place_name: 'Rue Joss', landmark: 'Blue gate' }); onClose(); }}>
        {confirmLabel}
      </button>
    </div>
  ) : null,
}));

afterEach(() => { cleanup(); api.get.mockReset(); api.patch.mockReset(); });

it('sets the pickup spot on the map screen from the dashboard and saves it, without leaving the page', async () => {
  api.get.mockResolvedValue({ data: { data: { vendor: { pickup_address: { quartier: 'Akwa', city: 'Douala' } } } } });
  api.patch.mockResolvedValue({ data: { data: { vendor: { pickup_address: { location: { lat: 4.05, lng: 9.7 } } } } } });
  render(<PickupSpotPrompt />);

  fireEvent.click(await screen.findByRole('button', { name: 'Set location' }));
  expect(screen.queryByRole('link')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save pickup location' }));

  await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/vendors/profile', {
    pickup_address: { location: { lat: 4.05, lng: 9.7, source: 'pin' }, place_name: 'Rue Joss', address_description: 'Blue gate', zone_id: 'z1', quartier: 'Akwa', district: '', city: 'Douala' },
  }));
  expect(await screen.findByText(/Pickup location saved/)).toBeTruthy();
});

it('keeps the prompt and says so when saving fails', async () => {
  api.get.mockResolvedValue({ data: { data: { vendor: { pickup_address: {} } } } });
  api.patch.mockRejectedValue({ response: { data: { message: 'Server busy' } } });
  render(<PickupSpotPrompt />);
  fireEvent.click(await screen.findByRole('button', { name: 'Set location' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save pickup location' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Server busy');
  expect(screen.getByRole('button', { name: 'Set location' })).toBeTruthy();
});

it('stays hidden when the store already has an exact spot', async () => {
  api.get.mockResolvedValue({ data: { data: { vendor: { pickup_address: { location: { lat: 4, lng: 9 } } } } } });
  const { container } = render(<PickupSpotPrompt />);
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  expect(container.textContent).toBe('');
});
