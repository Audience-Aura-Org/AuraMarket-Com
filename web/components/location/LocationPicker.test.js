import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import LocationPicker from './LocationPicker';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/services/api', () => ({ default: { get } }));
vi.mock('./withMapFallback', () => ({ default: () => ({onPinChange}) =>
  <button onClick={() => onPinChange({lat:4.1,lng:9.74})}>Move pin</button> }));

function Form(props) {
  const [value, setValue] = useState({zone_id:'old', quartier:'Old', location:{lat:4,lng:9}});
  return <><LocationPicker {...props} value={value} onChange={setValue} /><output data-testid="spot">{JSON.stringify(value)}</output></>;
}
const spot = () => JSON.parse(screen.getByTestId('spot').textContent);
afterEach(() => {cleanup();get.mockReset();});

it('clears stale pricing while a pin is resolving and ignores superseded results', async () => {
  let finish;
  get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<Form />);
  fireEvent.click(screen.getByText('Adjust on map'));
  fireEvent.click(screen.getByText('Move pin'));
  expect(spot().zone_id).toBe('');
  fireEvent.change(screen.getByRole('textbox',{name:/search/}),{target:{value:'N'}});
  await act(async () => finish({data:{data:{zone:{zone_id:'late',name:'Old'}}}}));
  expect(spot().zone_id).toBe('');
  expect(spot().location).toBeNull();
});

it('shows a quartier centre without submitting it as an exact doorstep', async () => {
  get.mockResolvedValue({data:{data:{results:[{kind:'quartier',id:'q',name:'Akwa',zone_id:'q',point:{lat:4.1,lng:9.74}}]}}});
  render(<Form />);
  fireEvent.change(screen.getByRole('textbox',{name:/search/}),{target:{value:'Akwa'}});
  fireEvent.click(await screen.findByRole('option'));
  expect(spot()).toMatchObject({zone_id:'q',place_name:'Akwa (centre)',location:{lat:4.1,lng:9.74}});
  expect(screen.queryByText('Move pin')).toBeNull();
});

it('resolves pasted coordinates and lets the customer add a nearby landmark', async () => {
  get.mockResolvedValue({data:{data:{zone:{zone_id:'q',name:'Akwa'},nearby:[{name:'Station',distance_m:30}]}}});
  render(<Form />);
  fireEvent.change(screen.getByRole('textbox',{name:/search/}),{target:{value:'4.05,9.72'}});
  fireEvent.click(await screen.findByRole('option'));
  await waitFor(() => expect(spot().zone_id).toBe('q'));
  fireEvent.click(screen.getByText(/Station/));
  expect(spot()).toMatchObject({landmark:'Near Station',location:{lat:4.05,lng:9.72}});
});

it('uses one Google address selection even between two supported areas',async()=>{
  get.mockResolvedValueOnce({data:{data:{results:[{kind:'place',id:'g',google_place_id:'testGoogle',name:'Cafe'}]}}})
    .mockResolvedValueOnce({data:{data:{place:{name:'Cafe',address:'1 Main Road, Douala',point:{lat:4.05,lng:9.72}}}}})
    .mockResolvedValueOnce({data:{data:{zone:{zone_id:'q',name:'Akwa',city:'Douala'},needs_confirmation:true,reason:'between_quartiers'}}});
  render(<Form />);
  fireEvent.change(screen.getByRole('textbox',{name:/search/}),{target:{value:'Cafe'}});
  fireEvent.click(await screen.findByRole('option'));
  await waitFor(()=>expect(spot().zone_id).toBe('q'));
  expect(spot()).toMatchObject({location:{lat:4.05,lng:9.72},place_name:'Cafe, 1 Main Road, Douala'});
  expect(screen.queryByText('Move pin')).toBeNull();
});

it('keeps Buy Now to one search field and offers saved addresses on focus',()=>{
  render(<Form compact savedPlaces={[{address_id:'a',label:'Home',place_name:'Cafe',quartier:'Akwa',zone_id:'q',location:{lat:4.05,lng:9.72}}]}/>);
  expect(screen.getAllByRole('textbox')).toHaveLength(1);
  expect(screen.queryByText('Adjust on map')).toBeNull();
  expect(screen.queryByText('Home')).toBeNull();
  fireEvent.focus(screen.getByRole('textbox'));
  fireEvent.click(screen.getByText('Home'));
  expect(spot()).toMatchObject({address_id:'a',zone_id:'q',location:{lat:4.05,lng:9.72}});
  expect(screen.getByRole('textbox').value).toBe('Cafe, Akwa');
  expect(screen.queryByText('Home')).toBeNull();
});

it('uses a fresh device reading for Buy Now and clears the old address while waiting',async()=>{
  const previous=Object.getOwnPropertyDescriptor(navigator,'geolocation');
  const getCurrentPosition=vi.fn();
  Object.defineProperty(navigator,'geolocation',{configurable:true,value:{getCurrentPosition}});
  try {
    get.mockResolvedValueOnce({data:{data:{street:'Station Road',zone:{zone_id:'new',name:'Akwa',city:'Douala'}}}});
    render(<Form compact />);
    fireEvent.click(screen.getByText('Use my current location'));
    expect(spot().location).toBeNull();
    const [success,,options]=getCurrentPosition.mock.calls[0];
    expect(options).toMatchObject({enableHighAccuracy:true,maximumAge:0});
    await act(async()=>success({coords:{latitude:4.0523,longitude:9.7245,accuracy:12}}));
    expect(spot()).toMatchObject({zone_id:'new',place_name:'Station Road',location:{lat:4.0523,lng:9.7245,source:'gps'}});
    expect(screen.getByText(/about 12 m/)).toBeTruthy();
  } finally {
    if(previous) Object.defineProperty(navigator,'geolocation',previous);
    else delete navigator.geolocation;
  }
});
