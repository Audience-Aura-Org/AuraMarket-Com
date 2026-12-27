import { afterEach, expect, it, vi } from 'vitest';
import { createVehicleMarker } from './vehicleMarker';

class Marker {
  setLngLat([lng, lat]) { this.point = { lng, lat }; }
  remove() {}
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('continues an interrupted ride from the displayed position and ignores late fixes', () => {
  let step;
  vi.spyOn(performance, 'now').mockReturnValue(100);
  vi.stubGlobal('requestAnimationFrame', fn => { step = fn; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const bike = createVehicleMarker({ Marker });
  const fix = (lng, seconds) => ({lat:4, lng, at:new Date(1700000000000 + seconds*1000).toISOString()});
  bike.moveTo(fix(9,0)).moveTo(fix(9.001,5));
  step(2225);
  expect(bike.marker.point.lng).toBeCloseTo(9.0005,6);
  bike.moveTo(fix(9.002,10));
  step(100);
  expect(bike.marker.point.lng).toBeCloseTo(9.0005,6);
  bike.moveTo(fix(9,7));
  step(4350);
  expect(bike.marker.point.lng).toBeCloseTo(9.002,6);
  bike.remove();
});

it('does not animate across town after losing signal', () => {
  const bike = createVehicleMarker({ Marker });
  bike.moveTo({lat:4,lng:9}).moveTo({lat:4.1,lng:9.1});
  expect(bike.marker.point).toEqual({lat:4.1,lng:9.1});
  bike.remove();
});
