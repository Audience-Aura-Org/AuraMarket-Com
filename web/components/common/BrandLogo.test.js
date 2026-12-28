import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import BrandLogo from './BrandLogo';

describe('BrandLogo', () => {
  afterEach(() => vi.useRealTimers());

  it('shows the normal logo at Christmas (the seasonal logo is switched off)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 20));
    render(<BrandLogo className="h-6" />);
    const img = screen.getByAltText('Auradime');
    expect(img.getAttribute('src')).toBe('/icon-512.png');
    expect(img.className).toBe('h-6');
  });

  it('shows the normal logo outside the season', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 2, 10));
    render(<BrandLogo />);
    expect(screen.getByAltText('Auradime').getAttribute('src')).toBe('/icon-512.png');
  });
});
