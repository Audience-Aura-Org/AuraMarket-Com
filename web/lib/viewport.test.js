import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const layout = fs.readFileSync(path.resolve(__dirname, '../app/layout.js'), 'utf8');

describe('viewport', () => {
  it('is declared once, through Next.js, so it is not overridden by the default tag', () => {
    expect(layout).not.toMatch(/name=["']viewport["']/);
    expect(layout).toMatch(/export const viewport = \{/);
  });

  it('does not zoom in when the keyboard opens', () => {
    expect(layout).toMatch(/maximumScale: 1,/);
    expect(layout).toMatch(/userScalable: false,/);
    expect(layout).toMatch(/interactiveWidget: 'resizes-content'/);
  });
});
