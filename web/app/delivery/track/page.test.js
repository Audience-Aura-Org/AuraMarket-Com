import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const m = vi.hoisted(() => ({ params: '', router: { push: vi.fn(), replace: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => m.router, useSearchParams: () => new URLSearchParams(m.params) }));
vi.mock('@/lib/featureFlags', () => ({ useFeatureFlag: () => true }));
vi.mock('@/components/delivery/LiveRiderCard', () => ({ default: () => <div data-testid="live" /> }));
vi.mock('@/services/api', () => ({
  default: {
    get: (url) => (url === '/p2p/track/AURA-TEST1'
      ? Promise.resolve({ data: { success: true, data: { shipment: {
        tracking_code: 'AURA-TEST1', status: 'in_transit', price: 1500, extra_stops: [{ _id: 's1' }], other_party: { name: 'Bo', email: 'averyveryveryverylongaddressthatneverbreaks@example-domain-name.cm' }, payment_status: 'pending', redacted: true,
        createdAt: new Date().toISOString(), shipment_logs: [{ status: 'in_transit', timestamp: new Date().toISOString(), note: 'Recipient not reachable, will retry tomorrow at nine in the morning' }],
        arrival: { basis: 'route', status: 'in_transit', at: new Date(Date.now() + 600000).toISOString(), minutes: 10, late: false, updated_at: new Date().toISOString() },
      } } } })
      : Promise.resolve({ data: {} })),
    patch: () => Promise.resolve({}),
    post: vi.fn(),
  },
}));

import TrackDeliveryPage from './page';

afterEach(() => { cleanup(); localStorage.clear(); });

it('redacted shipment shows code, price and payment as rows', async () => {
  m.params = 'code=AURA-TEST1';
  const { container } = render(<TrackDeliveryPage />);
  await screen.findByRole('button', { name: 'Copy tracking code' });
  expect(screen.getByText('1,500 XAF')).toBeTruthy();
  expect(screen.getByText('Carrier')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Arrival time' })).toBeTruthy();
  expect(container.innerHTML).not.toMatch(/shadow-|gradient|backdrop-blur|uppercase|dark:/);
});

it('empty state lists codes tracked on this device', async () => {
  m.params = '';
  localStorage.setItem('aura-recent-tracking', JSON.stringify(['AURA-OLD1']));
  const { container } = render(<TrackDeliveryPage />);
  await screen.findByRole('button', { name: 'AURA-OLD1' });
  expect(screen.getByRole('textbox', { name: 'Tracking code' })).toBeTruthy();
  expect(container.innerHTML).not.toMatch(/shadow-|gradient|backdrop-blur|uppercase|dark:/);
});

it('history notes wrap in full instead of being cut off', async () => {
  m.params = 'code=AURA-TEST1';
  render(<TrackDeliveryPage />);
  fireEvent.click(await screen.findByRole('button', { name: /History/ }));
  const note = screen.getByText(/Recipient not reachable, will retry tomorrow at nine in the morning/);
  expect(note.className).not.toContain('truncate');
});

it('a stop with no name never reads "undefined", and long emails can wrap', async () => {
  m.params = 'code=AURA-TEST1';
  const { container } = render(<TrackDeliveryPage />);
  await screen.findByRole('button', { name: 'Copy tracking code' });
  expect(container.textContent).not.toContain('undefined');
  expect(screen.getByText('Stop 1')).toBeTruthy();
  expect(screen.getByText(/averyvery/).className).toContain('break-all');
});
