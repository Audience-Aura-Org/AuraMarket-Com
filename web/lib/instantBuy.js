/**
 * Instant Buy Now: order calls made by the Buy Now popup. They reuse the
 * normal checkout endpoints. The seller delivers to the address the buyer gives
 * before paying; buyers who want a delivery company use full checkout.
 */
import api from '@/services/api';
import { getGuestSession } from '@/lib/guestSession';

const VENDOR_MANAGED = 'vendor_managed';

/** Request config for the popup: nothing for signed-in users, the guest token otherwise. */
export const authConfigFor = (user) => {
  if (user) return {};
  const guest = getGuestSession();
  return guest ? { headers: { Authorization: `Bearer ${guest.token}` } } : {};
};

const newKey = () => (globalThis.crypto?.randomUUID?.() || `ib-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * The seller delivers to the address given before paying. With `escrow`, the
 * money is held until the buyer confirms delivery (the escrow fee comes out of
 * the seller's share, so the buyer's total is unchanged).
 *
 * @param {{ productId, quantity, variant?, selected_options?, phone, escrow?,
 *           address: { quartier, city?, zone_id?, place_name?, landmark?, location?, full_name?, phone? } | null,
 *           fulfilment_type?, scheduled_for? }} input
 * @returns {Promise<{ orderIds: string[] }>}
 */
export const placeInstantOrder = async ({
  productId, quantity = 1, variant, selected_options = [], address = null, escrow = false,
  phone, fulfilment_type, scheduled_for,
}, config = {}) => {
  const a = address || {};
  const payload = {
    shipping_address: {
      quartier: a.quartier || undefined,
      city: a.city || undefined,
      zone_id: a.zone_id || undefined,
      place_name: a.place_name || undefined,
      landmark: a.landmark || undefined,
      location: a.location || undefined,
      full_name: a.full_name || undefined,
      phone: a.phone || phone,
    },
    escrow_enabled: Boolean(escrow),
    payment_method: 'pawapay',
    shipping_method: VENDOR_MANAGED,
    logistics_company_id: null,
    delivery_quartier: a.quartier || undefined,
    items: [{ product_id: productId, quantity, variant, selected_options }],
    ...(fulfilment_type ? { fulfilment_type } : {}),
    ...(scheduled_for ? { scheduled_for } : {}),
  };
  const res = await api.post('/orders/cart-split', payload, {
    ...config,
    headers: { ...(config.headers || {}), 'Idempotency-Key': newKey() },
  });
  if (!res.data?.success) throw new Error(res.data?.message || 'Could not create the order.');
  return { orderIds: res.data.data.orderIds };
};

/** Name, phone and exact spot after payment. */
export const sendDeliveryDetails = (orderId, details, config = {}) =>
  api.patch(`/orders/${orderId}/delivery-details`, details, config);

/** The payment did not go through: release the unpaid order. */
export const failInstantOrder = (orderIds, reason, config = {}) =>
  api.post('/payments/checkout/failed', { order_ids: orderIds, reason }, config).catch(() => null);
