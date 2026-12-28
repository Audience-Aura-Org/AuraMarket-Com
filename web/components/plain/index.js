"use client";

/**
 * Plain building blocks for the delivery screens: one centred column, thin lines,
 * grey labels, one strong button. No cards, drop shadows or colour fades. Theme variables only,
 * so dark mode follows the app.
 */
import Link from "next/link";
import { ArrowLeft, ChevronRight, Loader2 } from "lucide-react";

const cx = (...parts) => parts.filter(Boolean).join(" ");

const INVERTED = "bg-[var(--text-primary)] text-[var(--bg-primary)]";
const PRIMARY = `inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full px-5 text-fs-14 font-semibold ${INVERTED} transition active:scale-[0.99] disabled:opacity-40`;
const QUIET = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--bg-secondary)] px-4 text-fs-13 font-medium text-[var(--text-primary)] transition active:scale-95 disabled:opacity-40";

export const DOT_TONE = { amber: "bg-amber-500", blue: "bg-sky-500", green: "bg-emerald-500", red: "bg-rose-500", gray: "bg-slate-400" };

export function PlainPage({ wide = false, className, children }) {
  return (
    <div className={cx("w-full min-w-0 bg-[var(--bg-primary)] pb-[max(6rem,env(safe-area-inset-bottom))] text-[var(--text-primary)] lg:pb-10", className)}>
      <div className={cx("mx-auto w-full px-4 pt-4 md:pt-8", wide ? "max-w-3xl" : "max-w-[640px]")}>{children}</div>
    </div>
  );
}

export function PlainHeader({ title, subtitle, backHref, backLabel = "Back", actions }) {
  return (
    <header className="mb-4 flex items-center gap-2">
      {backHref && (
        <Link href={backHref} aria-label={backLabel} className="-ml-2 grid size-11 shrink-0 place-items-center rounded-full text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]">
          <ArrowLeft className="size-5" />
        </Link>
      )}
      <div className="min-w-0 flex-1">
        {subtitle && <p className="truncate text-fs-12 text-[var(--text-secondary)]">{subtitle}</p>}
        <h1 className="truncate text-fs-20 font-semibold tracking-tight">{title}</h1>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

export function PlainSection({ label, labelId, action, children, className }) {
  return (
    <section aria-labelledby={label ? labelId : undefined} className={cx("border-t border-[var(--glass-border)] pt-4 mt-4 first:mt-0 first:border-t-0 first:pt-0", className)}>
      {(label || action) && (
        <div className="mb-2 flex items-center justify-between gap-3">
          {label && <h2 id={labelId} className="text-fs-12 font-medium text-[var(--text-secondary)]">{label}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function PlainList({ children, label }) {
  return <ul aria-label={label} className="divide-y divide-[var(--glass-border)]">{children}</ul>;
}

export function PlainRow({ href, onClick, leading, title, sub, value, chevron = false, children, className, ...rest }) {
  const body = (
    <>
      {leading && <span className="shrink-0">{leading}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="min-w-0 truncate text-fs-14 font-medium">{title}</span>
        {sub && <span className="min-w-0 truncate text-fs-12 text-[var(--text-secondary)]">{sub}</span>}
        {children}
      </span>
      {value != null && value !== "" && <span className="shrink-0 text-fs-14 font-medium tabular-nums">{value}</span>}
      {chevron && <ChevronRight className="size-4 shrink-0 text-[var(--text-secondary)] opacity-60" aria-hidden="true" />}
    </>
  );
  const row = cx("flex min-h-11 items-center gap-3 py-3 text-left", (href || onClick) ? "-mx-2 w-[calc(100%+1rem)] rounded-xl px-2 transition hover:bg-[var(--bg-secondary)]/60 active:bg-[var(--bg-secondary)]" : "w-full", className);
  return (
    <li>
      {href ? <Link href={href} className={row} {...rest}>{body}</Link>
        : onClick ? <button type="button" onClick={onClick} className={row} {...rest}>{body}</button>
          : <div className={row} {...rest}>{body}</div>}
    </li>
  );
}

export function PrimaryButton({ children, loading = false, disabled = false, type = "button", onClick, href, className }) {
  if (href) return <Link href={href} className={cx(PRIMARY, className)}>{children}</Link>;
  return (
    <button type={type} onClick={onClick} disabled={disabled} aria-busy={loading ? "true" : undefined} className={cx(PRIMARY, className)}>
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function QuietButton({ children, onClick, href, className, type = "button", ...rest }) {
  if (href) return <Link href={href} className={cx(QUIET, className)} {...rest}>{children}</Link>;
  return <button type={type} onClick={onClick} className={cx(QUIET, className)} {...rest}>{children}</button>;
}

export function Chip({ selected, children, role, onClick, className, ...rest }) {
  const state = role === "radio" ? { "aria-checked": !!selected } : role === "tab" ? { "aria-selected": !!selected } : { "aria-pressed": !!selected };
  return (
    <button type="button" role={role} onClick={onClick} {...state} {...rest}
      className={cx("inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-full px-4 text-fs-13 font-medium transition disabled:opacity-40", selected ? `border border-transparent ${INVERTED}` : "border border-[var(--glass-border)] bg-[var(--bg-secondary)] text-[var(--text-secondary)]", className)}>
      {children}
    </button>
  );
}

export function StatusDot({ tone = "gray", className }) {
  return <span aria-hidden="true" className={cx("inline-block size-2.5 shrink-0 rounded-full", DOT_TONE[tone] || DOT_TONE.gray, className)} />;
}

export function Notice({ tone = "info", children, className }) {
  return (
    <div role={tone === "error" ? "alert" : undefined}
      className={cx("rounded-2xl px-4 py-3 text-fs-13", tone === "error" ? "bg-rose-500/10 text-rose-600" : "border border-[var(--glass-border)] bg-[var(--bg-secondary)] text-[var(--text-secondary)]", className)}>
      {children}
    </div>
  );
}
