import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const m = vi.hoisted(() => ({ user: { _id: 'l1', role: 'logistics', name: 'Ada Obi' }, router: { push: vi.fn() } }));
vi.mock('@/hooks/useAuth', () => ({ useAuthStore: (select) => (select ? select({ user: m.user }) : { user: m.user }) }));
vi.mock('@/hooks/useWalletBalance', () => ({ useWalletBalance: () => ({ displayedBalance: 0 }) }));
vi.mock('next/navigation', () => ({ useRouter: () => m.router }));
vi.mock('@/services/api', () => ({
  default: {
    get: (url) => {
      if (url === '/logistics/shipments/firm') return Promise.resolve({ data: { success: true, data: { shipments: [] }, total: 0, pages: 1, meta: { counts: { pending: 2, active: 1, delivered: 5 } } } });
      if (url === '/wallet') return Promise.reject(new Error('down'));
      return Promise.resolve({ data: { success: true, data: { subscribed: m.subscribed ?? true } } });
    },
  },
}));

import LogisticsDashboard from './page';

afterEach(cleanup);

it('empty list and failed wallet still render', async () => {
  render(<LogisticsDashboard />);
  await screen.findByText('Nothing here right now');
  expect(screen.getByText('0 XAF')).toBeTruthy();
  expect(screen.getByRole('button', { name: /To pick up/ }).hasAttribute('aria-pressed')).toBe(true);
});

it('tapping a number filters the list', async () => {
  render(<LogisticsDashboard />);
  await screen.findByText('Nothing here right now');
  fireEvent.click(screen.getByRole('button', { name: /On the road/ }));
  expect(screen.getByRole('button', { name: /On the road/ }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('tab', { name: /On the road/ }).getAttribute('aria-selected')).toBe('true');
});

it('no banned decoration', async () => {
  const { container } = render(<LogisticsDashboard />);
  await screen.findByText('Nothing here right now');
  expect(container.innerHTML).not.toMatch(/shadow-|gradient|backdrop-blur|uppercase|dark:/);
});

it('the selected number has a visible edge, not only a background that vanishes in dark mode', async () => {
  render(<LogisticsDashboard />);
  await screen.findByText('Nothing here right now');
  fireEvent.click(screen.getByRole('button', { name: /Delivered/ }));
  expect(screen.getByRole('button', { name: /Delivered/ }).className).toMatch(/ring-|border-\[var\(--text-primary\)\]/);
});

it('"Get a plan" is a quiet button, so New package stays the one strong button', async () => {
  m.subscribed = false;
  render(<LogisticsDashboard />);
  const plan = await screen.findByRole('button', { name: 'Get a plan' });
  expect(plan.className).not.toContain('bg-[var(--text-primary)]');
  m.subscribed = true;
});

it('the white page fills the frame down to the bottom navigation, with no grey band', async () => {
  const { container } = render(<LogisticsDashboard />);
  await screen.findByText('Nothing here right now');
  const cls = container.firstChild.className.split(' ');
  expect(cls).toContain('flex-1');
  expect(cls).toContain('-mb-24');
});
