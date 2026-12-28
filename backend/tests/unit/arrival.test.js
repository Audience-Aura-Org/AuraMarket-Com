import { describe, expect, it } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { estimateArrival } = require('../../services/arrival.service');

const NOW = Date.parse('2026-12-28T12:00:00Z');
const min = (n) => n * 60_000;
const ship = (extra) => ({ status: 'pending', shipment_logs: [], ...extra });

describe('estimateArrival', () => {
  it('uses the rider\'s live route while the delivery is under way', () => {
    const a = estimateArrival(ship({ status: 'in_transit' }), { now: NOW, live: 12, trip: 30 });
    expect(a).toMatchObject({ basis: 'live', minutes: 12, heading_to: 'dropoff', late: false });
    expect(a.at.toISOString()).toBe('2026-12-28T12:12:00.000Z');
  });

  it('keeps the booking promise while nobody has the package and it still holds', () => {
    const a = estimateArrival(ship({ estimated_delivery: new Date(NOW + min(90)) }), { now: NOW, trip: 20 });
    expect(a).toMatchObject({ basis: 'estimate', minutes: 90, heading_to: 'pickup', late: false });
  });

  it('counts a pending delivery from now once its promise has passed, and says it is late', () => {
    const a = estimateArrival(ship({ estimated_delivery: new Date(NOW - min(30)) }), { now: NOW, trip: 20 });
    expect(a).toMatchObject({ basis: 'route', minutes: 10 + 15 + 20, late: true });
  });

  it('starts a scheduled pickup from its time, not from now', () => {
    const a = estimateArrival(ship({ scheduled_pickup: new Date(NOW + min(60)) }), { now: NOW, trip: 20 });
    expect(a.minutes).toBe(60 + 10 + 15 + 20);
  });

  it('counts the road time from pickup once collected, without GPS', () => {
    const a = estimateArrival(ship({ status: 'picked_up', shipment_logs: [{ status: 'picked_up', timestamp: new Date(NOW - min(10)) }] }), { now: NOW, trip: 25 });
    expect(a).toMatchObject({ basis: 'route', minutes: 15 });
  });

  it('never shows an arrival in the past: a few minutes from now, flagged late', () => {
    const a = estimateArrival(ship({ status: 'out_for_delivery', shipment_logs: [{ status: 'picked_up', timestamp: new Date(NOW - min(90)) }] }), { now: NOW, trip: 25 });
    expect(a.minutes).toBe(3);
    expect(a.at.getTime()).toBeGreaterThan(NOW);
    expect(a.late).toBe(true);
  });

  it('flags live arrivals well past the promise as late', () => {
    const a = estimateArrival(ship({ status: 'in_transit', estimated_delivery: new Date(NOW) }), { now: NOW, live: 25 });
    expect(a.late).toBe(true);
    expect(estimateArrival(ship({ status: 'in_transit', estimated_delivery: new Date(NOW) }), { now: NOW, live: 8 }).late).toBe(false);
  });

  it('reports the real delivery time once delivered, and nothing for cancelled ones', () => {
    const done = new Date(NOW - min(5));
    expect(estimateArrival(ship({ status: 'delivered', proof_of_delivery: { timestamp: done } }), { now: NOW })).toMatchObject({ basis: 'delivered', at: done, minutes: 0 });
    expect(estimateArrival(ship({ status: 'cancelled' }), { now: NOW })).toMatchObject({ basis: 'closed', at: null });
  });

  it('falls back to the promise when there are no points to route', () => {
    const a = estimateArrival(ship({ status: 'assigned', estimated_delivery: new Date(NOW + min(40)) }), { now: NOW });
    expect(a).toMatchObject({ basis: 'estimate', minutes: 40 });
  });
});
