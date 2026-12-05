import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : [p];
});
const css = fs.readFileSync(path.join(root, 'styles/globals.css'), 'utf8');

describe('type scale', () => {
  const files = ['app', 'components'].flatMap((d) => walk(path.join(root, d)));

  it('no literal text-[Npx]: the page zoom would shrink it', () => {
    const bad = files.filter((f) => f.endsWith('.js') && !f.endsWith('.test.js') && /text-\[[\d.]+(px|rem)\]/.test(fs.readFileSync(f, 'utf8')));
    expect(bad.map((f) => path.relative(root, f))).toEqual([]);
  });

  it('every text-fs-N in use is defined', () => {
    const used = new Set(files.filter((f) => f.endsWith('.js')).flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/text-fs-(\d+)/g)].map((m) => m[1])));
    expect([...used].filter((n) => !css.includes(`--text-fs-${n}:`))).toEqual([]);
  });

  it('CSS modules size text through --fs-k', () => {
    const bad = files.filter((f) => f.endsWith('.module.css') && /font-size:\s*[\d.]+px/.test(fs.readFileSync(f, 'utf8')));
    expect(bad.map((f) => path.relative(root, f))).toEqual([]);
  });

  it('no size override by class substring (it breaks responsive sizes)', () => {
    expect(css).not.toMatch(/\[class\*="text-[^"]*"\][^{]*\{[^}]*font-size/);
  });
});
