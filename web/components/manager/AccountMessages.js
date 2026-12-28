'use client';
/**
 * A managed account's messages, in the manager workspace. Looks and works like the
 * account's own messaging (components/hub/MessagingHub.js): the same chat list,
 * the same conversation surface (floating contact header, wallpaper, green own
 * bubbles with tails, date chips, ticks, quotes, product and status cards) and the
 * same composer (reply, photo, Enter to send).
 *
 * It cannot be MessagingHub itself: that one is the signed-in person's own chat
 * (ChatContext, socket presence, typing, read receipts are all theirs). Every
 * request here carries an explicit X-Act-As for the managed account instead.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Check, CheckCheck, ChevronLeft, Loader2, MessageCircle, MessagesSquare, RefreshCw, Reply, Search, Send, X } from 'lucide-react';
import { useAuthStore } from '@/hooks/useAuth';
import api from '@/services/api';
import { uploadService } from '@/services/upload';
import socketService from '@/services/socket';
import { fmtDate, sameDay, sameGroup, bubbleRounding } from '@/components/hub/chat/ChatUtils';
import MessageGestures from '@/components/hub/chat/MessageGestures';
import AttachmentBubble from '@/components/hub/chat/AttachmentBubble';
import styles from './AccountMessages.module.css';

const TABS = [{ id: 'direct', label: 'Messages' }, { id: 'order', label: 'Order chats' }, { id: 'shipment', label: 'Delivery chats' }];
const identity = value => String(value?._id || value || '');
const clock = value => value ? new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
const shortDate = value => {
  if (!value) return '';
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString() ? clock(value) : date.toLocaleDateString([], { day: 'numeric', month: 'short' });
};
const threadPath = (kind, id) => kind === 'direct' ? `/chat/${id}` : `/messages/${kind}/${id}`;
const quoteText = q => q?.text || (q?.has_image ? '📷 Photo' : q?.has_product ? '🛍️ Product' : 'Message');
const avatarOf = p => p?.avatar || p?.branding?.logo || p?.store?.logo || '';

function Avatar({ src, name, className = 'size-11 sm:size-12' }) {
  return (
    <div className={`relative shrink-0 overflow-hidden rounded-full bg-[var(--component-bg,var(--bg-secondary))] ${className}`}>
      {src ? <img src={src} className="size-full object-cover" alt="" />
        : <div className="flex size-full items-center justify-center text-fs-15 font-semibold text-[var(--text-secondary)]">{(name || '?')[0]}</div>}
    </div>
  );
}

/** Status reply, quoted message, photo, attachment and product card, as in the account's own chat. */
function MessageContext({ message, accountId, partner, own, withPrev }) {
  const story = message.metadata?.type === 'story_reply' ? message.metadata : null;
  const storyImage = story && (story.storyThumbnail || story.thumbnail_url || story.storyPreviewUrl || (story.storyType === 'image' ? story.content_url : null));
  const quote = message.reply_to?.sender_id ? message.reply_to : null;
  const product = message.product_reference?.name ? message.product_reference : null;
  const productImage = product?.images?.[0]?.url || product?.images?.[0];
  return <>
    {story && (
      <div className="mb-2 flex items-center gap-2 overflow-hidden rounded-xl border border-[var(--wa-accent)]/25 bg-[var(--wa-accent)]/10 p-2.5">
        {storyImage ? <img src={storyImage} className="size-10 rounded-lg object-cover" alt="" />
          : <span className="flex size-10 items-center justify-center rounded-lg bg-[var(--wa-accent)]/15"><MessageCircle className="size-4 text-[var(--wa-accent)]" /></span>}
        <span className="min-w-0 flex-1">
          <span className="block text-fs-10 font-bold uppercase tracking-[0.14em] text-[var(--wa-accent)]">Status reply</span>
          <span className="line-clamp-2 block text-fs-12 font-semibold leading-snug">{story.storyType === 'text' ? story.storyPreview : story.storyCaption || story.storyCategory || 'Replied to a status'}</span>
        </span>
      </div>
    )}
    {quote && (
      <div className="mb-1 block w-full rounded-lg border-l-[3px] border-[var(--wa-accent)] bg-[var(--wa-preview)] px-2.5 py-1.5">
        <p className="text-fs-11 font-semibold text-[var(--wa-accent)]">{identity(quote.sender_id) === accountId ? 'You' : partner}</p>
        <p className="line-clamp-2 text-fs-12 leading-snug opacity-80">{quoteText(quote)}</p>
      </div>
    )}
    {message.attachment?.kind && <AttachmentBubble own={own} attachment={message.attachment} />}
    {message.image_url && (
      <a href={message.image_url} target="_blank" rel="noreferrer" className="-mx-0.5 mb-2 block overflow-hidden rounded-md border border-black/10">
        <img src={message.image_url} alt="Shared" className="max-h-60 w-full object-cover" />
      </a>
    )}
    {product && !withPrev && (
      <div className="-mx-1 -mt-0.5 mb-1.5 block w-[calc(100%+0.5rem)] min-w-[200px] overflow-hidden rounded-md bg-[var(--wa-preview)]">
        {productImage && <img src={productImage} className="aspect-[16/10] w-full object-cover" alt="" />}
        <span className="block border-l-[3px] border-[var(--wa-accent)] px-2.5 py-2">
          <span className="block truncate text-fs-13 font-semibold">{product.name}</span>
          <span className="block text-fs-12 tabular-nums text-[var(--wa-meta)]">{Number(product.price || 0).toLocaleString()} XAF</span>
        </span>
      </div>
    )}
  </>;
}

