import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const m = vi.hoisted(() => ({
  user: null,
  apiGet: vi.fn(),
  ensureGuestSession: vi.fn(),
  clearGuestSession: vi.fn(),
  placeInstantOrder: vi.fn(),
  sendDeliveryDetails: vi.fn(),
  failInstantOrder: vi.fn(),
  collect: vi.fn(),
  poll: vi.fn(),
}));

vi.mock('@/hooks/useAuth', () => ({ useAuthStore: (sel) => sel({ user: m.user }) }));
vi.mock('@/services/api', () => ({ default: { get: (...a) => m.apiGet(...a) } }));
vi.mock('@/lib/guestSession', () => ({ ensureGuestSession: (...a) => m.ensureGuestSession(...a), clearGuestSession: (...a) => m.clearGuestSession(...a) }));
vi.mock('@/lib/instantBuy', () => ({
  authConfigFor: (user) => (user ? {} : { headers: { Authorization: 'Bearer gtok' } }),
  placeInstantOrder: (...a) => m.placeInstantOrder(...a),
  sendDeliveryDetails: (...a) => m.sendDeliveryDetails(...a),
  failInstantOrder: (...a) => m.failInstantOrder(...a),
}));
vi.mock('@/services/paymentProvider', () => ({
  initiateSmartCameroonCollection: (...a) => m.collect(...a),
  pollTransactionStatus: (...a) => m.poll(...a),
  detectCameroonNetwork: () => 'mtn',
}));
vi.mock('@/components/location/AddressField', () => ({
  default: ({ value, onChange }) => (
    <input aria-label="Exact spot" value={value?.landmark || ''} onChange={(e) => onChange({ ...value, landmark: e.target.value, location: { lat: 4.05, lng: 9.7, source: 'pin' }, place_name: 'Total Akwa', quartier: 'Akwa', city: 'Douala', zone_id: 'z1' })} />
  ),
  loadSavedAddresses: () => Promise.resolve(m.user ? [{ _id: 'a1', location:{lat:4.05,lng:9.7}, zone_id:'z1', quartier: 'Akwa', city: 'Douala', landmark_description: 'Blue gate', recipient_name: 'Paul', contact_phone: '677000111', isDefault: true }] : []),
  spotFromSaved: (a) => ({ address_id: a._id, quartier: a.quartier, city: a.city, landmark: a.landmark_description, recipient_name: a.recipient_name, contact_phone: a.contact_phone, location: a.location, zone_id:a.zone_id }),
}));

import InstantBuySheet from './InstantBuySheet';

const item = { productId: 'p1', name: 'Red shoes', price: 10000, image: '/s.png', vendorId: 'v1' };
const firms = [
  { _id: 'f1', company_name: 'FastShip', pricing_mode: 'district', fee_estimate: 1000 },
  { _id: 'f2', company_name: 'FarAway', pricing_mode: 'distance', fee_estimate: 2500 },
];

beforeEach(() => {
  Object.values(m).forEach((fn) => typeof fn === 'function' && fn.mockReset?.());
  m.user = null;
  m.apiGet.mockImplementation((url) => {
    if (url.startsWith('/logistics/zones')) return Promise.resolve({ data: { success: true, data: { zones: [{ _id: 'z1', name: 'Akwa', type: 'quartier' }, { _id: 'z2', name: 'Bonapriso', type: 'quartier' }] } } });
    if (url.startsWith('/logistics/compatible-firms')) return Promise.resolve({ data: { success: true, data: { firms, is_intercity: false } } });
    if (url.startsWith('/payments/fees')) return Promise.resolve({ data: { success: true, data: { collection: { pawapay: { MTN_MOMO_CMR: 0.0175, default: 0.0177 }, payunit: 0.0177, eversend: 0.0142 }, payout: 0.013, fixed: 0 } } });
    return Promise.resolve({ data: {} });
  });
  m.ensureGuestSession.mockResolvedValue({ token: 'gtok', user: { _id: 'g1' } });
  m.placeInstantOrder.mockResolvedValue({ orderIds: ['abcdef123456'] });
  m.collect.mockResolvedValue({ success: true, gateway: 'pawapay', data: { reference: 'r1', gross_amount: 10326 } });
  m.sendDeliveryDetails.mockResolvedValue({ data: { success: true } });
  m.poll.mockImplementation((gw, ref, { onSuccess }) => { setTimeout(() => onSuccess({ data: {} }), 0); return () => {}; });
});
afterEach(cleanup);

const open = () => render(<InstantBuySheet open item={item} quantity={1} onClose={() => {}} />);
const fillAddressAndPay = async ({ phone = '677123456', spot = 'Blue gate' } = {}) => {
  fireEvent.change(await screen.findByLabelText('Exact spot'), { target: { value: spot } });
  fireEvent.change(screen.getByLabelText('Mobile Money number'), { target: { value: phone } });
  fireEvent.click(await screen.findByRole('button', { name: /^Pay / }));
};

