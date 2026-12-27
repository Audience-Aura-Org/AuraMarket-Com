import { describe, expect, it } from 'vitest';
import { swapStops, sortQuotes, missingStop } from './deliveryTrip';

describe('delivery trip', () => {
  it('moves the pin, person and directions together and keeps payment details', () => {
    const trip = { pickup_name: 'Ann', pickup_location: { lat: 4, lng: 10 }, pickup_landmark: 'Blue door',
      pickup_address_id: 'home', dropoff_name: 'Bea', momo_phone: '679650973' };
    const reversed = swapStops(trip);
    expect(reversed).toMatchObject({ dropoff_name: 'Ann', dropoff_location: trip.pickup_location,
      dropoff_landmark: 'Blue door', dropoff_address_id: 'home', pickup_name: 'Bea', momo_phone: trip.momo_phone });
    expect(swapStops(reversed)).toMatchObject(trip);
  });

  it('keeps a pin without a resolved zone out of quotes', () => {
    expect(missingStop({ pickup_name: 'Ann', pickup_phone: '678', pickup_location: {lat:4,lng:10} }, 'pickup')).toEqual(['a supported address']);
  });

  it('places missing times last and sorts price without changing the selected quote', () => {
    const quotes = [{price: 400}, {price: 600, estimated_delivery_minutes: 30}, {price: 700, estimated_delivery_minutes: 20}];
    expect(sortQuotes(quotes, 'fast').map(q => q.price)).toEqual([700,600,400]);
    expect(sortQuotes(quotes, 'price')[0]).toBe(quotes[0]);
  });
});