/** Desktop: answer a message from a small button beside it (phones swipe the bubble). */
function ReplyButton({ onClick }) {
  return (
    <button type="button" onClick={onClick} aria-label="Reply"
      className="hidden size-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-primary)]/80 text-[var(--text-secondary)] opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 md:flex">
      <Reply className="size-4" />
    </button>
  );
}

export default function AccountMessages() {
  const user = useAuthStore(state => state.user);
  const accountId = identity(user);
  const accountName = user?.branding?.store_name || user?.name || 'this account';
  const [kind, setKind] = useState('direct'), [threads, setThreads] = useState([]), [selected, setSelected] = useState(null);
  const [messages, setMessages] = useState([]), [query, setQuery] = useState(''), [drafts, setDrafts] = useState({});
  const [error, setError] = useState(''), [threadError, setThreadError] = useState(''), [loading, setLoading] = useState(true), [loadingThread, setLoadingThread] = useState(false), [sending, setSending] = useState(false);
  const [page, setPage] = useState(1), [total, setTotal] = useState(0);
  const [replyTo, setReplyTo] = useState(null);
  const [uploading, setUploading] = useState(false);
  const openedIntent = useRef(null);
  const listVersion = useRef(0), selectedKey = useRef(''), sendingRef = useRef(false), clientIds = useRef({});
  const scrollRef = useRef(null), inputRef = useRef(null), fileRef = useRef(null), stickToEnd = useRef(true);
  const currentKey = selected ? accountId + ':' + kind + ':' + selected.id : '';
  selectedKey.current = currentKey;
  const config = useCallback(() => ({ headers: { 'X-Act-As': accountId }, __noActAs: true, skipClientCache: true }), [accountId]);

  const loadInbox = useCallback(async () => {
    const version = ++listVersion.current;
    try {
      const path = kind === 'direct' ? '/chat' : `/messages/${kind}-threads/mine`;
      const response = await api.get(path, config());
      if (version !== listVersion.current) return;
      const data = response.data.data;
      const rows = kind === 'direct' ? (data?.activeChats || []).map(chat => ({
        id: identity(chat.partner), name: chat.partnerName || chat.partner?.store_name || chat.partner?.name || 'Conversation',
        preview: chat.snippet, unread: chat.unread_count, avatar: avatarOf(chat.partner), date: chat.date || chat.last_message?.createdAt,
        own: identity(chat.last_message?.sender_id) === accountId,
      })) : (data?.threads || []).map(thread => {
        const record = thread[kind];
        return {
          id: identity(record), name: kind === 'order' ? 'Order #' + identity(record).slice(-8).toUpperCase() : record.tracking_code || 'Delivery',
          preview: thread.lastMessage?.text || 'Open conversation', unread: thread.unreadCount, avatar: '', date: thread.lastMessage?.createdAt,
          own: identity(thread.lastMessage?.sender_id) === accountId,
        };
      });
      setThreads(rows); setError('');
    } catch (failure) { if (version === listVersion.current) setError(failure.response?.data?.message || 'Messages could not be loaded. Please retry.'); }
    finally { if (version === listVersion.current) setLoading(false); }
  }, [kind, config, accountId]);

  const loadThread = useCallback(async (olderPage = 1) => {
    if (!selected) return;
    const key = accountId + ':' + kind + ':' + selected.id;
    try {
      const response = await api.get(threadPath(kind, selected.id), { ...config(), params: { page: olderPage, limit: 20 } });
      if (key !== selectedKey.current) return;
      const incoming = response.data.data?.messages || [];
      if (olderPage > 1) stickToEnd.current = false;
      setMessages(previous => [...new Map([...previous, ...incoming].map(message => [identity(message), message])).values()].sort((a, b) => new Date(a.createdAt || a.timestamp) - new Date(b.createdAt || b.timestamp)));
      if (kind === 'direct') { setTotal(response.data.data?.total || 0); setPage(previous => Math.max(previous, olderPage)); }
      setThreadError('');
      if (document.visibilityState === 'visible') {
        const readPath = kind === 'direct' ? `/chat/read/${selected.id}` : threadPath(kind, selected.id) + '/read';
        api.patch(readPath, {}, config()).then(() => setThreads(previous => selectedKey.current === key ? previous.map(thread => thread.id === selected.id ? { ...thread, unread: 0 } : thread) : previous)).catch(() => {});
      }
    } catch (failure) { if (key === selectedKey.current) setThreadError(failure.response?.data?.message || 'Conversation could not be loaded. Please retry.'); }
    finally { if (key === selectedKey.current) setLoadingThread(false); }
  }, [selected, kind, config, accountId]);

  useEffect(() => { setThreads([]); setLoading(true); loadInbox(); return () => { listVersion.current += 1; }; }, [loadInbox]);
  useEffect(() => { setMessages([]); setPage(1); setTotal(0); setThreadError(''); setReplyTo(null); stickToEnd.current = true; if (selected) { setLoadingThread(true); loadThread(); } }, [loadThread, selected]);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') { loadInbox(); loadThread(); } };
    const timer = setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh); window.addEventListener('aura:push-received', refresh);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); window.removeEventListener('aura:push-received', refresh); };
  }, [loadInbox, loadThread]);
  useEffect(() => {
    const publish = () => socketService.emit('chat_view', { accountId,
      partnerId: kind === 'direct' ? selected?.id : null,
      visible: document.visibilityState === 'visible' && kind === 'direct' && Boolean(selected),
    });
    const refresh = payload => {
      if (String(payload?.accountId) !== accountId) return;
      loadInbox();
      if (selected?.id === String(payload.senderId)) loadThread();
    };
    publish();
    const timer = setInterval(publish, 10000);
    socketService.on('managed_message', refresh);
    socketService.on('connect', publish);
    document.addEventListener('visibilitychange', publish);
    const ownMessage = message => {
      if ([identity(message?.sender_id), identity(message?.receiver_id)].includes(accountId)) { loadInbox(); if (selected) loadThread(); }
    };
    socketService.on('receive_message', ownMessage);
    return () => { clearInterval(timer); socketService.off('managed_message', refresh); socketService.off('receive_message', ownMessage); socketService.off('connect', publish); document.removeEventListener('visibilitychange', publish); socketService.emit('chat_view', { visible: false }); };
  }, [accountId, kind, selected, loadInbox, loadThread]);
  useEffect(() => { setSelected(null); setMessages([]); }, [accountId]);
  useEffect(() => {
    const partnerId = new URLSearchParams(window.location.search).get('partnerId');
    const intentKey = accountId + ':' + partnerId;
    if (partnerId && kind === 'direct' && !selected && openedIntent.current !== intentKey) {
      const thread = threads.find(row => row.id === partnerId);
      if (thread) { openedIntent.current = intentKey; setSelected(thread); }
    }
  }, [threads, kind, accountId, selected]);

  // Keep the newest message in view, unless the manager scrolled up to read.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToEnd.current) el.scrollTop = el.scrollHeight;
  }, [messages, loadingThread]);
  const onScroll = () => {
    const el = scrollRef.current;
    if (el) stickToEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const post = async (body, key) => {
    const response = await api.post(kind === 'direct' ? '/chat' : threadPath(kind, selected.id), body, config());
    const saved = response.data?.data?.message;
    stickToEnd.current = true;
    if (saved && selectedKey.current === key) setMessages(previous => [...new Map([...previous, saved].map(message => [identity(message), message])).values()]);
    if (selectedKey.current === key) { await loadThread(); await loadInbox(); }
  };

  const send = async event => {
    event.preventDefault(); const text = (drafts[currentKey] || '').trim();
    if (!selected || !text || sendingRef.current) return;
    const key = currentKey; sendingRef.current = true; setSending(true); setThreadError('');
    try {
      const body = { text };
      if (kind === 'direct') {
        body.receiver_id = selected.id;
        if (clientIds.current[key]?.text !== text) clientIds.current[key] = { text, id: crypto.randomUUID() };
        body.client_id = clientIds.current[key].id;
        if (replyTo) body.reply_to = identity(replyTo);
      }
      await post(body, key);
      setDrafts(previous => ({ ...previous, [key]: previous[key]?.trim() === text ? '' : previous[key] })); delete clientIds.current[key];
      setReplyTo(null);
      if (inputRef.current) inputRef.current.style.height = '';
    } catch (failure) { if (selectedKey.current === key) setThreadError(failure.response?.data?.message || 'Message was not sent. Your draft is saved.'); }
    finally { sendingRef.current = false; setSending(false); }
  };

  const sendPhoto = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !selected || kind !== 'direct') return;
    const key = currentKey; setUploading(true); setThreadError('');
    try {
      const uploaded = await uploadService.uploadSingle(file, 'chat');
      if (!uploaded?.success || !uploaded.data?.url) throw new Error(uploaded?.message || 'The photo could not be uploaded.');
      await post({ receiver_id: selected.id, text: '', image_url: uploaded.data.url, client_id: crypto.randomUUID(), ...(replyTo ? { reply_to: identity(replyTo) } : {}) }, key);
      setReplyTo(null);
    } catch (failure) { if (selectedKey.current === key) setThreadError(failure.response?.data?.message || failure.message || 'Photo was not sent. Try again.'); }
    finally { setUploading(false); }
  };

  const startReply = message => { setReplyTo(message); setTimeout(() => inputRef.current?.focus(), 0); };
  const draft = drafts[currentKey] || '';
  const busy = sending || uploading;
  const shown = threads.filter(thread => (thread.name + ' ' + thread.preview).toLowerCase().includes(query.toLowerCase()));

  return <div className={styles.page}>
    <header className={styles.header}>
      <div><h1><MessagesSquare /> Account messages</h1><p>Managing conversations for <strong>{accountName}</strong></p></div>
      <button type="button" className={styles.refresh} onClick={() => { loadInbox(); loadThread(); }}><RefreshCw size={16} /> Refresh</button>
    </header>
    {error && <p role="alert" className={styles.error}>{error}</p>}

    <div className={styles.layout}>
      {/* Chat list, as in the account's own inbox */}
      <section className={styles.list} data-hidden={Boolean(selected)} aria-label="Account conversations">
        <div className="space-y-2.5 px-3 pb-2.5 pt-3 sm:px-4">
          <label className="flex h-10 items-center gap-2 rounded-full bg-[var(--bg-secondary)] px-3.5 ring-1 ring-[var(--glass-border)] focus-within:ring-2 focus-within:ring-[var(--accent)]/35">
            <Search className="size-4 shrink-0 text-[var(--text-secondary)]" />
            <input aria-label="Search account conversations" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search" className="min-w-0 flex-1 bg-transparent text-fs-14 outline-none placeholder:text-[var(--text-secondary)]" />
          </label>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Conversation type">
            {TABS.map(tab => (
              <button type="button" key={tab.id} aria-pressed={kind === tab.id} onClick={() => { setSelected(null); setKind(tab.id); }}
                className="rounded-full px-3.5 py-1.5 text-fs-12 font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--glass-border)] aria-pressed:bg-[var(--accent)]/15 aria-pressed:text-[var(--accent)] aria-pressed:ring-[var(--accent)]/30">
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        {loading ? <p className={styles.empty} role="status">Loading messages...</p> : shown.map(thread => (
          <button type="button" key={thread.id} aria-pressed={selected?.id === thread.id} onClick={() => setSelected(thread)}
            className={`flex w-full items-center gap-3 border-b border-[var(--glass-border)] px-3 py-2.5 text-left transition-colors sm:gap-4 sm:px-4 sm:py-3 aria-pressed:bg-[var(--bg-secondary)] ${thread.unread > 0 ? 'bg-[var(--accent)]/[0.08]' : 'hover:bg-[var(--bg-secondary)]'}`}>
            <Avatar src={thread.avatar} name={thread.name} />
            <span className="min-w-0 flex-1">
              <span className="mb-0.5 flex items-start justify-between gap-2">
                <span className={`truncate text-fs-14 capitalize sm:text-fs-15 ${thread.unread > 0 ? 'font-semibold' : 'font-medium'}`}>{thread.name}</span>
                <span className="shrink-0 pt-0.5 text-fs-10 text-[var(--text-secondary)] sm:text-fs-11">{shortDate(thread.date)}</span>
              </span>
              <span className="flex items-center justify-between gap-2">
                <span className={`min-w-0 flex-1 truncate text-fs-12 leading-snug sm:text-fs-13 ${thread.unread > 0 ? 'font-medium' : 'text-[var(--text-secondary)]'}`}>
                  {thread.preview ? (thread.own ? `You: ${thread.preview}` : thread.preview) : 'Open conversation'}
                </span>
                {thread.unread > 0 && <b aria-label={thread.unread + ' unread'} className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-fs-11 font-semibold text-white">{thread.unread > 99 ? '99+' : thread.unread}</b>}
              </span>
            </span>
          </button>
        ))}
        {!loading && !threads.length && !error && (
          <div className="px-8 py-16 text-center">
            <MessageCircle className="mx-auto mb-4 size-14 text-[var(--text-secondary)]" />
            <p className="text-fs-15 font-medium">No chats yet</p>
            <p className="mt-2 text-fs-13 leading-snug text-[var(--text-secondary)]">Customer, order and delivery conversations appear here.</p>
          </div>
        )}
      </section>

      {/* Conversation: the same surface as the account's own chat */}
      <section className={`market-thread managed-thread dark ${styles.conversation}`} data-open={Boolean(selected)} aria-label="Managed conversation">
        {selected ? <>
          <div className="thread-header thread-floating shrink-0">
            <div className="flex min-h-[54px] items-center gap-1.5 px-2 py-1.5 sm:min-h-[60px] sm:gap-2 sm:px-3 sm:py-2">
              <button type="button" aria-label="Back to conversations" onClick={() => setSelected(null)}
                className={`${styles.back} size-10 shrink-0 items-center justify-center rounded-full text-[var(--text-primary)]/95`}>
                <ChevronLeft className="size-6" />
              </button>
              <div className="thread-contact">
                <Avatar src={selected.avatar} name={selected.name} className="size-9 ring-2 ring-white/20 sm:size-10" />
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-fs-14 font-semibold leading-tight capitalize sm:text-fs-15">{selected.name}</h2>
                  <p className="truncate text-fs-11 text-[var(--text-primary)]/70">Replying as {accountName}</p>
                </div>
              </div>
            </div>
          </div>

          <div ref={scrollRef} onScroll={onScroll} data-chat-messages aria-live="polite" className="chat-bg-pattern chat-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            <div className="mx-auto w-full max-w-4xl space-y-0.5 px-3 pb-4 pt-2 sm:space-y-1 sm:px-4 sm:pb-6">
              {kind === 'direct' && messages.length < total && !loadingThread && (
                <div className="flex justify-center py-2">
                  <button type="button" onClick={() => loadThread(page + 1)} className="rounded-full bg-[var(--bg-primary)] px-3 py-1.5 text-fs-12 font-semibold shadow-sm ring-1 ring-[var(--glass-border)]">Load earlier messages</button>
                </div>
              )}
              {loadingThread ? (
                <p role="status" className="flex items-center justify-center gap-2 py-16 text-fs-13 text-[var(--text-secondary)]"><Loader2 className="size-4 animate-spin" /> Loading conversation...</p>
              ) : !messages.length ? (
                <div className="flex min-h-[42dvh] flex-col items-center justify-center px-8 py-16 text-center">
                  <MessageCircle className="mb-4 size-12 text-[var(--text-secondary)]/70" />
                  <p className="text-fs-15 font-semibold">No messages yet</p>
                  <p className="mt-1 max-w-[280px] text-fs-13 leading-snug text-[var(--text-secondary)]">Send the first message as {accountName}.</p>
                </div>
              ) : messages.map((message, i) => {
                const previous = messages[i - 1], next = messages[i + 1];
                const at = message.createdAt || message.timestamp;
                const own = identity(message.sender_id) === accountId;
                const withPrev = sameGroup(previous, message), withNext = sameGroup(message, next);
                const showDate = !previous || !sameDay(previous.createdAt || previous.timestamp, at);
                const canReply = kind === 'direct' && !message.deleted_everyone;
                return (
                  <div key={identity(message)} data-message-id={identity(message)}>
                    {showDate && (
                      <div className="my-3 flex justify-center sm:my-5">
                        <span className="rounded-lg bg-[var(--bg-primary)]/95 px-2.5 py-1 text-fs-10 font-medium uppercase tracking-wide text-[var(--text-secondary)] shadow-sm ring-1 ring-[var(--glass-border)] sm:text-fs-11">{fmtDate(at)}</span>
                      </div>
                    )}
                    <div className={`group flex w-full min-w-0 items-center gap-1 ${own ? 'justify-end' : 'justify-start'} ${withNext ? 'mb-0.5' : 'mb-1.5 sm:mb-2.5'}`}>
                      {own && canReply && <ReplyButton onClick={() => startReply(message)} />}
                      <div className={`flex min-w-0 max-w-[88%] flex-col gap-0.5 sm:max-w-[72%] lg:max-w-[68%] ${own ? 'items-end' : 'items-start'}`}>
                        <MessageGestures className={withNext ? 'max-w-full' : own ? 'max-w-full tail-right' : 'max-w-full tail-left'}
                          enabled={canReply} canReply={canReply} onHold={() => startReply(message)} onReply={() => startReply(message)}>
                          <article className={`thread-bubble relative min-w-[76px] max-w-full overflow-hidden px-2 py-1.5 text-fs-13 leading-snug break-words [overflow-wrap:anywhere] text-[var(--wa-text)] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] sm:px-2.5 sm:text-fs-14 ${own ? 'wa-own bg-[var(--wa-out)]' : 'bg-[var(--wa-in)]'} ${bubbleRounding(own, withPrev, withNext)}`}>
                            {kind !== 'direct' && !own && !withPrev && <strong className="mb-0.5 block text-fs-12 font-semibold text-[var(--wa-accent)]">{message.sender_name || message.sender_id?.name || selected.name}</strong>}
                            <MessageContext message={message} accountId={accountId} partner={selected.name} own={own} withPrev={withPrev} />
                            <div className="thread-caption flex flex-wrap items-end justify-end gap-x-2">
                              {message.deleted_everyone
                                ? <p className="whitespace-pre-wrap text-fs-13 italic text-[var(--wa-meta)]">This message was deleted</p>
                                : (message.text || !(message.image_url || message.product_reference || message.attachment?.kind || message.metadata?.type === 'story_reply'))
                                  && <p className="mr-auto min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{message.text || 'Shared attachment'}</p>}
                              <div className="-mb-0.5 mt-0.5 flex items-center justify-end gap-1 tabular-nums text-[var(--wa-meta)]">
                                {message.edited_at && !message.deleted_everyone && <span>Edited</span>}
                                <time dateTime={at}>{clock(at)}</time>
                                {own && kind === 'direct' && (message.read_status
                                  ? <CheckCheck className="size-3.5 text-[var(--wa-read)]" aria-label="Read" />
                                  : message.delivered_status ? <CheckCheck className="size-3.5" aria-label="Delivered" /> : <Check className="size-3.5" aria-label="Sent" />)}
                              </div>
                            </div>
                          </article>
                        </MessageGestures>
                      </div>
                      {!own && canReply && <ReplyButton onClick={() => startReply(message)} />}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {threadError && <p role="alert" className={styles.threadError}>{threadError}</p>}

          <form className="thread-composer shrink-0" onSubmit={send}>
            {replyTo && (
              <div className="thread-reply mx-auto flex w-full max-w-4xl min-w-0 items-center gap-2 px-3 pt-2">
                <div className="min-w-0 flex-1">
                  <p className="text-fs-11 font-semibold"><span className="sr-only">Replying to </span>{identity(replyTo.sender_id) === accountId ? 'You' : selected.name}</p>
                  <p className="truncate text-fs-12">{quoteText({ text: replyTo.text, has_image: Boolean(replyTo.image_url), has_product: Boolean(replyTo.product_reference) })}</p>
                </div>
                <button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply" className="flex size-9 shrink-0 items-center justify-center rounded-full"><X className="size-4" /></button>
              </div>
            )}
            <div className="mx-auto flex w-full max-w-4xl min-w-0 items-end gap-1.5 px-2 pb-1 pt-1.5 sm:gap-2 sm:px-3 sm:pb-1.5 sm:pt-2">
              {kind === 'direct' && <>
                <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={sendPhoto} />
                <button type="button" aria-label="Choose photo" disabled={busy || loadingThread} onClick={() => fileRef.current?.click()}
                  className="flex size-11 shrink-0 items-center justify-center text-[var(--text-secondary)] hover:text-[var(--accent)] disabled:opacity-50">
                  {uploading ? <Loader2 className="size-5 animate-spin" /> : <Camera className="size-5" />}
                </button>
              </>}
              <div className="relative flex min-h-[42px] min-w-0 flex-1 items-end overflow-hidden rounded-[22px] bg-[var(--wa-in)]">
                <textarea ref={inputRef} rows={1} aria-label="Message as managed account" value={draft} maxLength={2000} placeholder="Message"
                  onChange={event => { const value = event.target.value; event.target.style.height = 'auto'; event.target.style.height = Math.min(event.target.scrollHeight, 88) + 'px'; setDrafts(previous => ({ ...previous, [currentKey]: value })); }}
                  onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(event); } }}
                  className="max-h-[88px] min-h-[42px] w-full min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-3 py-2.5 leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)]" />
              </div>
              <button type="submit" aria-label="Send" disabled={busy || loadingThread || !draft.trim()}
                className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white transition-opacity disabled:opacity-40">
                {sending ? <Loader2 className="size-5 animate-spin" /> : <Send className="size-5" />}
              </button>
            </div>
            <p className={styles.hint}>Replying as <b>{accountName}</b> · Enter to send, Shift + Enter for a new line</p>
          </form>
        </> : (
          <div className="chat-bg-pattern flex h-full flex-col items-center justify-center px-8 text-center">
            <MessageCircle className="mb-4 size-12 text-[var(--text-secondary)]/70" />
            <p className="text-fs-15 font-semibold">Choose a conversation</p>
            <p className="mt-1 max-w-[300px] text-fs-13 leading-snug text-[var(--text-secondary)]">Read and reply as {accountName}.</p>
          </div>
        )}
      </section>
    </div>
  </div>;
}
