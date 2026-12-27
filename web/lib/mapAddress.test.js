import { expect, it } from 'vitest';
import { mapAddress } from './mapAddress';

it('understands coordinates and explicit pins in Maps links', () => {
  const point = { lat: 4.05, lng: 9.72 };
  for (const q of ['4.05, 9.72','https://www.google.com/maps/dir/?api=1&destination=4.05%2C9.72','https://www.google.com/maps/search/?api=1&query=4.05%2C9.72',
    'https://maps.apple.com/?ll=4.05,9.72','https://www.google.com/maps/place/name/@4,9,16z/data=!3d4.05!4d9.72']) {
    expect(mapAddress(q)).toEqual(point);
  }
});

it('never treats a camera centre, non-map URL or unsupported region as a pin', () => {
  for (const q of ['https://www.google.com/maps/@4,9,16z','https://example.com/?q=4,9','48.85, 2.35','Simbock']) {
    expect(mapAddress(q)).toBeNull();
  }
});
