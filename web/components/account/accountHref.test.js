import { describe, expect, it } from 'vitest';
import { accountHref } from './accountHref';

describe('accountHref', () => {
  it('stays on /profile for the signed-in user', () => {
    expect(accountHref('/profile', { tab: 'orders' })).toBe('/profile?tab=orders');
    expect(accountHref(null, { tab: 'general' })).toBe('/profile?tab=general');
  });

  it('stays inside the managed account workspace', () => {
    expect(accountHref('/manager/as/abc123/dashboard', { tab: 'addresses' })).toBe('/manager/as/abc123/dashboard?tab=addresses');
    expect(accountHref('/manager/as/abc123/profile', { tab: 'orders', orderId: 'o9' })).toBe('/manager/as/abc123/profile?tab=orders&orderId=o9');
  });

  it('never sends a manager to /profile from a workspace page', () => {
    expect(accountHref('/manager/as/abc123', { tab: 'store' })).toBe('/manager/as/abc123?tab=store');
  });
});
