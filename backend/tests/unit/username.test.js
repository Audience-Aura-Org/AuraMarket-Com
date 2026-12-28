import { describe, expect, it } from 'vitest';
import { baseFromName, generateUsername } from '../../utils/username';

const takenSet = (...names) => async (c) => names.includes(c);

describe('usernames', () => {
  it('builds from the name: lowercase letters and digits, accents dropped', () => {
    expect(baseFromName('Marie Ngo')).toBe('mariengo');
    expect(baseFromName('Éric Tchoua')).toBe('erictchoua');
  });

  it('falls back to the email when the name is too short', () => {
    expect(baseFromName('Jo', 'jo.kamga')).toBe('jojokamga');
    expect(baseFromName('', '')).toBe('user');
  });

  it('adds a number until it is free, and skips reserved names', async () => {
    expect(await generateUsername('Marie Ngo', takenSet())).toBe('mariengo');
    expect(await generateUsername('Marie Ngo', takenSet('mariengo', 'mariengo1'))).toBe('mariengo2');
    expect(await generateUsername('Admin', takenSet())).toBe('admin1');
  });

  it('always matches the model rules', async () => {
    for (const name of ['Marie Ngo', 'A', 'Ünïcödé Ñame With A Very Long Surname Indeed', '__']) {
      const u = await generateUsername(name, takenSet(), 'someone');
      expect(u).toMatch(/^[a-z0-9._]{3,20}$/);
    }
  });
});
