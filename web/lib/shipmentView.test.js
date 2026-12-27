import { describe, it, expect } from 'vitest';
import { statusInfo, shipmentRow, DASHBOARD_TABS } from './shipmentView';

describe('statusInfo', () => {
  it('gives plain words and a tone for every status', () => {
    expect(statusInfo('pending')).toEqual({ label: 'Waiting for pickup', tone: 'amber' });
    expect(statusInfo('assigned')).toEqual({ label: 'Rider on the way', tone: 'blue' });
    expect(statusInfo('picked_up')).toEqual({ label: 'Picked up', tone: 'blue' });
    expect(statusInfo('out_for_delivery')).toEqual({ label: 'Out for delivery', tone: 'blue' });
    expect(statusInfo('delivered')).toEqual({ label: 'Delivered', tone: 'green' });
    expect(statusInfo('failed')).toEqual({ label: 'Failed', tone: 'red' });
    expect(statusInfo('cancelled')).toEqual({ label: 'Handled by vendor', tone: 'gray' });
  });
  it('falls back to the raw status in words', () => {
    expect(statusInfo('returned_to_sender')).toEqual({ label: 'returned to sender', tone: 'gray' });
    expect(statusInfo(undefined)).toEqual({ label: 'Unknown', tone: 'gray' });
  });
});

describe('shipmentRow', () => {
  it('describes a person-to-person delivery', () => {
    const row = shipmentRow({
      _id: 'abc', tracking_code: 'AUR-1', status: 'pending', price: 1500, payment_status: 'paid',
      pickup_address: { quartier: 'Etoug-Ebe', city: 'Yaoundé' },
      delivery_address: { place_name: 'Simbock Market', city: 'Yaoundé' },
      package_details: { category: 'Documents', weight_tier: 'extra_heavy' },
      scheduled_pickup: '2026-12-27T10:00:00Z',
    });
    expect(row).toMatchObject({
      id: 'abc', code: 'AUR-1', kind: 'Delivery', what: 'Documents · XL',
      from: 'Etoug-Ebe, Yaoundé', to: 'Simbock Market, Yaoundé', fee: 1500, paid: true,
      needsRider: true, when: '2026-12-27T10:00:00Z',
    });
  });
  it('describes a marketplace order and does not ask for a rider once one is set', () => {
    const row = shipmentRow({
      _id: 'def', tracking_code: 'AUR-2', status: 'pending', rider_id: 'r1', price: 2000, payment_status: 'pending',
      vendor_id: { store_name: 'Mama Shop' },
      order_id: { createdAt: '2026-12-26T09:00:00Z', products: [{ name: 'Rice', quantity: 2 }] },
      delivery_address: { quartier: 'Bastos', city: 'Yaoundé' },
    });
    expect(row).toMatchObject({
      kind: 'Order', what: 'Rice x2', from: 'Mama Shop', to: 'Bastos, Yaoundé',
      paid: false, needsRider: false, when: '2026-12-26T09:00:00Z',
    });
  });
  it('never asks for a rider after pickup', () => {
    expect(shipmentRow({ status: 'in_transit' }).needsRider).toBe(false);
  });
  it('copes with missing addresses', () => {
    const row = shipmentRow({ _id: 'x', status: 'pending' });
    expect(row.from).toBe('—');
    expect(row.to).toBe('—');
    expect(row.fee).toBe(null);
  });
});

describe('DASHBOARD_TABS', () => {
  it('maps each tab to a status the API understands', () => {
    expect(DASHBOARD_TABS.map((t) => t.status)).toEqual(['open', 'pending', 'active', 'delivered', 'failed', 'all']);
  });
});
