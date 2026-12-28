import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AddressSheet from './AddressSheet';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/services/api', () => ({ default: { get, post: vi.fn() } }));
vi.mock('./AddressField', () => ({
  loadSavedAddresses: () => Promise.resolve([{ _id: 'a1', label: 'Shop', place_name: 'Marché Central', quartier: 'Akwa', city: 'Douala', zone_id: 'z9', location: { lat: 4.04, lng: 9.69 } }]),
  spotFromSaved: (a) => ({ address_id: a._id, zone_id: a.zone_id, quartier: a.quartier, city: a.city, place_name: a.place_name, location: { ...a.location, source: 'saved' } }),
  savedLine: (a) => [a.place_name, a.quartier].join(' · '),
}));
vi.mock('@/lib/recentPlaces', () => ({ readRecentPlaces: () => [], rememberPlace: vi.fn(), forgetPlace: vi.fn() }));
// The map: one button stands for "drag the map so its centre is here".
vi.mock('./withMapFallback', () => ({
  default: () => ({ onMoveStart, onMoveEnd }) => (
    <>
      <button type="button" onClick={() => { onMoveStart(); onMoveEnd({ lat: 4.0612, lng: 9.7321 }); }}>Drag map</button>
      <button type="button" onClick={() => onMoveStart()}>Start dragging</button>
    </>
  ),
}));

const resolved = (street = 'Rue Joss, Douala') => ({ data: { data: { zone: { zone_id: 'z1', name: 'Bonapriso', city: 'Douala' }, street, nearby: [{ name: 'Total', distance_m: 40 }] } } });
const confirm = () => screen.getByRole('button', { name: /Confirm this spot/ });

beforeEach(() => { get.mockReset(); });
afterEach(cleanup);

it('opens on the search when there is no spot yet, and a quartier result is its centre until the map is moved', async () => {
  get.mockResolvedValue({ data: { data: { results: [{ kind: 'quartier', id: 'q', name: 'Akwa', zone_id: 'zq', city: 'Douala', point: { lat: 4.05, lng: 9.7 } }] } } });
  const onChange = vi.fn();
  render(<AddressSheet open title="Pick up from" value={{}} onChange={onChange} onClose={() => {}} />);

  fireEvent.change(screen.getByRole('textbox', { name: /search/ }), { target: { value: 'Akwa' } });
  fireEvent.click(await screen.findByRole('option'));

  expect(await screen.findByText('Akwa (centre)')).toBeTruthy();
  expect(screen.getByText(/centre of the area/)).toBeTruthy();
  fireEvent.click(confirm());
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ zone_id: 'zq', quartier: 'Akwa', location: { lat: 4.05, lng: 9.7, source: 'search' } }));
});

it('moving the map under the pin looks up the street, and Confirm sends it with the entrance directions', async () => {
  get.mockResolvedValue(resolved());
  const onChange = vi.fn();
  const onClose = vi.fn();
  render(<AddressSheet open title="Pickup" value={{ zone_id: 'old', quartier: 'Akwa', location: { lat: 4, lng: 9 } }} onChange={onChange} onClose={onClose} />);

  fireEvent.click(screen.getByText('Drag map'));
  expect(confirm().disabled).toBe(true);
  await waitFor(() => expect(get).toHaveBeenCalledWith('/locations/resolve', { params: { lat: 4.0612, lng: 9.7321, street: '1' } }));
  expect(await screen.findByText('Rue Joss')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: /Near Total/ }));
  fireEvent.change(screen.getByRole('textbox', { name: /Entrance directions/ }), { target: { value: 'Near Total, blue gate' } });
  fireEvent.click(confirm());
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
    address_id: '', zone_id: 'z1', quartier: 'Bonapriso', place_name: 'Rue Joss',
    location: { lat: 4.0612, lng: 9.7321, source: 'pin' }, landmark: 'Near Total, blue gate',
  }));
  expect(onClose).toHaveBeenCalled();
});

it('drops the answer for a spot the person already moved away from', async () => {
  let finish;
  get.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  render(<AddressSheet open title="Pickup" value={{ zone_id: 'old', location: { lat: 4, lng: 9 } }} onChange={() => {}} onClose={() => {}} />);

  fireEvent.click(screen.getByText('Drag map'));
  await waitFor(() => expect(get).toHaveBeenCalled());
  fireEvent.click(screen.getByText('Start dragging'));
  await act(async () => finish(resolved('Old street')));
  expect(screen.queryByText('Old street')).toBeNull();
  expect(screen.getByText('Release to set the spot')).toBeTruthy();
});

it('cannot confirm a spot outside delivery coverage', async () => {
  get.mockResolvedValue({ data: { data: { zone: { zone_id: 'z1', name: 'Far' }, reason: 'far_from_known_quartiers' } } });
  render(<AddressSheet open title="Pickup" value={{ zone_id: 'old', location: { lat: 4, lng: 9 } }} onChange={() => {}} onClose={() => {}} />);
  fireEvent.click(screen.getByText('Drag map'));
  expect((await screen.findByRole('alert')).textContent).toMatch(/don’t deliver here/);
  expect(confirm().disabled).toBe(true);
});

it('a saved place is chosen in one tap', async () => {
  const onChange = vi.fn();
  render(<AddressSheet open title="Deliver to" owner="u1" value={{}} onChange={onChange} onClose={() => {}} />);
  fireEvent.click(await screen.findByText('Shop'));
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ address_id: 'a1', zone_id: 'z9' }));
});
