import { afterEach, expect, it, vi } from 'vitest';
import { lookupSpot, metresBetween, pickResult } from './placeSearch';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/services/api', () => ({ default: { get, post: vi.fn() } }));
afterEach(() => get.mockReset());

it('a Google place is fetched only when picked, and keeps its name', async () => {
  get.mockResolvedValue({ data: { data: { place: { name: 'Carrefour Bonamoussadi', point: { lat: 4.09, lng: 9.74 } } } } });
  expect(await pickResult({ kind: 'place', id: 'g', name: 'Carrefour', google_place_id: 'abc' }, 's1'))
    .toEqual({ point: { lat: 4.09, lng: 9.74 }, placeName: 'Carrefour Bonamoussadi' });
  expect(get).toHaveBeenCalledWith('/locations/place/abc', { params: { session: 's1' } });
});

it('a quartier result is its centre, marked so', async () => {
  const { spot } = await pickResult({ kind: 'quartier', id: 'q', name: 'Akwa', zone_id: 'zq', city: 'Douala', point: { lat: 4.05, lng: 9.7 } });
  expect(spot).toMatchObject({ zone_id: 'zq', quartier: 'Akwa', place_name: 'Akwa (centre)', location: { source: 'search' } });
});

it('a looked-up spot takes the street\'s first part as its name, or names the quartier', async () => {
  get.mockResolvedValueOnce({ data: { data: { zone: { zone_id: 'z', name: 'Bonapriso', city: 'Douala' }, street: 'Rue Joss, Douala, Cameroon' } } });
  expect((await lookupSpot({ lat: 4.03, lng: 9.69 })).spot.place_name).toBe('Rue Joss');
  get.mockResolvedValueOnce({ data: { data: { zone: { zone_id: 'z', name: 'Bonapriso' } } } });
  expect((await lookupSpot({ lat: 4.03, lng: 9.69 })).spot.place_name).toBe('Pin in Bonapriso');
});

it('a searched place does not pay for a street lookup', async () => {
  get.mockResolvedValue({ data: { data: { zone: { zone_id: 'z', name: 'Akwa' } } } });
  await lookupSpot({ lat: 4, lng: 9 }, { source: 'search', placeName: 'Hotel Akwa Palace' });
  expect(get).toHaveBeenCalledWith('/locations/resolve', { params: { lat: 4, lng: 9 } });
});

it('measures small moves in metres', () => {
  expect(metresBetween({ lat: 4, lng: 9 }, { lat: 4.00005, lng: 9 })).toBeLessThan(8);
  expect(metresBetween({ lat: 4, lng: 9 }, null)).toBe(Infinity);
});
