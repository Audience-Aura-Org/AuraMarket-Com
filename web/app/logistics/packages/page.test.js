import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/services/api', () => ({ default: { get: () => Promise.resolve({ data: {} }), post: vi.fn() } }));
vi.mock('@/lib/featureFlags', () => ({ useFeatureFlag: () => false }));
vi.mock('react-hot-toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
// The full-screen address search has its own look and tests.
vi.mock('@/components/location/AddressSheet', () => ({ default: () => null }));

import AgencyPackagesPage from './page';

afterEach(cleanup);

it('shows step 1 open and later steps as rows', () => {
  const { container } = render(<AgencyPackagesPage />);
  expect(screen.getByRole('region', { name: /Sender & pickup/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Recipient & delivery' }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
  expect(container.innerHTML).not.toMatch(/shadow-|gradient|backdrop-blur|uppercase|dark:/);
  // Steps are plain sections now, not filled brand-colour circles and cards.
  expect(container.innerHTML).not.toContain('rounded-3xl border');
});

it('the white page fills the frame down to the bottom navigation, with no grey band', () => {
  const { container } = render(<AgencyPackagesPage />);
  const cls = container.firstChild.className.split(' ');
  expect(cls).toContain('flex-1');
  expect(cls).toContain('-mb-24');
});
