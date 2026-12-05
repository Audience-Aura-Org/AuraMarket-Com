import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="flex min-h-[70vh] flex-col items-center justify-center gap-3 px-6 text-center font-poppins">
      <p className="text-5xl font-bold text-[var(--accent)]">404</p>
      <h1 className="text-xl font-semibold">This page could not be found</h1>
      <p className="max-w-sm text-sm text-[var(--text-secondary)]">The link may be old, or the page was moved.</p>
      <Link href="/shop" className="mt-2 inline-flex min-h-12 items-center rounded-2xl bg-[var(--accent)] px-6 text-sm font-semibold text-white">Go to the shop</Link>
    </main>
  );
}
