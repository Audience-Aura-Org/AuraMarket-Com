import { describe, expect, it } from 'vitest';
import { isOnlineNow } from './presence';

const now = Date.parse('2026-12-18T12:00:00Z');
const ago = (ms) => new Date(now - ms).toISOString();

describe('isOnlineNow', () => {
  it('trusts live presence first', () => {
    expect(isOnlineNow({ is_online: true, last_seen: ago(1000) }, false, now)).toBe(false);
    expect(isOnlineNow({ is_online: false }, true, now)).toBe(true);
  });

  it('counts the stored flag only while last_seen is recent', () => {
    expect(isOnlineNow({ is_online: true, last_seen: ago(60_000) }, undefined, now)).toBe(true);
    // Left true by a server restart days ago: not online.
    expect(isOnlineNow({ is_online: true, last_seen: ago(3 * 86_400_000) }, undefined, now)).toBe(false);
    expect(isOnlineNow({ is_online: true }, undefined, now)).toBe(false);
    expect(isOnlineNow(null, undefined, now)).toBe(false);
  });
});
