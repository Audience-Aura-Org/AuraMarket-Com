// Plain-language view of a shipment for the agency screens.
import { summarizeLineItems } from './logistics';

const STATUS = {
  pending: ['Waiting for pickup', 'amber'],
  assigned: ['Rider on the way', 'blue'],
  picked_up: ['Picked up', 'blue'],
  in_transit: ['On the road', 'blue'],
  out_for_delivery: ['Out for delivery', 'blue'],
  delivered: ['Delivered', 'green'],
  failed: ['Failed', 'red'],
  cancelled: ['Handled by vendor', 'gray'],
};

export function statusInfo(status) {
  const known = STATUS[status];
  if (known) return { label: known[0], tone: known[1] };
  return { label: status ? String(status).replace(/_/g, ' ') : 'Unknown', tone: 'gray' };
}

const place = (a) => {
  if (!a) return '—';
  const spot = a.place_name || a.quartier || a.landmark;
  return [spot, a.city].filter(Boolean).join(', ') || a.region || '—';
};

const PRE_PICKUP = new Set(['pending', 'assigned']);
const SIZE = { light: 'Small', medium: 'Medium', heavy: 'Large', extra_heavy: 'XL' };

export function shipmentRow(s) {
  const order = s.order_id && typeof s.order_id === 'object' ? s.order_id : null;
  const pkg = s.package_details;
  return {
    id: s._id,
    code: s.tracking_code || (s._id ? `#${String(s._id).slice(-8).toUpperCase()}` : '—'),
    status: s.status,
    kind: order ? 'Order' : 'Delivery',
    what: order
      ? summarizeLineItems(order)
      : pkg ? [pkg.category || 'Package', pkg.weight_tier && (SIZE[pkg.weight_tier] || pkg.weight_tier.replace(/_/g, ' '))].filter(Boolean).join(' · ') : 'Package',
    from: order ? (s.vendor_id?.store_name || place(s.pickup_address)) : place(s.pickup_address),
    to: place(s.delivery_address),
    fee: typeof s.price === 'number' ? s.price : null,
    paid: s.payment_status === 'paid',
    needsRider: s.status === 'pending' && !s.rider_id,
    when: (order ? order.createdAt : s.scheduled_pickup) || s.createdAt || null,
    prePickup: PRE_PICKUP.has(s.status),
  };
}

export const DASHBOARD_TABS = [
  { key: 'open', label: 'Active', status: 'open' },
  { key: 'pending', label: 'To pick up', status: 'pending' },
  { key: 'active', label: 'On the road', status: 'active' },
  { key: 'delivered', label: 'Delivered', status: 'delivered' },
  { key: 'failed', label: 'Problems', status: 'failed' },
  { key: 'all', label: 'All', status: 'all' },
];

const firstName = (rider) => (rider && typeof rider === 'object' && rider.name ? rider.name.trim().split(/\s+/)[0] : null);
const ON_ROAD = new Set(['assigned', 'picked_up', 'in_transit', 'out_for_delivery']);

/** Which "what to do" group a shipment belongs to on the agency's shipments page. */
export function shipmentGroup(s) {
  if (s.status === 'pending') return s.rider_id ? 'on_road' : 'needs_rider';
  if (ON_ROAD.has(s.status)) return 'on_road';
  if (s.status === 'delivered' || s.status === 'failed') return s.status;
  return 'other';
}

/** One plain line saying what is happening with a shipment right now. */
export function shipmentSentence(s) {
  const rider = firstName(s.rider_id);
  const origin = shipmentRow(s).from;
  const from = origin && origin !== '—' ? ` · from ${origin}` : '';
  const unpaid = typeof s.price === 'number' && s.payment_status !== 'paid' ? ' · not paid yet' : '';
  switch (s.status) {
    case 'pending': return `${rider ? `Offered to ${rider}` : 'No rider yet'}${from}`;
    case 'assigned': return `${rider || 'The rider'} is going to pick up${from}${unpaid}`;
    case 'picked_up':
    case 'in_transit': return `${rider || 'The rider'} has it · on the road${unpaid}`;
    case 'out_for_delivery': return `${rider || 'The rider'} is delivering${unpaid}`;
    case 'delivered': return s.proof_of_delivery?.receiver_name ? `Received by ${s.proof_of_delivery.receiver_name}` : 'Delivered';
    case 'failed': return s.failure_reason ? `Failed · ${String(s.failure_reason).replace(/_/g, ' ')}` : 'Failed';
    default: return statusInfo(s.status).label;
  }
}
