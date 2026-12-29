import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const m = vi.hoisted(() => ({ user: { _id: 'u1', name: 'Ada Obi', phone: '670000000', addresses: [] }, router: { push: vi.fn(), replace: vi.fn() } }));
vi.mock('@/hooks/useAuth', () => ({ useAuthStore: () => ({ user: m.user }) }));
vi.mock('next/navigation', () => ({ useRouter: () => m.router, useSearchParams: () => new URLSearchParams() }));
vi.mock('@/services/api', () => ({
  default: {
    get: () => Promise.resolve({ data: { success: true, data: { zones: [] } } }),
    post: () => Promise.resolve({ data: { success: true, data: { coverage: false, quotes: [], reason: 'No courier covers this trip yet.' } } }),
  },
}));
vi.mock('@/components/location/TripMap', () => ({ default: () => <div data-testid="map" /> }));
// The full-screen address search has its own look and tests.
vi.mock('@/components/location/AddressSheet', () => ({ default: () => null }));
vi.mock('@/components/location/AddressField', () => ({ spotFromSaved: () => ({}), loadSavedAddresses: () => Promise.resolve([]) }));

import DeliveryPage from './page';

afterEach(cleanup);

it('renders the trip, package and book button in the plain style', async () => {
  const { container } = render(<DeliveryPage />);
  await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(screen.getByRole('button', { name: 'Swap pickup and delivery' })).toBeTruthy();
  expect(screen.getByRole('radio', { name: /Small/ }).getAttribute('aria-checked')).toBe('true');
  // With no courier yet the main button is still there and says what is missing.
  expect(screen.getByRole('button', { name: /Choose where to deliver|Book/ })).toBeTruthy();
  expect(container.innerHTML).not.toMatch(/shadow-|gradient|backdrop-blur|uppercase|dark:/);
  // Fills the page down to the bottom navigation (no grey band under zoom).
  expect(container.firstChild.className).toMatch(/flex-1/);
  expect(container.firstChild.className).not.toMatch(/min-h-screen/);
});