describe('InstantBuySheet', () => {
  it('guest: gives the address before paying; the seller delivers; no details step after', async () => {
    open();
    fireEvent.click(await screen.findByText('Add recipient details (optional)'));
    fireEvent.change(await screen.findByLabelText('Your name'), { target: { value: 'Marie Ngo' } });
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '699000111' } });
    await fillAddressAndPay();
    await screen.findByText('Order placed');
    expect(screen.getByText(/Payment confirmed · 10[\s,. ]?326 XAF/)).toBeTruthy();
    expect(m.ensureGuestSession).toHaveBeenCalled();
    expect(m.placeInstantOrder.mock.calls[0][0]).toMatchObject({
      productId: 'p1', quantity: 1, phone: '677123456', escrow: false,
      address: { quartier: 'Akwa', zone_id: 'z1', city: 'Douala', place_name: 'Total Akwa', landmark: 'Blue gate', full_name: 'Marie Ngo', phone: '699000111' },
    });
    expect(m.placeInstantOrder.mock.calls[0][1]).toEqual({ headers: { Authorization: 'Bearer gtok' } });
    expect(m.collect.mock.calls[0][0]).toMatchObject({ phone: '677123456', order_ids: ['abcdef123456'] });
    expect(m.sendDeliveryDetails).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Create an account to keep your orders' })).toBeTruthy();
  });

  it('cannot pay until an address is chosen; the contact phone falls back to the MoMo number', async () => {
    open();
    fireEvent.change(await screen.findByLabelText('Mobile Money number'), { target: { value: '677123456' } });
    expect(screen.getByRole('button', { name: /^Pay / }).disabled).toBe(true);
    expect(screen.getByText('Choose where to deliver to continue.')).toBeTruthy();
    await fillAddressAndPay();
    await screen.findByText('Order placed');
    expect(m.placeInstantOrder.mock.calls[0][0].address.phone).toBe('677123456');
  });

  it('seller delivers: no delivery company choice, checkout offered for one', async () => {
    open();
    expect(await screen.findByText('Seller delivers.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to checkout' }).getAttribute('href')).toBe('/checkout?productId=p1&quantity=1');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByLabelText('Delivery area')).toBeNull();
  });

  it('escrow switch: off by default, sent with the order when on', async () => {
    open();
    const sw = await screen.findByRole('switch', { name: /Protect with escrow/ });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    await fillAddressAndPay();
    await screen.findByText('Order placed');
    expect(m.placeInstantOrder.mock.calls[0][0].escrow).toBe(true);
    expect(screen.getByText('Held in escrow until you confirm delivery.')).toBeTruthy();
  });

  it('signed-in: starts from the saved default address', async () => {
    m.user = { _id: 'u1', name: 'Paul', phone: '677000111' };
    open();
    await waitFor(() => expect(screen.getByLabelText('Exact spot').value).toBe('Blue gate'));
    fireEvent.click(await screen.findByRole('button', { name: /^Pay / }));
    await screen.findByText('Order placed');
    expect(m.ensureGuestSession).not.toHaveBeenCalled();
    expect(m.placeInstantOrder.mock.calls[0][0]).toMatchObject({ phone: '677000111', address: { quartier: 'Akwa', location:{lat:4.05,lng:9.7}, landmark: 'Blue gate', full_name: 'Paul', phone: '677000111' } });
    expect(m.placeInstantOrder.mock.calls[0][1]).toEqual({});
  });

  it('payment failure: shows the reason, releases the order and offers Try again', async () => {
    m.poll.mockImplementation((gw, ref, { onFailed }) => { setTimeout(() => onFailed({ reason: 'Not enough balance' }), 0); return () => {}; });
    open();
    await fillAddressAndPay();
    await screen.findByText('Not enough balance');
    expect(m.failInstantOrder).toHaveBeenCalledWith(['abcdef123456'], expect.any(String), { headers: { Authorization: 'Bearer gtok' } });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('the buyer can cancel while waiting: polling stops, the sheet closes, the payment is not marked failed', async () => {
    const stop = vi.fn();
    const onClose = vi.fn();
    m.poll.mockImplementation(() => stop); // never resolves: the prompt is still on the phone
    render(<InstantBuySheet open item={item} quantity={1} onClose={onClose} />);
    await fillAddressAndPay();
    await screen.findByText('Approve the prompt on your phone');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText(/Do not approve the prompt on your phone/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep waiting' }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, cancel' }));
    expect(stop).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
    // A late approval must still settle the order, so nothing is rejected here.
    expect(m.failInstantOrder).not.toHaveBeenCalled();
  });

  it('replaces a guest session the server no longer accepts, once', async () => {
    m.placeInstantOrder.mockRejectedValueOnce({ response: { status: 401 } }).mockResolvedValueOnce({ orderIds: ['abcdef123456'] });
    open();
    await fillAddressAndPay();
    await screen.findByText('Order placed');
    expect(m.clearGuestSession).toHaveBeenCalledTimes(1);
    expect(m.ensureGuestSession).toHaveBeenCalledTimes(2);
    expect(m.placeInstantOrder).toHaveBeenCalledTimes(2);
  });
});
