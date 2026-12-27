import { describe, it, expect, beforeEach } from 'vitest';
import { readRecentPlaces, rememberPlace, forgetPlace } from './recentPlaces';

const spot = (name, lat) => ({ place_name: name, quartier: 'Akwa', city: 'Douala', zone_id: 'z1', location: { lat, lng: 9.7, source: 'search' } });

describe('recent places', () => {
  beforeEach(() => localStorage.clear());

  it('keeps the newest first and drops duplicates of the same spot', () => {
    rememberPlace('u1', spot('Total Akwa', 4.05));
    rememberPlace('u1', spot('Marché', 4.06));
    rememberPlace('u1', spot('Total Akwa again', 4.05001));
    expect(readRecentPlaces('u1').map((p) => p.place_name)).toEqual(['Total Akwa again', 'Marché'])
  });

  it('keeps at most six places', () => {
    for (let i = 0; i < 9; i++) rememberPlace('u1', spot('P' + i, 4 + i / 100));
    expect(readRecentPlaces('u1')).toHaveLength(6);
    expect(readRecentPlaces('u1')[0].place_name).toBe('P8');
  });

  it('separates accounts and ignores saved addresses and unpriced spots', () => {
    rememberPlace('u1', spot('Mine', 4.05));
    rememberPlace('u1', { ...spot('Saved', 4.07), address_id: 'a1' });
    rememberPlace('u1', { ...spot('No zone', 4.08), zone_id: '' });
    expect(readRecentPlaces('u2')).toEqual([]);
    expect(readRecentPlaces('u1').map((p) => p.place_name)).toEqual(['Mine']);
  });

  it('forgets a place and survives broken storage', () => {
    rememberPlace('u1', spot('Mine', 4.05));
    forgetPlace('u1', spot('Mine', 4.05));
    expect(readRecentPlaces('u1')).toEqual([]);
    localStorage.setItem('aura.recentPlaces.u1', '{not json');
    expect(readRecentPlaces('u1')).toEqual([]);
  });
});
