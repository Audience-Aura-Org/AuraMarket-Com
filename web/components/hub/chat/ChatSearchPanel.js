"use client";

import { useEffect, useState } from 'react';
import { ArrowLeft, Loader2, Star } from 'lucide-react';
import api from '@/services/personalMessagingApi';
import { toId } from '@/context/ChatContext';
import { fmtDate } from './ChatUtils';
import { attachmentText } from './chatFeatures';

/** Search inside one chat, or list its starred messages. Tapping a result jumps to it. */
export default function ChatSearchPanel({ partnerId, partnerName, userId, starredOnly = false, onPick, onClose }) {
  const [query, setQuery] = useState('');
  const [starred, setStarred] = useState(starredOnly);
  const [state, setState] = useState({ loading: false, results: null, error: false });
  const q = query.trim();

  useEffect(() => {
    if (!q && !starred) { setState({ loading: false, results: null, error: false }); return undefined; }
    let current = true;
    setState((s) => ({ ...s, loading: true, error: false }));
    const timer = setTimeout(async () => {
      try {
        const res = await api.get(`/chat/${partnerId}/search`, { params: { q, ...(starred ? { starred: 1 } : {}) } });
        if (current) setState({ loading: false, results: res.data?.data?.messages || [], error: false });
      } catch {
        if (current) setState({ loading: false, results: null, error: true });
      }
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [q, starred, partnerId]);

  const note = state.error ? 'Search did not work. Check your connection and try again.'
    : state.results === null ? (state.loading ? '' : 'Type a word to search this chat.')
    : state.results.length === 0 ? (starred && !q ? 'No starred messages in this chat.' : 'No messages found.')
    : '';

  return (
    <div className="absolute inset-0 z-[95] flex flex-col bg-[var(--bg-primary)] text-[var(--text-primary)]" role="dialog" aria-modal="true" aria-label="Search this chat">
      <div className="flex shrink-0 items-center gap-1.5 bg-[var(--nav-bg)] px-2 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top,0px))] text-[var(--nav-text)]">
        <button type="button" onClick={onClose} aria-label="Close search" className="flex size-10 shrink-0 items-center justify-center rounded-full hover:bg-white/10"><ArrowLeft className="size-5" /></button>
        <input autoFocus={!starredOnly} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search messages" aria-label="Search messages" className="min-w-0 flex-1 rounded-full bg-white/15 px-3.5 py-2 text-fs-14 text-[var(--nav-text)] outline-none placeholder:text-[var(--nav-text)]/60" />
        <button type="button" onClick={() => setStarred(!starred)} aria-pressed={starred} aria-label="Only starred messages" className={`flex size-10 shrink-0 items-center justify-center rounded-full ${starred ? 'bg-white/20' : 'hover:bg-white/10'}`}><Star className={`size-5 ${starred ? 'fill-current' : ''}`} /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {state.loading && <div className="flex justify-center py-6"><Loader2 className="size-5 animate-spin text-[var(--accent)]" /></div>}
        {note && <p className="px-6 py-10 text-center text-fs-13 text-[var(--text-secondary)]">{note}</p>}
        {(state.results || []).map((m) => (
          <button key={m._id} type="button" onClick={() => onPick(String(m._id))} className="block w-full border-b border-[var(--glass-border)] px-4 py-2.5 text-left active:bg-[var(--bg-secondary)]">
            <span className="flex items-center justify-between gap-2 text-fs-11 text-[var(--text-secondary)]">
              <span className="truncate font-semibold text-[var(--accent)]">{toId(m.sender_id) === String(userId) ? 'You' : partnerName || 'Them'}</span>
              <span className="flex shrink-0 items-center gap-1">{m.starred && <Star className="size-3 fill-current" />}{fmtDate(m.createdAt)}</span>
            </span>
            <span className="mt-0.5 line-clamp-2 block text-fs-13">{m.text || attachmentText(m.attachment) || (m.image_url ? '📷 Photo' : 'Message')}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
