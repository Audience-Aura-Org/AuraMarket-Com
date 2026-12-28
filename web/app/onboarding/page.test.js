import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const m = vi.hoisted(() => ({ zones: vi.fn(), user: { _id: 'u1', role: 'customer' }, router: { push: vi.fn(), replace: vi.fn() }, t: (k) => k }));
vi.mock('@/hooks/useAuth', () => ({ useAuthStore: () => ({ user: m.user, updateUser: vi.fn() }) }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ t: m.t }) }));
vi.mock('next/navigation', () => ({ useRouter: () => m.router }));
vi.mock('react-hot-toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock('@/services/api', () => ({
  default: { get: (url) => (url === '/logistics/zones' ? m.zones() : Promise.resolve({ data: { data: url === '/categories' ? [] : {} } })) },
}));

import OnboardingFlow from './page';

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 150)));
beforeEach(() => m.zones.mockReset());
afterEach(cleanup);

it('uses the one address screen without loading a city list for customers', async () => {
  render(<OnboardingFlow />);
  await screen.findByRole('button',{name:/Delivery address: Where we deliver to you/i});
  await settle();
  expect(m.zones).not.toHaveBeenCalled();
});
