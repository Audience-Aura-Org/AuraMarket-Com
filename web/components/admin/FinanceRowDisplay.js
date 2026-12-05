'use client';

import { fmt, formatAdminDate, getGatewayBrand } from '@/utils/adminFinance';

export function GatewayBrand({ gateway, method, size = 'sm', className = '' }) {
  const brand = getGatewayBrand(gateway || method);
  const sizeClass =
    size === 'md' ? 'size-7 text-fs-9 sm:size-8 sm:text-fs-10' : 'size-5 text-fs-7 sm:size-6 sm:text-fs-8';

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-md font-bold uppercase tracking-tighter ${sizeClass} ${brand.className} ${className}`}
      title={brand.label}
    >
      {brand.short}
    </span>
  );
}

export function AmountDateColumn({
  amount,
  currency = 'XAF',
  createdAt,
  amountClassName = '',
  compact = false,
  className = '',
}) {
  const amountLabel = fmt(amount);
  const currencyLabel = currency || 'XAF';
  const { shortDate, timeLabel } = formatAdminDate(createdAt);

  if (compact) {
    return (
      <div className={`shrink-0 text-right ${className}`}>
        <p
          className={`text-fs-13 font-semibold leading-tight tabular-nums sm:text-fs-14 ${amountClassName}`}
        >
          {amountLabel}
          <span className="ml-1 text-fs-10 font-medium text-[var(--text-secondary)]">{currencyLabel}</span>
        </p>
        <p className="mt-0.5 text-fs-9 text-[var(--text-secondary)]">
          {shortDate} · {timeLabel}
        </p>
      </div>
    );
  }

  return (
    <div className={`text-right ${className}`}>
      <p
        className={`text-fs-14 font-semibold leading-tight tabular-nums sm:text-fs-15 ${amountClassName}`}
      >
        {amountLabel}
        <span className="ml-1 text-fs-10 font-medium text-[var(--text-secondary)] sm:ml-1.5 sm:text-fs-11">
          {currencyLabel}
        </span>
      </p>
      <p className="mt-0.5 text-fs-9 font-medium text-[var(--text-secondary)] sm:mt-1 sm:text-fs-10">
        {shortDate}
      </p>
      <p className="hidden text-fs-9 text-[var(--text-secondary)]/75 sm:block">{timeLabel}</p>
      <p className="text-fs-8 text-[var(--text-secondary)]/70 sm:hidden">{timeLabel}</p>
    </div>
  );
}

export function PartyAvatar({ src, initial, alt = '', size = 'md', badge }) {
  const box =
    size === 'lg'
      ? 'size-10 sm:size-11'
      : size === 'sm'
        ? 'size-7 sm:size-8'
        : 'size-9 sm:size-9';

  return (
    <div className="relative shrink-0">
      <div
        className={`${box} overflow-hidden rounded-xl border border-[var(--glass-border)] bg-[var(--bg-primary)]`}
      >
        {src ? (
          <img src={src} alt={alt} className="size-full object-cover" />
        ) : (
          <span className="flex size-full items-center justify-center bg-[var(--bg-secondary)] text-fs-10 font-semibold text-[var(--text-secondary)] sm:text-fs-11">
            {initial || '?'}
          </span>
        )}
      </div>
      {badge && <div className="absolute -bottom-0.5 -right-0.5 sm:-bottom-1 sm:-right-1">{badge}</div>}
    </div>
  );
}

export function getTransactionParty(tx) {
  const order = tx.order_ids?.[0] || tx.order_id;
  const vendor = order?.vendor_id;
  const vendorUser = vendor?.user_id;
  const customer = order?.customer_id;
  const branding = vendor?.branding || {};
  const logo =
    branding.logo ||
    branding.logo_url ||
    branding.logoUrl ||
    branding.avatar ||
    vendorUser?.avatar ||
    customer?.avatar ||
    tx.user_id?.avatar ||
    null;
  const name =
    vendor?.store_name ||
    customer?.name ||
    tx.user_id?.name ||
    (tx.gateway === 'platform' ? 'Auradime Platform' : 'User');
  const initial = String(name).trim().charAt(0).toUpperCase();

  return { logo, name, initial, vendor, vendorUser, customer, order };
}
