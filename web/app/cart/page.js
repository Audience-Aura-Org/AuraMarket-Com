"use client";

import { useState, useEffect, useRef, useMemo } from 'react';
import Link from 'next/link';
import {
  Trash2, Plus, Minus, ArrowRight,
  ShoppingBag, ShieldCheck, Truck, Tag,
  X, Loader2, CheckCircle2, ChevronLeft,
  AlertTriangle, Store, MessageSquare, Banknote
} from 'lucide-react';
import api from '@/services/api';
import { useRouter } from 'next/navigation';
import { cartStore } from '@/services/cartStore';
import LoadingSpinner from '@/components/common/LoadingSpinner';
import { useChat } from '@/context/ChatContext';
import { formatVariantLabel } from '@/utils/variants';
import { useAuthStore } from '@/hooks/useAuth';

export default function CartPage() {
  const router = useRouter();
  const { openChat } = useChat();
  const { user } = useAuthStore();
  const [cartItems, setCartItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [couponCode, setCouponCode] = useState('');
  const [coupon, setCoupon]  = useState(null);
  const [couponLoading, setCouponLoading] = useState(false);
  const [couponError, setCouponError] = useState('');
  const [vendorMinimums, setVendorMinimums] = useState({});
  // null = no user location / unknown
  // { fee: number } = logistics firm found with a price for this quartier
  // { fee: null, vendorManaged: true } = no logistics firm covers this area
  const [deliveryInfo, setDeliveryInfo] = useState(null);

  useEffect(() => {
    setLoading(true);
    const unsubscribe = cartStore.subscribe((snapshot) => {
      setCartItems(snapshot.items);
      setLoading(false);
    });
    cartStore.refresh();
    return unsubscribe;
  }, []); // stable — no deps change this logic

  // Separate redirect: only fires after initial load resolves
  useEffect(() => {
    if (!loading && cartItems.length === 0) {
      router.push('/overtime');
    }
  }, [loading, cartItems.length, router]);

  // Fetch minimum order amounts from each vendor's store page
  // (cart API doesn't deeply populate vendor_id.store.minimum_order_amount)
  useEffect(() => {
    if (!cartItems.length) return;
    const vendorIds = [...new Set(cartItems.map(i => i.vendor_id).filter(Boolean))];
    if (!vendorIds.length) return;
    vendorIds.forEach(vid => {
      // nocache: bypass the 3-day offline localStorage cache so we get the current minimum_order_amount
      api.get(`/vendors/stores/${vid}`, { params: { nocache: '1' } })
        .then(res => {
          const min = Number(res.data?.data?.store?.minimum_order_amount) || 0;
          if (min > 0) setVendorMinimums(prev => ({ ...prev, [String(vid)]: min }));
        })
        .catch(() => {});
    });
  }, [cartItems.length]); // re-run when item count changes (vendor set may change)

  // Fetch delivery info: price only shown when a logistics firm actually serves this quartier
  useEffect(() => {
    const quartier = user?.location?.quartier;
    if (!quartier || !cartItems.length) { setDeliveryInfo(null); return; }
    const vendorIds = [...new Set(cartItems.map(i => i.vendor_id).filter(Boolean))].join(',');
    if (!vendorIds) return;
    const params = new URLSearchParams({ vendor_ids: vendorIds, quartier });
    api.get(`/logistics/compatible-firms?${params.toString()}`)
      .then(res => {
        const firms = res.data?.data?.firms || [];
        if (firms.length === 0) {
          // No logistics company covers this quartier — vendor handles their own delivery
          setDeliveryInfo({ fee: null, vendorManaged: true });
        } else {
          const cheapest = firms[0];
          setDeliveryInfo({ fee: cheapest?.total_fee_estimate ?? null, vendorManaged: false });
        }
      })
      .catch(() => setDeliveryInfo(null));
  }, [user?.location?.quartier, cartItems.length]);

  const updateCartQty = async (id, delta) => {
    cartStore.startMutation();
    cartStore.optimisticUpdateQty(id, delta);
    try {
      const res = await api.patch('/cart/item', { item_id: id, quantity_delta: delta });
      if (res.data?.success) {
        cartStore.setCart(res.data.data.cart);
      }
    } catch (err) {
      console.error('Failed updating cart item', err);
      cartStore.refresh();
    } finally {
      cartStore.endMutation();
    }
  };

  const removeCartItem = async (id) => {
    cartStore.startMutation();
    const prev = cartStore.optimisticRemove(id);
    try {
      const res = await api.delete('/cart/item', { data: { item_id: id } });
      if (res.data?.success) {
        cartStore.setCart(res.data.data.cart);
      } else {
        throw new Error('Failed to remove item');
      }
    } catch (err) {
      console.error('Failed removing cart item', err);
      cartStore.rollback(prev);
    } finally {
      cartStore.endMutation();
    }
  };

  const applyCoupon = async () => {
    if (!couponCode.trim()) return;
    setCouponLoading(true);
    setCouponError('');
    try {
      const res = await api.post('/coupons/apply', { code: couponCode.trim() });
      if (res.data.success) {
        setCoupon(res.data.data.coupon);
      } else {
        setCouponError(res.data.message || 'Invalid coupon code');
      }
    } catch (err) {
      setCouponError(err.response?.data?.message || 'Could not apply coupon');
    } finally {
      setCouponLoading(false);
    }
  };

  const removeCoupon = () => { setCoupon(null); setCouponCode(''); setCouponError(''); };

  const subtotal = cartItems.reduce((acc, item) => acc + (item.price * item.quantity), 0);
  const discount = coupon ? (coupon.type === 'percent' ? Math.round(subtotal * coupon.discount / 100) : coupon.discount) : 0;
  const total = subtotal - discount;

  // Per-vendor minimum order checks
  // vendorMinimums (fetched from store API) takes priority over cart-item field
  const vendorGroups = useMemo(() => {
    const map = new Map();
    cartItems.forEach(item => {
      const vid = String(item.vendor_id || 'unknown');
      if (!map.has(vid)) {
        const fetched = vendorMinimums[vid] || 0;
        const fallback = Number(item.vendor_minimum_order_amount) || 0;
        map.set(vid, {
          vendor_id: vid,
          vendor_name: item.vendor_name,
          subtotal: 0,
          minimum: fetched || fallback,
        });
      }
      map.get(vid).subtotal += item.price * item.quantity;
    });
    return Array.from(map.values());
  }, [cartItems, vendorMinimums]);

  const minimumErrors = vendorGroups.filter(g => g.minimum > 0 && g.subtotal < g.minimum);
  const hasMinimumErrors = minimumErrors.length > 0;

  if (loading) return <LoadingSpinner />;

  if (cartItems.length === 0) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 bg-[var(--bg-secondary)] text-[var(--text-primary)] font-poppins">
        <div className="size-24 rounded-3xl bg-[var(--bg-primary)] border border-[var(--glass-border)] flex items-center justify-center mb-6 shadow-lg">
          <ShoppingBag className="w-10 h-10 text-[var(--text-secondary)]/30" />
        </div>
        <h1 className="text-2xl sm:text-3xl  font-bold mb-2 tracking-tight">Your cart is empty</h1>
        <p className="text-[var(--text-secondary)] mb-8 max-w-xs text-center text-sm">Add products to continue to checkout.</p>
            <Link href="/overtime" className="px-8 py-3 bg-[var(--text-primary)] text-[var(--bg-primary)]  font-semibold text-fs-11 lg:text-fs-12 tracking-tight rounded-xl hover:bg-[var(--accent)] hover:text-white transition-all shadow-lg active:scale-95 ">
               Browse products
            </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg-secondary)] text-[var(--text-primary)] selection:bg-[var(--accent)]/30 overflow-x-hidden transition-colors duration-500 font-poppins md:pt-0">
      <div className="fixed top-[-10%] right-[-10%] w-[600px] h-[600px] bg-[var(--accent)]/10 rounded-full blur-[120px] pointer-events-none"></div>
      <div className="fixed bottom-0 left-0 w-[500px] h-[500px] bg-[var(--accent-light)]/5 rounded-full blur-[100px] pointer-events-none"></div>

      <main className="w-full px-4 sm:px-6 lg:px-20 py-6 sm:py-8 relative z-10">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-5 sm:mb-8">
          <div>
            <Link href="/overtime" className="flex items-center gap-2 text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors text-fs-11 lg:text-fs-12 md:text-xs  font-semibold tracking-tight mb-3 md:mb-4 ">
              <ChevronLeft className="w-3.5 h-3.5" /> Continue exploring
            </Link>
            <h1 className="text-3xl sm:text-4xl md:text-6xl  font-bold tracking-tight leading-none text-balance">
              Your <span className="text-[var(--accent)]">Cart</span>
            </h1>
          </div>
          <div className="px-3 md:px-4 py-1.5 glass-panel rounded-full border border-[var(--glass-border)] bg-[var(--bg-primary)]/50 flex items-center gap-2 shadow-sm self-start md:self-auto">
             <span className="size-1.5 md:size-2 rounded-full bg-emerald-500 animate-pulse"></span>
             <span className="text-fs-11 lg:text-fs-12  font-semibold tracking-tight text-[var(--text-primary)] ">{cartItems.reduce((s, i) => s + i.quantity, 0)} Items</span>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10">
          <div className="lg:col-span-8 space-y-4">
            {cartItems.map((item, idx) => (
              <div key={`${item.id || item.productId || item.name}-${idx}`} className="p-3 sm:p-4 rounded-3xl bg-[var(--bg-primary)] border border-[var(--glass-border)] flex flex-col sm:flex-row gap-3 sm:gap-4 hover:border-[var(--accent)]/30 transition-all duration-300 group glass-panel shadow-sm">
                <div className="w-full sm:w-28 h-28 sm:h-28 rounded-2xl overflow-hidden bg-[var(--bg-secondary)] border border-[var(--glass-border)] flex-shrink-0 relative">
                  {item.image ? (
                    <img src={item.image} loading="lazy" className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-110" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[var(--text-secondary)] opacity-30 text-3xl font-black select-none">
                      {(item.name || '?')[0].toUpperCase()}
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-[var(--bg-secondary)]/60 to-transparent opacity-0 group-hover:opacity-100 transition-opacity"></div>
                </div>

                <div className="flex-1 flex flex-col justify-between py-1">
                  <div>
                    <div className="flex justify-between items-start mb-1 gap-2">
                      <h3 className="text-sm sm:text-lg font-bold text-[var(--text-primary)] leading-tight group-hover:text-[var(--accent)] transition-colors line-clamp-2">{item.name}</h3>
                      <button
                        onClick={() => removeCartItem(item.id)}
                        className="text-[var(--text-secondary)] hover:text-red-500 transition-colors p-2 bg-[var(--bg-secondary)] rounded-lg border border-[var(--glass-border)] shadow-sm hover:border-red-500/30 shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <p className="text-fs-11 lg:text-fs-12 font-semibold text-[var(--text-secondary)] tracking-tight mb-2">
                      Sold by <span className="text-[var(--accent)]">{item.vendor_name}</span>
                    </p>
                    {item.variant && (
                      <p className="text-fs-10 font-semibold text-[var(--accent)]/85 mb-3 leading-relaxed">
                        {formatVariantLabel(item.variant)}
                      </p>
                    )}
                  </div>

                  {/* Price + qty stepper */}
                  <div className="flex items-center justify-between mt-2">
                    <div className="flex items-baseline gap-2">
                      <span className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] font-mono">{item.price.toLocaleString()} XAF</span>
                      {item.compare_at_price && Number(item.compare_at_price) > Number(item.price) && (
                        <span className="text-xs font-semibold text-[var(--text-secondary)] line-through font-mono opacity-50">
                          {Number(item.compare_at_price).toLocaleString()} XAF
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 bg-[var(--bg-secondary)] p-1.5 px-3 rounded-xl border border-[var(--glass-border)] shadow-inner">
                      <button onClick={() => updateCartQty(item.id, -1)} className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"><Minus className="w-4 h-4" /></button>
                      <span className="font-bold text-base w-5 text-center">{item.quantity}</span>
                      <button onClick={() => updateCartQty(item.id, 1)} className="text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors"><Plus className="w-4 h-4" /></button>
                    </div>
                  </div>

                  {/* ── 3 action buttons — same style as shop/ProductCard ── */}
                  <div className="grid grid-cols-3 items-center gap-1 md:gap-1.5 mt-3 pt-3 border-t border-[var(--glass-border)]">
                    {/* Add to Cart (primary — accent) */}
                    <button
                      onClick={() => updateCartQty(item.id, 1)}
                      title="Add one more"
                      className="h-8 md:h-9 rounded-lg md:rounded-xl bg-[var(--accent)] text-white flex items-center justify-center gap-1 text-fs-9 md:text-fs-10 font-bold shadow-lg shadow-[var(--accent)]/25 hover:brightness-110 active:scale-95 transition-all px-1"
                    >
                      <Plus strokeWidth={3} className="size-3 md:size-3.5 shrink-0" />
                    </button>

                    {/* Message vendor (icon only) */}
                    <button
                      type="button"
                      title="Message vendor"
                      onClick={() => {
                        const pid = item.id || item.productId;
                        const productRef = pid != null
                          ? { _id: pid, name: item.name, price: item.price, images: item.image ? [{ url: item.image }] : [] }
                          : null;
                        openChat(item.vendor_id || null, productRef, null, false);
                      }}
                      className="h-8 md:h-9 rounded-lg md:rounded-xl bg-[var(--bg-secondary)] border border-[var(--glass-border)] text-[var(--text-secondary)] flex items-center justify-center hover:border-[var(--accent)]/40 hover:text-[var(--accent)] active:scale-95 transition-all"
                    >
                      <MessageSquare className="size-3.5 md:size-4 shrink-0" />
                    </button>

                    {/* Buy Now (secondary) */}
                    <Link
                      href="/checkout"
                      className="h-8 md:h-9 rounded-lg md:rounded-xl bg-[var(--bg-secondary)] border border-[var(--glass-border)] text-[var(--text-primary)] flex items-center justify-center gap-1 text-fs-9 md:text-fs-10 font-bold hover:border-[var(--accent)]/40 hover:text-[var(--accent)] active:scale-95 transition-all px-1"
                    >
                      <Banknote className="size-3.5 md:size-4 shrink-0" aria-hidden="true" /><span className="truncate">Buy Now</span>
                    </Link>
                  </div>
                </div>
              </div>
            ))}

            {/* Per-vendor minimum order warnings */}
            {hasMinimumErrors && (
              minimumErrors.length === 1 ? (
                // Single vendor — full card
                (() => {
                  const g = minimumErrors[0];
                  const needed = g.minimum - g.subtotal;
                  const pct = Math.min(100, Math.round((g.subtotal / g.minimum) * 100));
                  return (
                    <div key={g.vendor_id} className="p-4 rounded-2xl bg-amber-500/8 border border-amber-500/25">
                      <div className="flex items-start gap-3 mb-3">
                        <div className="size-8 rounded-xl bg-amber-500/15 flex items-center justify-center shrink-0 mt-0.5">
                          <AlertTriangle className="size-4 text-amber-500" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-fs-12 font-bold text-[var(--text-primary)] tracking-tight">
                            Minimum order not met — {g.vendor_name}
                          </p>
                          <p className="text-fs-11 font-medium text-[var(--text-secondary)] mt-0.5">
                            Add <span className="font-bold text-amber-500">{needed.toLocaleString()} XAF</span> more from this store to continue
                          </p>
                        </div>
                      </div>
                      <div className="mb-2.5">
                        <div className="h-1.5 rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                          <div className="h-full rounded-full bg-amber-500 transition-all duration-500" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="flex justify-between mt-1.5">
                          <span className="text-fs-10 font-semibold text-[var(--text-secondary)]">{g.subtotal.toLocaleString()} XAF</span>
                          <span className="text-fs-10 font-semibold text-[var(--text-secondary)]">Min. {g.minimum.toLocaleString()} XAF</span>
                        </div>
                      </div>
                      <Link href={`/stores/${g.vendor_id}`} className="inline-flex items-center gap-1.5 text-fs-11 font-bold text-amber-600 hover:text-amber-500 transition-colors">
                        <Store className="size-3" /> Browse {g.vendor_name}
                      </Link>
                    </div>
                  );
                })()
              ) : (
                // Multiple vendors — compact summarized block
                <div className="p-4 rounded-2xl bg-amber-500/8 border border-amber-500/25">
                  <div className="flex items-center gap-2 mb-3">
                    <div className="size-7 rounded-xl bg-amber-500/15 flex items-center justify-center shrink-0">
                      <AlertTriangle className="size-3.5 text-amber-500" />
                    </div>
                    <p className="text-fs-12 font-bold text-[var(--text-primary)] tracking-tight">
                      {minimumErrors.length} stores have unmet minimum orders
                    </p>
                  </div>
                  <div className="space-y-2.5">
                    {minimumErrors.map(g => {
                      const pct = Math.min(100, Math.round((g.subtotal / g.minimum) * 100));
                      const needed = g.minimum - g.subtotal;
                      return (
                        <div key={g.vendor_id}>
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-fs-10 font-bold text-amber-600 truncate max-w-[55%]">{g.vendor_name}</span>
                            <span className="text-fs-10 font-semibold text-[var(--text-secondary)] font-mono">+{needed.toLocaleString()} XAF</span>
                          </div>
                          <div className="h-1 rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                            <div className="h-full rounded-full bg-amber-500 transition-all duration-500" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )
            )}

            <div className="p-4 rounded-2xl bg-[var(--accent)]/5 border border-[var(--accent)]/10 flex items-center gap-4 shadow-inner">
              <div className="size-10 rounded-xl bg-[var(--accent)] flex items-center justify-center text-white shadow-[0_0_20px_rgba(22,101,52,0.25)] flex-shrink-0">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div className="flex-1">
                <h4 className=" font-bold text-[var(--text-primary)] text-sm tracking-tight">Escrow protection</h4>
                <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">Payment is released only after delivery is confirmed.</p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-4 lg:sticky lg:top-32 h-fit">
            <div className="glass-panel p-4 sm:p-6 lg:p-8 rounded-3xl border border-[var(--glass-border)] shadow-3xl bg-[var(--bg-primary)]/80 backdrop-blur-3xl relative overflow-hidden group">
              <div className="absolute top-0 right-0 w-32 h-32 bg-[var(--accent)]/10 rounded-full blur-3xl pointer-events-none group-hover:bg-[var(--accent)]/20 transition-all duration-700"></div>
              
              <h2 className="text-xl  font-bold mb-5 tracking-tight">Order summary</h2>
              
              <div className="space-y-4 mb-6">
                {coupon ? (
                  <div className="flex items-center justify-between p-4 bg-emerald-500/10 border border-emerald-500/20 rounded-2xl animate-in zoom-in-95 duration-300 shadow-sm">
                    <div className="flex items-center gap-2">
                       <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                       <span className=" font-semibold text-emerald-700 text-fs-11 lg:text-fs-12 tracking-tight ">Code {coupon.code} active</span>
                    </div>
                    <button onClick={removeCoupon} className="text-[var(--text-secondary)] hover:text-red-500 transition-colors"><X className="w-4 h-4" /></button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex gap-2">
                       <div className="relative flex-1">
                          <Tag className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-secondary)]" />
                          <input
                            value={couponCode}
                            onChange={e => { setCouponCode(e.target.value.toUpperCase()); setCouponError(''); }}
                            onKeyDown={e => e.key === 'Enter' && applyCoupon()}
                            placeholder="Promo code"
                            className="w-full pl-11 pr-4 py-3 rounded-xl bg-[var(--bg-secondary)] border border-[var(--glass-border)] text-fs-11 lg:text-fs-12  font-semibold tracking-tight text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 transition-all  shadow-inner"
                          />
                       </div>
                       <button
                         onClick={applyCoupon}
                         disabled={couponLoading || !couponCode.trim()}
                         className="px-5 py-3 bg-[var(--bg-primary)] border border-[var(--glass-border)] hover:bg-[var(--bg-secondary)] text-[var(--text-primary)]  font-semibold rounded-xl text-fs-11 lg:text-fs-12 tracking-tight disabled:opacity-50 transition-all  shadow-sm"
                       >
                         {couponLoading ? <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" /> : 'Apply'}
                       </button>
                    </div>
                    {couponError && <p className="text-fs-11 lg:text-fs-12  font-semibold text-red-500 ml-1 tracking-tighter ">{couponError}</p>}
                  </div>
                )}
              </div>

              <div className="space-y-3 mb-6">
                <div className="flex justify-between text-[var(--text-secondary)] text-fs-11 lg:text-fs-12  font-semibold tracking-tight ">
                  <span>Subtotal</span>
                  <span className="text-[var(--text-primary)] font-mono  font-bold">{subtotal.toLocaleString()} XAF</span>
                </div>
                {discount > 0 && (
                  <div className="flex justify-between text-emerald-600 text-fs-11 lg:text-fs-12  font-semibold tracking-tight ">
                    <span>Aura discount</span>
                    <span className="font-mono  font-bold">- {discount.toLocaleString()} XAF</span>
                  </div>
                )}
                <div className="flex justify-between text-[var(--text-secondary)] text-fs-11 lg:text-fs-12 font-semibold tracking-tight">
                  <span className="flex items-center gap-1.5"><Truck className="w-3 h-3 text-[var(--accent)]" /> Delivery</span>
                  <span className="font-mono font-bold">
                    {deliveryInfo == null ? (
                      <span className="text-[var(--text-secondary)] opacity-50 font-normal">At checkout</span>
                    ) : deliveryInfo.vendorManaged ? (
                      <span className="text-[var(--text-secondary)] font-semibold font-sans">Vendor managed</span>
                    ) : deliveryInfo.fee != null ? (
                      <span className="text-[var(--text-primary)]">~{deliveryInfo.fee.toLocaleString()} XAF</span>
                    ) : (
                      <span className="text-[var(--text-secondary)] opacity-50 font-normal">At checkout</span>
                    )}
                  </span>
                </div>
                <div className="h-px bg-[var(--glass-border)] my-6" />
                <div className="flex justify-between items-baseline">
                   <span className="text-xs  font-bold text-[var(--text-secondary)] tracking-tight ">Total</span>
                   <span className="text-3xl  font-bold text-[var(--text-primary)] font-mono tracking-tight">{total.toLocaleString()} XAF</span>
                </div>
              </div>

              {hasMinimumErrors ? (
                <div className="mb-4 space-y-2">
                  <div className="w-full py-3 px-4 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center gap-2">
                    <AlertTriangle className="size-3.5 text-amber-500 shrink-0" />
                    <p className="text-fs-11 font-semibold text-amber-600 leading-snug">
                      {minimumErrors.length === 1
                        ? `Add ${(minimumErrors[0].minimum - minimumErrors[0].subtotal).toLocaleString()} XAF more from ${minimumErrors[0].vendor_name}`
                        : `${minimumErrors.length} stores have unmet minimums`}
                    </p>
                  </div>
                  <button
                    disabled
                    className="w-full py-4 rounded-xl bg-[var(--bg-secondary)] border border-[var(--glass-border)] text-[var(--text-secondary)] font-semibold text-fs-11 lg:text-fs-12 tracking-tight flex items-center justify-center gap-2 cursor-not-allowed opacity-50"
                  >
                    Go to checkout <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <Link
                  href="/checkout"
                  className="w-full py-4 rounded-xl bg-[var(--text-primary)] text-[var(--bg-primary)] font-semibold text-fs-11 lg:text-fs-12 tracking-tight flex items-center justify-center gap-2 shadow-xl hover:bg-[var(--accent)] hover:text-white transition-all active:scale-95 group mb-4"
                >
                  Go to checkout <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                </Link>
              )}

              <div className="flex items-center justify-center gap-6 py-4 border-t border-[var(--glass-border)]">
                <div className="flex items-center gap-2 text-fs-11 lg:text-fs-12  font-semibold tracking-tight text-[var(--text-secondary)] ">
                   <Truck className="w-3 h-3 text-[var(--accent)]" /> Aura Node
                </div>
                <div className="size-1 rounded-full bg-[var(--glass-border)]"></div>
                <div className="flex items-center gap-2 text-fs-11 lg:text-fs-12  font-semibold tracking-tight text-[var(--text-secondary)] ">
                   <ShieldCheck className="w-3 h-3 text-emerald-500" /> Secure
                </div>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

