'use client';

import BrandLogo from '@/components/common/BrandLogo';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, usePathname } from 'next/navigation';

const LEGAL_LINKS = [
  { name: 'Track a package', href: '/delivery/track' },
  { name: 'Privacy', href: '/privacy' },
  { name: 'Terms', href: '/terms' },
  { name: 'Cookies', href: '/cookies' },
  { name: 'Refunds', href: '/refund-policy' },
  { name: 'Disputes', href: '/dispute-policy' },
  { name: 'Vendors', href: '/vendor-policy' },
  { name: 'Logistics', href: '/logistics-policy' },
  { name: 'Prohibited', href: '/prohibited-items' },
  { name: 'Delete Account', href: '/account-deletion' },
];

export default function Footer() {
  const currentYear = new Date().getFullYear();
  const [mounted, setMounted] = useState(false);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) return null;

  const isChatPage =
    pathname?.startsWith('/messages') ||
    pathname?.startsWith('/chat') ||
    pathname?.startsWith('/admin/messages');
  const isDashboardRoute =
    pathname?.startsWith('/admin') ||
    pathname?.startsWith('/vendor') ||
    pathname?.startsWith('/logistics');

  if (isChatPage || isDashboardRoute) return null;

  return (
    <footer className="web-only w-full border-t border-[var(--glass-border)] bg-[var(--bg-primary)] transition-colors duration-500">
      <div className="mx-auto w-full max-w-5xl px-4 py-5 md:px-8 md:py-6">
        <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center sm:justify-between">
          {/* Brand + Legal */}
          <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-center sm:gap-5">
            <button
              type="button"
              onClick={() => router.push('/')}
              className="flex items-center gap-2 text-left"
              aria-label="Auradime home"
            >
              <div className="size-7 rounded-lg bg-black p-1.5 ring-1 ring-white/10">
                <BrandLogo
                  alt="Aura Dime"
                  className="h-full w-full object-contain"
                />
              </div>
              <span className="text-[13px] font-bold tracking-tight text-[var(--text-primary)]">
                Aura<span className="text-[var(--accent)]">Dime</span>
              </span>
            </button>

            <span className="hidden h-4 w-px bg-[var(--glass-border)] sm:block" />

            <nav className="flex max-w-2xl flex-wrap items-center justify-center gap-x-4 gap-y-1">
              {LEGAL_LINKS.map((link) => (
                <Link
                  key={link.name}
                  href={link.href}
                  className="text-[11px] font-semibold tracking-wide text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                >
                  {link.name}
                </Link>
              ))}
            </nav>
          </div>

        </div>

        {/* Bottom row */}
        <div className="mt-4 flex items-center justify-center border-t border-[var(--glass-border)]/60 pt-3">
          <p className="text-[10px] font-medium tracking-wide text-[var(--text-secondary)] opacity-50">
            &copy; {currentYear} Auradime — auradime.com
          </p>
        </div>
      </div>
    </footer>
  );
}
