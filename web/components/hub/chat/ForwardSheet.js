"use client";

import { useMemo, useState } from 'react';
import { Check, Search, Send, X } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { toId } from '@/context/ChatContext';

const MAX_CHATS = 5;

/** Choose up to five chats to forward one message to. */
export default function ForwardSheet({ conversations, preview, onSend, onClose }) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState([]);
  const people = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (conversations || [])
      .filter((c) => !c.isSystemWide && toId(c.partner))
      .map((c) => ({ id: toId(c.partner), name: c.partner.store_name || c.partner.branding?.store_name || c.partner.name || 'User', avatar: c.partner.branding?.logo || c.partner.avatar || c.partner.profile_picture }))
      .filter((p) => !q || p.name.toLowerCase().includes(q));
  }, [conversations, query]);

  const toggle = (id) => {
    if (selected.includes(id)) { setSelected(selected.filter((x) => x !== id)); return; }
    if (selected.length >= MAX_CHATS) { toast(`You can forward to ${MAX_CHATS} chats at a time.`); return; }
    setSelected([...selected, id]);
  };

  return (
    <div className="absolute inset-0 z-[95] flex flex-col bg-[var(--bg-primary)] text-[var(--text-primary)]" role="dialog" aria-modal="true" aria-label="Forward message">
      <div className="flex shrink-0 items-center gap-2 bg-[var(--nav-bg)] px-2 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top,0px))] text-[var(--nav-text)]">
        <button type="button" onClick={onClose} aria-label="Cancel forwarding" className="flex size-10 items-center justify-center rounded-full hover:bg-white/10"><X className="size-5" /></button>
        <div className="min-w-0">
          <p className="text-fs-15 font-semibold leading-tight">Forward to…</p>
          <p className="truncate text-fs-12 opacity-70">{preview}</p>
        </div>
      </div>
      <label className="mx-3 my-2 flex shrink-0 items-center gap-2 rounded-full bg-[var(--bg-secondary)] px-3 py-2">
        <Search className="size-4 text-[var(--text-secondary)]" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats" aria-label="Search chats" className="min-w-0 flex-1 bg-transparent text-fs-14 outline-none" />
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {people.length === 0 && <p className="px-6 py-10 text-center text-fs-13 text-[var(--text-secondary)]">No chats found.</p>}
        {people.map((p) => {
          const on = selected.includes(p.id);
          return (
            <button key={p.id} type="button" onClick={() => toggle(p.id)} aria-pressed={on} className="flex w-full items-center gap-3 px-4 py-2.5 text-left active:bg-[var(--bg-secondary)]">
              <span className="relative flex size-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/15 text-fs-14 font-semibold text-[var(--accent)]">
                {typeof p.avatar === 'string' && p.avatar ? <img src={p.avatar} alt="" className="size-full rounded-full object-cover" /> : p.name[0]?.toUpperCase()}
                {on && <span className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full bg-[var(--accent)] text-white ring-2 ring-[var(--bg-primary)]"><Check className="size-3" /></span>}
              </span>
              <span className="truncate text-fs-14 font-medium capitalize">{p.name}</span>
            </button>
          );
        })}
      </div>
      {selected.length > 0 && (
        <div className="shrink-0 border-t border-[var(--glass-border)] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
          <button type="button" onClick={() => onSend(selected)} className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] text-fs-14 font-semibold text-white"><Send className="size-4" /> Forward to {selected.length} {selected.length === 1 ? 'chat' : 'chats'}</button>
        </div>
      )}
    </div>
  );
}
