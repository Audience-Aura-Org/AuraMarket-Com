"use client";

import { useEffect, useRef } from 'react';
import { Reply } from 'lucide-react';
import { haptic } from '@/lib/haptics';

const HOLD_MS = 450;
const REPLY_AT = 56;
const MAX_PULL = 80;

/**
 * Touch gestures on one message: press and hold opens its menu, a swipe to the
 * right answers it. The bubble is moved directly (no re-render), so it stays smooth.
 */
export default function MessageGestures({ enabled = true, canReply = true, onHold, onReply, className = '', children }) {
  const rowRef = useRef(null);
  const iconRef = useRef(null);
  const gesture = useRef(null);
  const suppressClick = useRef(false);

  useEffect(() => () => clearTimeout(gesture.current?.timer), []);

  const move = (x, animate) => {
    if (rowRef.current) {
      rowRef.current.style.transition = animate ? 'transform 160ms ease-out' : 'none';
      rowRef.current.style.transform = x ? `translateX(${x}px)` : '';
    }
    if (iconRef.current) iconRef.current.style.opacity = String(Math.min(1, x / REPLY_AT));
  };

  const start = (e) => {
    suppressClick.current = false;
    clearTimeout(gesture.current?.timer);
    if (!enabled || e.touches.length !== 1) { gesture.current = null; return; }
    // Dragging the voice note's progress bar is not a swipe on the message.
    if (e.target.closest('input')) { gesture.current = null; return; }
    const t = e.touches[0];
    const rect = rowRef.current?.getBoundingClientRect();
    const g = { x: t.clientX, y: t.clientY, pull: 0, mode: null };
    g.timer = setTimeout(() => {
      if (gesture.current !== g || g.mode) return;
      g.mode = 'hold';
      suppressClick.current = true;
      haptic();
      onHold?.(rect);
    }, HOLD_MS);
    gesture.current = g;
  };

  const track = (e) => {
    const g = gesture.current;
    if (!g || g.mode === 'hold' || g.mode === 'scroll') return;
    const dx = e.touches[0].clientX - g.x;
    const dy = e.touches[0].clientY - g.y;
    if (!g.mode) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      clearTimeout(g.timer);
      g.mode = canReply && dx > 0 && dx > Math.abs(dy) * 1.3 ? 'swipe' : 'scroll';
      if (g.mode === 'scroll') return;
    }
    const before = g.pull;
    g.pull = Math.max(0, Math.min(MAX_PULL, dx - 10));
    if (before < REPLY_AT && g.pull >= REPLY_AT) haptic();
    move(g.pull, false);
  };

  const end = (e) => {
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    clearTimeout(g.timer);
    if (g.mode === 'hold' && e.cancelable) e.preventDefault();
    if (g.mode !== 'swipe') return;
    suppressClick.current = true;
    move(0, true);
    if (e.type === 'touchend' && g.pull >= REPLY_AT) onReply?.();
  };

  return (
    <div
      className={`relative ${className}`}
      onTouchStart={start}
      onTouchMove={track}
      onTouchEnd={end}
      onTouchCancel={end}
      onContextMenu={(e) => { if (gesture.current || suppressClick.current) e.preventDefault(); }}
      onClickCapture={(e) => {
        if (!suppressClick.current) return;
        suppressClick.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <span ref={iconRef} aria-hidden="true" style={{ opacity: 0 }} className="pointer-events-none absolute left-1 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-full bg-[var(--bg-primary)] text-[var(--accent)] shadow-sm">
        <Reply className="size-4" />
      </span>
      <div ref={rowRef} className="pointer-coarse:select-none [-webkit-touch-callout:none]">{children}</div>
    </div>
  );
}
