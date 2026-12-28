import { describe, expect, it } from 'vitest';
import { CHRISTMAS_LOGO, DEFAULT_LOGO, isChristmasSeason, seasonalLogo } from './brandLogo';

describe('seasonal logo', () => {
  it('shows the Christmas logo from 1 December to 6 January', () => {
    expect(isChristmasSeason(new Date(2026, 11, 1))).toBe(true);
    expect(isChristmasSeason(new Date(2026, 11, 25))).toBe(true);
    expect(isChristmasSeason(new Date(2027, 0, 6))).toBe(true);
    expect(seasonalLogo(new Date(2026, 11, 24), true)).toBe(CHRISTMAS_LOGO);
  });

  it('is switched off: the normal logo even at Christmas', () => {
    expect(seasonalLogo(new Date(2026, 11, 24))).toBe(DEFAULT_LOGO);
  });

  it('shows the normal logo the rest of the year', () => {
    expect(isChristmasSeason(new Date(2026, 10, 30))).toBe(false);
    expect(isChristmasSeason(new Date(2027, 0, 7))).toBe(false);
    expect(seasonalLogo(new Date(2026, 6, 15))).toBe(DEFAULT_LOGO);
  });
});
