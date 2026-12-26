"use client";

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  Send, X, ChevronLeft, Camera, ArrowLeft, Package, Truck, Navigation,
  MessageCircle, Check, CheckCheck, Loader2, Clock, WifiOff,
  Search, Trash2, Image as ImageIcon, AlertCircle, MoreVertical, UserPlus, Reply, X as CloseIcon, Copy,
  ChevronDown, FileText, Forward, MapPin, Mic, Pencil, Plus, Star
} from 'lucide-react';
import api from '@/services/personalMessagingApi';
import { uploadService } from '@/services/upload';
import { useAuthStore } from '@/hooks/useAuth';
import { toId, useChat } from '@/context/ChatContext';
import { haptic } from '@/lib/haptics';
import socketService from '@/services/socket';
import { QUICK_REPLIES, fmtDate, sameDay, sameGroup, bubbleRounding } from './chat/ChatUtils';
import { toast } from 'react-hot-toast';
import { isOnlineNow } from '@/lib/presence';
import MessageGestures from './chat/MessageGestures';
import AttachmentBubble from './chat/AttachmentBubble';
import {
  REACTIONS, CHAT_FILE_MAX_MB, DOCUMENT_ACCEPT, asChatDocument, attachmentText, canEditMessage,
  findUnread, forwardPayload, groupReactions, isSavedMessage, toggleReaction,
} from './chat/chatFeatures';

const StatusViewer = dynamic(() => import('@/components/status/StatusViewer'), { ssr: false });
const VoiceRecorder = dynamic(() => import('./chat/VoiceRecorder'), { ssr: false });
const ForwardSheet = dynamic(() => import('./chat/ForwardSheet'), { ssr: false });
const ChatSearchPanel = dynamic(() => import('./chat/ChatSearchPanel'), { ssr: false });

const CHAT_FULL_HEIGHT_KEY = 'aura_chat_full_viewport_height';

// ─── Offline Send Queue ───────────────────────────────────────────────────────
// Messages that failed due to a network error are queued here (localStorage) and
// retried automatically the moment the connection is restored — identical to
// how WhatsApp queues messages while offline.

const SEND_QUEUE_KEY = 'aura_send_queue';
const MAX_QUEUE_RETRIES = 6;
// Exponential backoff delays (ms) indexed by retry count.
// retry 0 = immediate, 1 = 3s, 2 = 10s, 3 = 30s, 4 = 60s, 5+ = 120s
const QUEUE_RETRY_DELAYS = [0, 3000, 10000, 30000, 60000, 120000];

const loadQueue = () => {
  if (typeof window === 'undefined') return [];
  try { return JSON.parse(localStorage.getItem(SEND_QUEUE_KEY) || '[]'); } catch { return []; }
};
const saveQueue = (q) => {
  if (typeof window === 'undefined') return;
  localStorage.setItem(SEND_QUEUE_KEY, JSON.stringify(q));
};
/** Quote snapshot of a message, same shape the server stores in reply_to. */
const replyQuote = (msg) => ({
  message_id: msg._id,
  sender_id: msg.sender_id?._id || msg.sender_id,
  text: String(msg.text || attachmentText(msg.attachment)).slice(0, 160),
  has_image: Boolean(msg.image_url),
  has_product: Boolean(msg.product_reference),
});
const quoteText = (q) => q?.text || (q?.has_image ? '📷 Photo' : q?.has_product ? '🛍️ Product' : 'Message');

const enqueueMsg = (item) => {
  saveQueue([...loadQueue(), { ...item, retries: 0, lastAttemptAt: 0, queuedAt: Date.now() }]);
  // Register a Background Sync tag so the SW wakes this tab when connectivity
  // returns, even if the tab is backgrounded at the time.
  if (typeof window !== 'undefined' && 'serviceWorker' in navigator && 'SyncManager' in window) {
    navigator.serviceWorker.ready
      .then((reg) => reg.sync.register('aura-send-queue'))
      .catch(() => {});
  }
};
const dequeueMsg = (clientId) => saveQueue(loadQueue().filter((m) => m.clientId !== clientId));
const isNetworkError = (err) =>
  !err?.response && (
    err?.code === 'ERR_NETWORK' ||
    err?.code === 'ECONNABORTED' ||
    err?.code === 'ETIMEDOUT' ||
    err?.message === 'Network Error' ||
    !navigator.onLine
  );

const getStoredChatFullHeight = () => {
  if (typeof window === 'undefined') return 0;
  try {
    const stored = Number(window.localStorage?.getItem(CHAT_FULL_HEIGHT_KEY));
    return Number.isFinite(stored) && stored > 0 ? stored : 0;
  } catch {
    return 0;
  }
};

const rememberChatFullHeight = (height) => {
  if (typeof window === 'undefined' || !Number.isFinite(height) || height < 500) return;
  try {
    const stored = getStoredChatFullHeight();
    if (height > stored) window.localStorage?.setItem(CHAT_FULL_HEIGHT_KEY, String(Math.round(height)));
  } catch {
    // localStorage can be unavailable in private contexts.
  }
};

const getChatViewportMetrics = () => {
  if (typeof window === 'undefined') return { height: 800, offsetTop: 0, keyboardOpen: false, zoomScale: 1 };
  const viewport = window.visualViewport;
  // layoutHeight: the CSS layout viewport (ignores keyboard, includes address bar)
  const layoutHeight =
    document.documentElement?.clientHeight ||
    window.innerHeight ||
    800;
  // visualHeight: shrinks when the keyboard is open (all browsers)
  const visualHeight = viewport?.height || layoutHeight;
  const offsetTop    = viewport?.offsetTop || 0;

  // Keyboard is open when the visual viewport is meaningfully smaller
  // than the layout viewport. 0.75 is slightly more conservative than
  // the previous 0.78, reducing false positives on Chrome when the
  // address bar collapses.
  const keyboardOpen = Boolean(viewport && visualHeight < layoutHeight * 0.75);

  // -- zoom is now reset to 1 on chat-open, so we never divide by it --
  // Keeping the read here for diagnostics / future use, but NOT dividing.
  const targetHeight = keyboardOpen
    ? visualHeight          // shrunk to visible area above keyboard
    : layoutHeight;         // full layout height (CSS dvh/svh will govern anyway)

  return {
    height: targetHeight,   // no longer divided by zoomScale
    offsetTop: keyboardOpen ? offsetTop : 0,
    keyboardOpen,
    zoomScale: 1,           // always 1 inside chat-open
  };
};

const androidNativeViewportState = {
  normalHeight: 0,
};

const getAndroidNativeViewportMetrics = (keyboardHeight = 0) => {
  if (typeof window === 'undefined') return { height: 800, offsetTop: 0, keyboardOpen: false };
  const layoutHeight = window.innerHeight || document.documentElement?.clientHeight || 800;
  const visualHeight = window.visualViewport?.height || layoutHeight;
  const reportedHeight = Math.max(layoutHeight, visualHeight);
  const keyboardOpen = Number(keyboardHeight || 0) > 0;

  if (!keyboardOpen) {
    androidNativeViewportState.normalHeight = Math.max(
      androidNativeViewportState.normalHeight,
      reportedHeight
    );
  }

  const baseHeight = Math.max(
    androidNativeViewportState.normalHeight || 0,
    reportedHeight
  );
  const nativeAdjustedHeight = Math.max(320, baseHeight - Number(keyboardHeight || 0));
  const webViewAlreadyResized = keyboardOpen && reportedHeight < baseHeight - 24;
  const targetHeight = keyboardOpen
    ? (webViewAlreadyResized ? Math.max(reportedHeight, nativeAdjustedHeight) : nativeAdjustedHeight)
    : baseHeight;
  const screenHeight = window.screen?.height || 0;
  const fullHeight = Math.max(
    Math.max(baseHeight, screenHeight),
    getStoredChatFullHeight()
  );

  return {
    height: targetHeight,
    fullHeight,
    offsetTop: 0,
    keyboardOpen,
    zoomScale: 1,
  };
};

const stableChatViewport = (() => {
  let normalHeight = 0;
  let keyboardHeight = 0;
  let lastMode = 'normal';
  const HEIGHT_JITTER_PX = 18;
  const MIN_KEYBOARD_VIEWPORT_RATIO = 0.52;

  return (metrics) => {
    const mode = metrics.keyboardOpen ? 'keyboard' : 'normal';
    const previous = mode === 'keyboard' ? keyboardHeight : normalHeight;
    let height = metrics.height;
    const keyboardFloor = mode === 'keyboard' && metrics.fullHeight
      ? metrics.fullHeight * MIN_KEYBOARD_VIEWPORT_RATIO
      : 0;

    if (keyboardFloor && metrics.height < keyboardFloor) {
      height = previous && previous >= keyboardFloor ? previous : keyboardFloor;
    } else if (previous && Math.abs(previous - metrics.height) <= HEIGHT_JITTER_PX) {
      height = previous;
    } else if (mode === 'keyboard') {
      keyboardHeight = metrics.height;
    } else {
      normalHeight = Math.max(normalHeight, metrics.height);
      height = normalHeight;
      rememberChatFullHeight(metrics.fullHeight || height);
    }

    if (mode !== lastMode) {
      lastMode = mode;
      if (mode === 'keyboard') keyboardHeight = height;
    }

    return {
      ...metrics,
      height,
      offsetTop: mode === 'keyboard' ? metrics.offsetTop : 0,
      mode,
    };
  };
})();

/**
 * MessagingHub - Premium Global Messaging Center
 * Features: Infinite scroll, typing indicators, grouped bubbles, and search.
 */
export default function MessagingHub({ vendorId: initialVendorId, product, initialData, notificationTitle, onClose, fullPage = false }) {
  const { user } = useAuthStore();
  const router = useRouter();
  const {
    isOpen,
    isSystemWide,
    activePartnerId,
    activeMessages,
    activeConversation,
    conversations,
    typingIndicators,
    onlineUsersMap,
    setActiveConversation,
    upsertConversations,
    upsertMessages,
    receiveMessage,
    reconcileOptimisticMessage,
    markMessageFailed,
    markMessageQueued,
    markConversationRead,
    deleteMessage,
    patchMessage,
    syncInboxFromServer,
  } = useChat();
  // -- State --
  const [input, setInput] = useState('');
  // Message being answered (WhatsApp-style quote); cleared on send or when switching chats.
  const [replyTo, setReplyTo] = useState(null);
  // Own message being edited, with the text that was in the box before: { msg, previous }.
  const [editing, setEditing] = useState(null);
  const [forwardMsg, setForwardMsg] = useState(null);
  const [searchPanel, setSearchPanel] = useState(null); // null | 'search' | 'starred'
  const [attachOpen, setAttachOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  // "3 unread messages" line, fixed where it was when the chat was opened.
  const [unreadMarker, setUnreadMarker] = useState(null);
  const unreadCheckedRef = useRef(null);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [newWhileUp, setNewWhileUp] = useState(0);
  const scrolledUpRef = useRef(false);
  const documentInputRef = useRef(null);
  const pendingFilesRef = useRef(new Map()); // files whose upload failed, for "Retry send"
  const closePanelsRef = useRef(null);
  const panelClosedAtRef = useRef(0);
  const pinBlockedUntilRef = useRef(0);
  const [loading, setLoading] = useState(false);
  const [inboxLoading, setInboxLoading] = useState(false);
  const [pendingSendCount, setPendingSendCount] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [partnerBInfo, setPartnerBInfo] = useState(null);
  const [activeMenuMsgId, setActiveMenuMsgId] = useState(null);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [floatingMenu, setFloatingMenu] = useState(null);
  const [storyViewer, setStoryViewer] = useState({ statuses: null, storyId: null });
  const [mediaPreview, setMediaPreview] = useState(null);
  const failedMediaRef = useRef(new Map());
  const [viewportHeight, setViewportHeight] = useState(() => stableChatViewport(getChatViewportMetrics()));
  const viewportHeightRef = useRef(viewportHeight);
  
  // Pagination
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  
  // Admin compose (new chat with any user)
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeQuery, setComposeQuery] = useState('');
  const [composeResults, setComposeResults] = useState([]);
  const [composeLoading, setComposeLoading] = useState(false);

  // UX Features
  const [isTyping, setIsTyping] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const typingTimeoutRef = useRef(null);
  const typingHeartbeatRef = useRef(null);
  const typingPartnerIdRef = useRef(null);
  const fileInputRef = useRef(null);
  const inputValueRef = useRef('');
  const activePartnerIdRef = useRef(activePartnerId);
  const messagesRef = useRef(activeMessages);
  const initialChatSyncRef = useRef(null);
  // Tracks when we last fetched messages per partner so we can rate-limit pre-send syncs
  const lastConvSyncRef = useRef({});
  const loadConversationRef = useRef(null); // always-fresh reference to loadConversation
  const chatRootRef = useRef(null);
  const viewportSyncRef = useRef(null);
  const viewportResumeUntilRef = useRef(0);
  const lastKeyboardViewportRef = useRef(null);
  const goBackOrCloseRef = useRef(null);  // always-fresh ref — avoids stale closures in back-button effects
  const lastGoBackOrCloseAtRef = useRef(0); // timestamp to debounce dual back-button/popstate triggers
  const backViaButtonRef = useRef(false); // true when browser/hardware back triggered the last navigation
  const suppressPopStateRef = useRef(false); // true during programmatic history.back() — prevents goBackOrClose re-firing
  const hasPushedHistoryRef = useRef(false); // tracks if single dummy history entry was pushed for the overlay
  const drainInProgressRef = useRef(false);  // prevents concurrent drain runs when state mutations re-trigger the effect
  const silentLoadInFlightRef = useRef(false); // prevents stacked silent reloads from 2s poll + pre-send sync + reconnect

  // -- P2P Delivery Threads in Inbox --
  const [deliveryThreads, setDeliveryThreads] = useState([]);
  const [deliveryThreadsLoaded, setDeliveryThreadsLoaded] = useState(false);

  const [deletedConvos, setDeletedConvos] = useState(() => {
    if (typeof window === 'undefined') return {};
    try {
      const stored = JSON.parse(localStorage.getItem('aura_deleted_convos') || '{}');
      if (Array.isArray(stored)) return Object.fromEntries(stored.map((id) => [id, 0]));
      return stored && typeof stored === 'object' ? stored : {};
    } catch {
      return {};
    }
  });
  
  const messagesEndRef = useRef(null);
  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const panelTouchRef = useRef(null);
  const [mobileLayout, setMobileLayout] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(max-width: 767px)').matches;
  });
  const inbox = conversations;
  const messages = activeMessages;
  const partnerInfo = useMemo(() => {
    const fromConversation = activeConversation?.partner;
    const seeded = initialData;
    const hasMeta = (p) => Boolean(
      p?.name || p?.store_name || p?.branding?.store_name || p?.avatar || p?.profile_picture || p?.branding?.logo
    );
    if (hasMeta(fromConversation)) return fromConversation;
    if (hasMeta(seeded)) return seeded;
    return fromConversation || seeded || null;
  }, [activeConversation?.partner, initialData]);
  const hasSeedPartnerData = Boolean(
    partnerInfo?.name ||
    partnerInfo?.store_name ||
    partnerInfo?.branding?.store_name ||
    notificationTitle
  );
  const partnerTyping = Boolean(activePartnerId && typingIndicators[activePartnerId]);
  useEffect(() => {
    setReplyTo(null);
    setEditing(null);
    setForwardMsg(null);
    setSearchPanel(null);
    setAttachOpen(false);
    setRecording(false);
    setUnreadMarker(null);
    unreadCheckedRef.current = null;
    setScrolledUp(false);
    scrolledUpRef.current = false;
    setNewWhileUp(0);
  }, [activePartnerId]);
  useEffect(() => {
    setVoiceSupported(Boolean(window.MediaRecorder && navigator.mediaDevices?.getUserMedia));
  }, []);
  const latestMessageKey = messages.length
    ? messages[messages.length - 1]?._id || messages[messages.length - 1]?.client_id || messages[messages.length - 1]?.createdAt
    : null;
  const draftKey = user?._id && activePartnerId ? `aura_chat_draft:${user._id}:${activePartnerId}` : null;
  const trimmedInput = input.trim();
  const initialVendorKey = initialVendorId?.toString?.() || '';
  const initialDataKey = toId(initialData) || '';

  useEffect(() => {
    const previousPartnerId = activePartnerIdRef.current?.toString?.();
    if (previousPartnerId && previousPartnerId !== activePartnerId?.toString?.()) {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
      if (typingHeartbeatRef.current) clearInterval(typingHeartbeatRef.current);
      typingHeartbeatRef.current = null;
      if (typingPartnerIdRef.current) {
        socketService.emit('typing_stop', { receiver_id: typingPartnerIdRef.current });
      }
      typingPartnerIdRef.current = null;
      setIsTyping(false);

      // Mark the previous thread as read when switching away.
      // messagesRef.current still holds the previous partner's messages at this point
      // (the ref-sync effect runs after this one). We check for at least one unread
      // message to avoid a no-op API call on every thread switch.
      const prevMsgs = messagesRef.current || [];
      const hasUnread = prevMsgs.some(
        (m) => toId(m.sender_id) === previousPartnerId && !m.read_status
      );
      if (hasUnread) {
        // Socket emit gives the sender instant blue-tick feedback.
        socketService.emit('mark_messages_read', { sender_id: previousPartnerId });
        // HTTP call persists the read status and emits server-side socket events for
        // multi-tab sync and any clients not in the same Socket.IO process.
        api.patch(`/chat/read/${previousPartnerId}`)
          .then(() => markConversationRead(previousPartnerId))
          .catch(() => {});
      }
    }
    activePartnerIdRef.current = activePartnerId;
  }, [activePartnerId, markConversationRead]);

  useEffect(() => {
    messagesRef.current = activeMessages;
  }, [activeMessages]);

  useEffect(() => {
    viewportHeightRef.current = viewportHeight;
  }, [viewportHeight]);

  useEffect(() => {
    const objectUrl = mediaPreview?.objectUrl;
    return () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [mediaPreview?.objectUrl]);


  // Count what arrives while the reader is further up (shown on the ↓ button).
  useEffect(() => {
    const last = messagesRef.current?.[messagesRef.current.length - 1];
    if (scrolledUpRef.current && last && toId(last.sender_id) === activePartnerIdRef.current?.toString?.()) {
      setNewWhileUp((count) => count + 1);
    }
  }, [latestMessageKey]);

  useEffect(() => {
    if (!activePartnerId || loadingMore || loading) return;
    // Only pin to bottom if the user is already near the bottom.
    // If they have scrolled up to read history, don't yank them down on
    // incoming socket messages or typing-indicator appearance.
    const scrollEl = scrollRef.current;
    const distanceFromBottom = scrollEl
      ? scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight
      : 0;
    if (distanceFromBottom < 120) {
      scrollToBottom(mobileLayout ? 'auto' : 'smooth');
    }
  }, [activePartnerId, latestMessageKey, partnerTyping, loading, loadingMore, mobileLayout]);

  useEffect(() => {
    if (!activePartnerId) return;

    const requestPresence = () => {
      socketService.emit('check_online_status', { userId: activePartnerId.toString() });
    };

    requestPresence();
    const retries = [750, 2000, 5000].map((delay) => setTimeout(requestPresence, delay));

    // On socket reconnect, also pull any messages that arrived while we were disconnected
    const onReconnect = () => {
      requestPresence();
      const pid = activePartnerIdRef.current;
      if (pid) {
        lastConvSyncRef.current[pid] = 0; // reset rate-limit so sync always fires on reconnect
        loadConversationRef.current?.(pid, 1, { silent: true, skipProfile: true, skipPresence: true });
      }
    };

    socketService.on('connect', onReconnect);
    return () => {
      retries.forEach(clearTimeout);
      socketService.off('connect', onReconnect);
    };
  }, [activePartnerId]);

  useEffect(() => {
    const restoreTypingAfterReconnect = () => {
      const partnerId = typingPartnerIdRef.current;
      if (partnerId && inputValueRef.current.trim()) {
        socketService.emit('typing_start', { receiver_id: partnerId });
      }
    };
    socketService.on('connect', restoreTypingAfterReconnect);
    return () => socketService.off('connect', restoreTypingAfterReconnect);
  }, []);

  useEffect(() => {
    if (!draftKey || typeof window === 'undefined') {
      setInput('');
      inputValueRef.current = '';
      return;
    }

    const savedDraft = localStorage.getItem(draftKey) || '';
    setInput(savedDraft);
    inputValueRef.current = savedDraft;
  }, [draftKey]);

  useEffect(() => {
    if (!mobileLayout || !activePartnerId) return;

    viewportSyncRef.current?.();
    requestAnimationFrame(() => viewportSyncRef.current?.());
    const timers = [80, 180, 360, 700].map(delay => (
      setTimeout(() => viewportSyncRef.current?.(), delay)
    ));
    return () => timers.forEach(clearTimeout);
  }, [activePartnerId, mobileLayout]);

  useEffect(() => {
    // While editing, the box holds the edited message, not a draft.
    if (!draftKey || editing || typeof window === 'undefined') return;

    const timer = setTimeout(() => {
      const draft = input.trim();
      if (draft) localStorage.setItem(draftKey, input);
      else localStorage.removeItem(draftKey);
    }, 120);

    return () => clearTimeout(timer);
  }, [draftKey, input, editing]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 767px)');
    const apply = () => setMobileLayout(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const mobileQuery = window.matchMedia?.('(max-width: 767px)');
    const resetChatRootStyles = () => {
      chatRootRef.current?.style.removeProperty('--chat-shell-height');
      setViewportHeight(null);
    };
    const applyChatShellHeight = (metrics, isMobileChat) => {
      const root = chatRootRef.current;
      if (!root) return;
      if (!isMobileChat) {
        root.style.removeProperty('--chat-shell-height');
        return;
      }
      if (metrics?.keyboardOpen && Number.isFinite(metrics.height) && metrics.height > 0) {
        root.style.setProperty('--chat-shell-height', `${Math.round(metrics.height)}px`);
      } else {
        root.style.removeProperty('--chat-shell-height');
      }
    };
    const syncViewport = () => {
      const rawMetrics = getChatViewportMetrics();
      let metrics = stableChatViewport(rawMetrics);
      const isMobileChat = mobileQuery?.matches ?? window.innerWidth < 768;

      if (!isMobileChat) {
        resetChatRootStyles();
        return;
      }

      applyChatShellHeight(metrics, isMobileChat);

      const previousMetrics = viewportHeightRef.current;
      const resumeActive = Boolean(viewportResumeUntilRef.current && Date.now() < viewportResumeUntilRef.current);
      const focusedComposer = document.activeElement === inputRef.current;
      const lastKeyboardMetrics = lastKeyboardViewportRef.current;
      const implausibleKeyboardShrink = Boolean(
        lastKeyboardMetrics &&
        metrics.mode === 'keyboard' &&
        Math.abs(metrics.height - lastKeyboardMetrics.height) > 64 &&
        (resumeActive || focusedComposer)
      );

      if (implausibleKeyboardShrink) {
        metrics = {
          ...lastKeyboardMetrics,
          keyboardOpen: true,
          mode: 'keyboard',
        };
        scheduleSync(180);
      }

      if (
        previousMetrics &&
        resumeActive &&
        previousMetrics.mode === metrics.mode
      ) {
        return;
      }

      const viewportChanged = !previousMetrics ||
        previousMetrics.mode !== metrics.mode ||
        Math.abs(previousMetrics.height - metrics.height) >= 8;

      setViewportHeight(prev => {
        if (
          prev &&
          prev.mode === metrics.mode &&
          Math.abs(prev.height - metrics.height) < 8
        ) {
          return prev;
        }
        viewportHeightRef.current = metrics;
        return metrics;
      });

      if (metrics.mode === 'keyboard' && !resumeActive) {
        lastKeyboardViewportRef.current = metrics;
      }

      if (viewportChanged && activePartnerIdRef.current) {
        requestAnimationFrame(() => {
          pinToLatestMessage('auto');
        });
        queuePinToLatest([120, 260]);
      }
    };
    viewportSyncRef.current = syncViewport;

    const syncTimers = [];
    const scheduleSync = (delay) => {
      const timer = setTimeout(syncViewport, delay);
      syncTimers.push(timer);
    };
    const releaseComposerBeforeBackground = () => {
      if (document.activeElement === inputRef.current) {
        inputRef.current?.blur?.();
      }
      viewportResumeUntilRef.current = 0;
      requestAnimationFrame(() => {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
      });
    };
    const settleViewportAfterResume = () => {
      if (document.visibilityState === 'hidden') return;
      const wasKeyboardOpen = viewportHeightRef.current?.mode === 'keyboard';
      viewportResumeUntilRef.current = Date.now() + 1800;
      if (wasKeyboardOpen && lastKeyboardViewportRef.current) {
        viewportHeightRef.current = lastKeyboardViewportRef.current;
        setViewportHeight(lastKeyboardViewportRef.current);
        applyChatShellHeight(lastKeyboardViewportRef.current, true);
      }
      requestAnimationFrame(() => {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
        pinToLatestMessage('auto');
      });
      [120, 260, 540, 900, 1300, 1850].forEach(scheduleSync);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') releaseComposerBeforeBackground();
      if (document.visibilityState === 'visible') settleViewportAfterResume();
    };

    syncViewport();
    requestAnimationFrame(syncViewport);
    [80, 180, 360, 700].forEach(scheduleSync);
    window.visualViewport?.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('scroll', syncViewport);
    window.addEventListener('resize', syncViewport);
    window.addEventListener('pageshow', settleViewportAfterResume);
    window.addEventListener('focus', settleViewportAfterResume);
    window.addEventListener('pagehide', releaseComposerBeforeBackground);
    window.addEventListener('blur', releaseComposerBeforeBackground);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.visualViewport?.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('scroll', syncViewport);
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('pageshow', settleViewportAfterResume);
      window.removeEventListener('focus', settleViewportAfterResume);
      window.removeEventListener('pagehide', releaseComposerBeforeBackground);
      window.removeEventListener('blur', releaseComposerBeforeBackground);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      syncTimers.forEach(clearTimeout);
      viewportSyncRef.current = null;
      resetChatRootStyles();
    };
  }, []);

  useEffect(() => {
    if (!mobileLayout || typeof document === 'undefined') return;

    const root = document.documentElement;
    const body = document.body;
    const previousRootOverflow = root.style.overflow;
    const previousBodyOverflow = body.style.overflow;
    const previousRootOverscroll = root.style.overscrollBehavior;
    const previousBodyOverscroll = body.style.overscrollBehavior;

    root.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    root.style.overscrollBehavior = 'none';
    body.style.overscrollBehavior = 'none';
    root.classList.add('chat-open');

    return () => {
      root.style.overflow = previousRootOverflow;
      body.style.overflow = previousBodyOverflow;
      root.style.overscrollBehavior = previousRootOverscroll;
      body.style.overscrollBehavior = previousBodyOverscroll;
      root.classList.remove('chat-open');
    };
  }, [mobileLayout]);

  const hideConversation = (partnerId) => {
    const updated = { ...deletedConvos, [partnerId]: Date.now() };
    setDeletedConvos(updated);
    localStorage.setItem('aura_deleted_convos', JSON.stringify(updated));
    setActiveConversation(null);
    syncInboxFromServer?.();
  };

  const pinToLatestMessage = (behavior = 'auto') => {
    // A scroll to the bottom planned just before a jump must not undo it.
    if (Date.now() < pinBlockedUntilRef.current) return;
    const scrollEl = scrollRef.current;
    if (scrollEl) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
  };

  const queuePinToLatest = (delays = [0, 80, 180, 320]) => {
    delays.forEach((delay) => {
      setTimeout(() => {
        requestAnimationFrame(() => pinToLatestMessage('auto'));
      }, delay);
    });
  };

  /** Opening a chat with unread messages starts at the first of them, like WhatsApp. */
  const showUnreadMarker = () => {
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
      const marker = el.querySelector('[data-unread-marker]');
      if (!marker) return;
      const above = marker.getBoundingClientRect().top - el.getBoundingClientRect().top - 8;
      if (above < 0) el.scrollTop += above;
    });
  };

  const scrollToBottom = (behavior = 'smooth') => {
    setTimeout(() => {
      requestAnimationFrame(() => pinToLatestMessage(behavior));
    }, behavior === 'smooth' ? 100 : 0);
  };

  const keepChatInView = (behavior = 'auto') => {
    if (typeof window === 'undefined') return;
    requestAnimationFrame(() => {
      if (window.scrollY !== 0) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      pinToLatestMessage(behavior);
    });
  };

  const resetComposerHeight = () => {
    requestAnimationFrame(() => {
      if (!inputRef.current) return;
      inputRef.current.style.height = 'auto';
      inputRef.current.style.height = '42px';
      keepChatInView('auto');
    });
  };

  const keepComposerFocusedAfterSend = () => {
    if (!mobileLayout || !inputRef.current) return;

    const focusComposer = () => {
      inputRef.current?.focus?.({ preventScroll: true });
      viewportSyncRef.current?.();
      pinToLatestMessage('auto');
    };

    requestAnimationFrame(focusComposer);
    setTimeout(focusComposer, 60);
    setTimeout(focusComposer, 160);
  };

  const releaseMobileKeyboard = () => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const active = document.activeElement;
    if (active && typeof active.blur === 'function') active.blur();
    inputRef.current?.blur?.();

    const settle = () => {
      scrollToBottom('auto');
      if (window.visualViewport) {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      }
      document.body.style.transform = 'translateZ(0)';
      requestAnimationFrame(() => {
        document.body.style.transform = '';
      });
    };

    requestAnimationFrame(settle);
    setTimeout(settle, 180);
    setTimeout(settle, 420);
  };

  useEffect(() => {
    const syncKey = `${initialVendorKey || 'inbox'}:${initialDataKey || 'no-data'}`;
    if (initialChatSyncRef.current === syncKey) return;
    initialChatSyncRef.current = syncKey;

    setActiveConversation(initialVendorKey || null, initialData || null);
    setPage(1);
    setHasMore(true);
  }, [initialVendorKey, initialDataKey, setActiveConversation]);

  // -- Data Fetching --
  useEffect(() => {
    if (activePartnerId) {
      loadConversation(activePartnerId, 1, {
        silent: hasSeedPartnerData,
        skipProfile: hasSeedPartnerData,
      });
    } else {
      loadInbox({ silent: inbox.length > 0 });
    }
  }, [activePartnerId, isSystemWide, hasSeedPartnerData]);

  // ── Load P2P delivery threads for inbox ──
  useEffect(() => {
    if (!user?._id) return;
    let cancelled = false;
    const fetchDeliveryThreads = async () => {
      try {
        const res = await api.get('/messages/shipment-threads/mine');
        if (!cancelled && res.data?.success) {
          setDeliveryThreads(res.data.data?.threads || []);
          setDeliveryThreadsLoaded(true);
        }
      } catch { /* ignore */ }
    };
    fetchDeliveryThreads();
    const iv = setInterval(fetchDeliveryThreads, 30000);
    // Refresh immediately when a shipment message notification arrives
    const handleNotif = (payload) => {
      if (payload?.type === 'shipment_message' || payload?.type === 'order_message') {
        fetchDeliveryThreads();
      }
    };
    socketService.on('notification', handleNotif);
    return () => { cancelled = true; clearInterval(iv); socketService.off('notification', handleNotif); };
  }, [user?._id]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleFocus = (event) => {
      const partnerId = event.detail?.partnerId?.toString();
      if (!partnerId) return;
      setActiveConversation(partnerId, event.detail?.partnerData || null, event.detail?.notificationTitle);
      // Use ref so we always call the latest loadConversation, never a stale closure
      loadConversationRef.current?.(partnerId, 1, {
        silent: true,
        skipProfile: Boolean(event.detail?.partnerData),
        skipPresence: Boolean(event.detail?.skipPresence),
      });
      queuePinToLatest([0, 80, 180, 360]);
    };
    window.addEventListener('aura_chat_focus', handleFocus);
    return () => window.removeEventListener('aura_chat_focus', handleFocus);
  }, [setActiveConversation]);

  useEffect(() => {
    if (!activePartnerId) return;

    let stopped = false;
    const reconcileActiveConversation = () => {
      if (stopped || document.visibilityState === 'hidden') return;
      loadConversation(activePartnerId, 1, {
        silent: true,
        skipProfile: true,
        skipPresence: true,
      });
    };

    // Socket.IO gives the instant path. This small foreground reconciliation
    // closes the at-most-once gap if a mobile radio drops a single socket frame.
    const warmup = setTimeout(reconcileActiveConversation, 1200);
    const interval = setInterval(reconcileActiveConversation, 2000);

    return () => {
      stopped = true;
      clearTimeout(warmup);
      clearInterval(interval);
    };
  }, [activePartnerId, isSystemWide, partnerBInfo?._id]);

  useEffect(() => {
    if (activePartnerId) return;

    let stopped = false;
    const pollInboxIfSocketUnavailable = () => {
      if (stopped || socketService.isConnected()) return;
      loadInbox({ silent: true });
    };

    const interval = setInterval(pollInboxIfSocketUnavailable, 20000);
    return () => {
      stopped = true;
      clearInterval(interval);
    };
  }, [activePartnerId, isSystemWide]);

  // Reload active conversation when tab becomes visible again (e.g. after replying to a status)
  useEffect(() => {
    const handleVisibilityResume = () => {
      if (document.visibilityState !== 'visible') return;
      if (!activePartnerIdRef.current) return;
      // Use ref so we always have the latest loadConversation and activePartnerId
      loadConversationRef.current?.(activePartnerIdRef.current, 1, {
        silent: true,
        skipProfile: true,
        skipPresence: true,
      });
    };
    document.addEventListener('visibilitychange', handleVisibilityResume);
    return () => document.removeEventListener('visibilitychange', handleVisibilityResume);
  }, []);

  // Pull the active conversation immediately when SocketProvider signals a message arrived
  // via push while the socket was down (no toast needed — message just appears in-chat).
  useEffect(() => {
    const onPullConversation = (e) => {
      const pid = e.detail?.partnerId?.toString?.();
      if (!pid || pid !== activePartnerIdRef.current?.toString?.()) return;
      loadConversationRef.current?.(pid, 1, { silent: true, skipProfile: true, skipPresence: true });
    };
    window.addEventListener('aura:pull-conversation', onPullConversation);
    return () => window.removeEventListener('aura:pull-conversation', onPullConversation);
  }, []);

  const loadInbox = async (options = {}) => {
    const silent = Boolean(options.silent);
    if (!silent) setInboxLoading(true);
    try {
      const endpoint = isSystemWide ? '/chat/admin/inbox' : '/chat';
      const res = await api.get(endpoint);
      if (res.data.success) {
        upsertConversations(res.data.data.activeChats || []);
      }
    } catch (err) {
      console.error('Inbox load failed:', err);
    } finally {
      if (!silent) setInboxLoading(false);
    }
  };

  // Admin compose: search users to start a new chat
  const composeTimerRef = useRef(null);
  useEffect(() => {
    if (!isSystemWide || !composeOpen) return;
    if (!composeQuery.trim() || composeQuery.trim().length < 2) {
      setComposeResults([]);
      return;
    }
    clearTimeout(composeTimerRef.current);
    composeTimerRef.current = setTimeout(async () => {
      setComposeLoading(true);
      try {
        const res = await api.get('/admin/users', { params: { search: composeQuery.trim(), limit: 15 } });
        if (res.data?.success) {
          setComposeResults((res.data.data?.users || []).filter(u => u._id !== user?._id));
        }
      } catch (err) {
        console.error('Compose search failed:', err);
      } finally {
        setComposeLoading(false);
      }
    }, 300);
    return () => clearTimeout(composeTimerRef.current);
  }, [composeQuery, composeOpen, isSystemWide, user?._id]);

  const loadConversation = async (pid, pageNum = 1, options = {}) => {
    const silent = Boolean(options.silent);

    // Skip concurrent silent page-1 loads — the 2s poll, pre-send sync, and
    // reconnect handler can all fire at once; only the first one needs to run.
    if (silent && pageNum === 1) {
      if (silentLoadInFlightRef.current) return;
      silentLoadInFlightRef.current = true;
    }

    if (!silent) {
      if (pageNum === 1) setLoading(true);
      else setLoadingMore(true);
    }

    try {
      let chatEndpoint = `/chat/${pid}?page=${pageNum}&limit=30`;
      // Older pages go by cursor (messages before the oldest one shown): page
      // offsets shift as new messages arrive and could skip history.
      const oldestId = pageNum > 1 ? messagesRef.current.find((m) => /^[a-f0-9]{24}$/i.test(String(m?._id || "")))?._id : null;
      if (oldestId) chatEndpoint = `/chat/${pid}?before=${oldestId}&limit=30`;
      if (isSystemWide && partnerBInfo) {
        const pid2 = partnerBInfo?._id || partnerBInfo;
        chatEndpoint = `/chat/admin/all?userA=${pid}&userB=${pid2}&page=${pageNum}&limit=30`;
      }

      const shouldFetchProfile = pageNum === 1 && !options.skipProfile && !(
        activePartnerId?.toString?.() === pid?.toString?.() &&
        (partnerInfo?.name || partnerInfo?.store_name || partnerInfo?.branding?.logo || partnerInfo?.avatar)
      );

      const [chatRes, partnerRes] = await Promise.all([
        api.get(chatEndpoint),
        shouldFetchProfile ? api.get(`/auth/users/${pid}`).catch(() => null) : Promise.resolve(null)
      ]);

      if (chatRes.data.success) {
        const newMsgs = chatRes.data.data?.messages || [];
        const newestId = newMsgs[newMsgs.length - 1]?._id;
        const nothingNew = silent && Boolean(newestId) && messagesRef.current.some((m) => m._id === newestId);
        const total = chatRes.data.data?.total || 0;
        
        if (pageNum > 1 && scrollRef.current) {
          const prevScrollHeight = scrollRef.current.scrollHeight;
          const prevScrollTop = scrollRef.current.scrollTop;
          
          upsertMessages(pid, newMsgs, { prepend: true });
          setHasMore(typeof chatRes.data.data?.has_more === "boolean" ? chatRes.data.data.has_more : (messagesRef.current.length + newMsgs.length) < total);
          
          setTimeout(() => {
            if (scrollRef.current) {
              const newScrollHeight = scrollRef.current.scrollHeight;
              scrollRef.current.scrollTop = prevScrollTop + (newScrollHeight - prevScrollHeight);
            }
          }, 50);
        } else {
          upsertMessages(pid, newMsgs);
          // A history pull is also a successful receipt. This covers the rare
          // case where a socket frame was lost but the reconciliation request
          // restored the message a moment later.
          const currentUserId = user?._id?.toString?.();
          newMsgs.forEach((message) => {
            if (
              message?._id &&
              !message.delivered_status &&
              toId(message.receiver_id) === currentUserId
            ) {
              socketService.emit('message_received', { messageId: message._id.toString() });
            }
          });
          setHasMore(typeof chatRes.data.data?.has_more === "boolean" ? chatRes.data.data.has_more : newMsgs.length < total);
          // Only pin to bottom if the user is already near the bottom (or this
          // is an explicit non-silent load). Silent background syncs (syncActivePid,
          // pre-send refresh, socket reconnect) must not yank the user away from
          // old messages they are currently reading.
          const scrollEl = scrollRef.current;
          const distanceFromBottom = scrollEl
            ? scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight
            : 0;
          const userIsNearBottom = distanceFromBottom < 120;
          let unread = null;
          if (!isSystemWide && unreadCheckedRef.current !== pid.toString() && activePartnerIdRef.current?.toString() === pid.toString()) {
            unreadCheckedRef.current = pid.toString();
            unread = findUnread(newMsgs, pid);
            if (unread) setUnreadMarker({ partnerId: pid.toString(), ...unread, more: unread.count === newMsgs.length && total > newMsgs.length });
          }
          if (unread) {
            [0, 80, 200, 400].forEach((delay) => setTimeout(showUnreadMarker, delay));
          } else if (!silent || (userIsNearBottom && !nothingNew)) {
            scrollToBottom(silent ? 'smooth' : 'auto');
            queuePinToLatest([0, 80, 200, 400]);
          }
          const hasUnreadFromPartner = newMsgs.some((msg) =>
            toId(msg.sender_id) === pid?.toString?.() && !msg.read_status
          );
          if (hasUnreadFromPartner) {
            markAsRead(pid);
          }
        }
      }
      
      // Prefer explicit partner profile when available
      if (partnerRes?.data?.success) {
        setActiveConversation(pid, partnerRes.data.data?.user || partnerRes.data.user);
      } else {
        // Fallback: derive partner info from messages if profile endpoint failed
        try {
          const fromMsgs = (chatRes.data.data?.messages || []);
          // Find first message where sender or receiver is a populated object
          const found = fromMsgs.find(m => {
            const s = m.sender_id;
            const r = m.receiver_id;
            return (s && typeof s === 'object' && (s.name || s.avatar || s.store_name)) || (r && typeof r === 'object' && (r.name || r.avatar || r.store_name));
          });
          if (found) {
            const candidate = ((found.sender_id && ((found.sender_id._id || found.sender_id) !== user?._id?.toString())) ? found.sender_id : found.receiver_id);
            if (candidate && typeof candidate === 'object') {
              setActiveConversation(pid, candidate);
            }
          }
        } catch (e) {
          // ignore fallback failures
        }
      }

      // Query real-time presence status (more accurate than DB field)
      if (pageNum === 1 && !options.skipPresence) {
        socketService.emit('check_online_status', { userId: pid.toString() });
      }
    } catch (err) {
      console.error('Conversation load error:', err);
    } finally {
      if (silent && pageNum === 1) silentLoadInFlightRef.current = false;
      if (!silent) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  // Keep ref current so event handlers never close over a stale copy
  loadConversationRef.current = loadConversation;

  // Fire-and-forget silent refresh of the active conversation, rate-limited to once per 2s per partner.
  // Called on input focus and just before send to ensure pending messages are visible before the
  // user's optimistic bubble is added — instant on all platforms (web, PWA, APK).
  const syncActivePid = (pid) => {
    if (!pid) return;
    const now = Date.now();
    if (now - (lastConvSyncRef.current[pid] || 0) < 500) return;
    lastConvSyncRef.current[pid] = now;
    loadConversationRef.current?.(pid, 1, { silent: true, skipProfile: true, skipPresence: true });
  };

  // ── Offline queue drain ───────────────────────────────────────────────────
  // Iterate queued messages and POST them to the server. The backend is idempotent
  // on client_id so re-submitting a message that already reached the server is safe.
  const drainSendQueue = useCallback(async () => {
    if (drainInProgressRef.current) return;
    // Snapshot the queue once so mutations during the loop (saveQueue, dequeueMsg)
    // don't cause items to be processed twice or skipped.
    const queue = loadQueue();
    if (queue.length === 0) return;
    drainInProgressRef.current = true;
    try {
    for (const item of queue) {
      if (item.retries >= MAX_QUEUE_RETRIES) {
        dequeueMsg(item.clientId);
        markMessageFailed(item.partnerId, item.tempId);
        continue;
      }
      // Exponential backoff: skip items whose back-off window hasn't elapsed yet.
      const delay = QUEUE_RETRY_DELAYS[Math.min(item.retries, QUEUE_RETRY_DELAYS.length - 1)];
      if (Date.now() - (item.lastAttemptAt || 0) < delay) continue;

      try {
        const res = await api.post('/chat', {
          receiver_id: item.partnerId,
          text: item.text || '',
          image_url: item.imageUrl || null,
          client_id: item.clientId,
          ...(item.productRef && { product_reference: item.productRef }),
          ...(item.replyTo && { reply_to: item.replyTo }),
          ...(item.attachment && { attachment: item.attachment }),
          ...(item.forwarded && { forwarded: true }),
        }, { timeout: 12_000, __skipRetry: true });
        if (res.data.success) {
          dequeueMsg(item.clientId);
          const realMsg = res.data.data?.message || res.data.message;
          reconcileOptimisticMessage(item.partnerId, item.tempId, realMsg, item.clientId);
        }
      } catch (err) {
        if (isNetworkError(err)) {
          saveQueue(loadQueue().map((m) => m.clientId === item.clientId
            ? { ...m, retries: m.retries + 1, lastAttemptAt: Date.now() }
            : m));
        } else {
          dequeueMsg(item.clientId);
          markMessageFailed(item.partnerId, item.tempId);
        }
      }
    }
    } finally {
      drainInProgressRef.current = false;
    }
  }, [reconcileOptimisticMessage, markMessageFailed, markMessageQueued]);

  // Drain on mount (catches messages queued in a previous session), and again
  // whenever the socket reconnects, the browser goes back online, or the SW
  // fires a Background Sync event (covers backgrounded tabs).
  useEffect(() => {
    drainSendQueue();
    const onOnline = () => drainSendQueue();
    const onConnect = () => drainSendQueue();
    const onSWMessage = (event) => {
      if (event.data?.type === 'drain-send-queue') drainSendQueue();
    };
    window.addEventListener('online', onOnline);
    socketService.on('connect', onConnect);
    navigator.serviceWorker?.addEventListener('message', onSWMessage);
    return () => {
      window.removeEventListener('online', onOnline);
      socketService.off('connect', onConnect);
      navigator.serviceWorker?.removeEventListener('message', onSWMessage);
    };
  }, [drainSendQueue]);

  const locallyUpdateInbox = (msg) => {
    if (!msg) return;
    const currentUserId = user?._id?.toString();
    const senderId = toId(msg.sender_id);
    const receiverId = toId(msg.receiver_id);
    const partnerId = senderId === currentUserId ? receiverId : senderId;
    receiveMessage(msg, {
      partnerId,
      isActive: Boolean(partnerId && activePartnerIdRef.current === partnerId),
    });
  };

  const markAsRead = async (pid) => {
    try {
      await api.patch(`/chat/read/${pid}`);
      markConversationRead(pid);
    } catch (err) {
      console.error('Mark read failed:', err);
    }
  };

  const handleScroll = (e) => {
    if (!activePartnerId) return;
    const away = e.target.scrollHeight - e.target.scrollTop - e.target.clientHeight;
    const up = away > 240;
    if (up !== scrolledUpRef.current) {
      scrolledUpRef.current = up;
      setScrolledUp(up);
      if (!up) setNewWhileUp(0);
    }
    if (e.target.scrollTop === 0 && hasMore && !loadingMore) {
      const nextPage = page + 1;
      setPage(nextPage);
      loadConversation(activePartnerId, nextPage);
    }
  };

  const handleDeleteMessage = async (messageId, type) => {
    try {
      const res = await api.delete(`/chat/message/${messageId}`, { data: { type } });
      if (res.data.success) {
        deleteMessage({
          messageId,
          deletedFor: type === 'everyone' ? 'everyone' : 'me',
          text: 'This message was deleted',
        });
        setActiveMenuMsgId(null);
        setFloatingMenu(null);
      }
    } catch (err) {
      console.error('Delete message failed:', err);
    }
  };

  // -- WhatsApp-style message actions --
  const reactTo = async (msg, emoji) => {
    closeFloatingMenu();
    const before = msg.reactions || [];
    const after = toggleReaction(before, user?._id, emoji);
    patchMessage(msg._id, { reactions: after });
    haptic();
    try {
      const res = await api.post(`/chat/message/${msg._id}/react`, { emoji: after.length < before.length ? '' : emoji });
      patchMessage(msg._id, { reactions: res.data.data.reactions });
    } catch (err) {
      patchMessage(msg._id, { reactions: before });
      toast.error(err?.response?.data?.message || 'The reaction was not sent.');
    }
  };

  const toggleStarred = async (msg) => {
    closeFloatingMenu();
    patchMessage(msg._id, { starred: !msg.starred });
    try {
      const res = await api.post(`/chat/message/${msg._id}/star`);
      patchMessage(msg._id, { starred: res.data.data.starred });
    } catch {
      patchMessage(msg._id, { starred: Boolean(msg.starred) });
      toast.error('Could not change the star.');
    }
  };

  const setComposerText = (value) => {
    inputValueRef.current = value;
    setInput(value);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 88)}px`;
    });
  };

  const startEditing = (msg) => {
    setEditing({ msg, previous: editing ? editing.previous : inputValueRef.current });
    setReplyTo(null);
    closeFloatingMenu();
    setComposerText(msg.text);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const stopEditing = () => {
    if (!editing) return;
    setComposerText(editing.previous || '');
    setEditing(null);
  };

  const saveEdit = async () => {
    const { msg } = editing;
    const text = inputValueRef.current.trim();
    if (!text) return;
    stopEditing();
    if (text === msg.text) return;
    patchMessage(msg._id, { text, edited_at: new Date().toISOString() });
    try {
      await api.patch(`/chat/message/${msg._id}`, { text });
    } catch (err) {
      patchMessage(msg._id, { text: msg.text, edited_at: msg.edited_at || null });
      toast.error(err?.response?.data?.message || 'The message was not changed.');
    }
  };

  const findMessageElement = (messageId) =>
    scrollRef.current?.querySelector(`[data-message-id="${messageId}"]`) || null;

  /** Scroll to a message and flash it, loading older messages until it is there. */
  const jumpToMessage = async (messageId) => {
    const id = String(messageId || '');
    setSearchPanel(null);
    if (!/^[a-f0-9]{24}$/i.test(id) || !activePartnerId) return;
    const pid = activePartnerId.toString();
    let el = findMessageElement(id);
    if (!el && !isSystemWide) {
      const loadingToast = toast.loading('Finding the message…');
      try {
        let oldest = messagesRef.current.find(isSavedMessage)?._id;
        let found = false;
        for (let i = 0; i < 30 && oldest && !found; i += 1) {
          const res = await api.get(`/chat/${pid}?before=${oldest}&limit=100`);
          if (activePartnerIdRef.current?.toString() !== pid) return;
          const older = res.data?.data?.messages || [];
          if (!older.length) break;
          upsertMessages(pid, older, { prepend: true });
          found = older.some((m) => String(m._id) === id);
          oldest = older[0]._id;
          const more = Boolean(res.data?.data?.has_more);
          setHasMore(more);
          if (!more) break;
        }
        for (let i = 0; i < 20 && found && !el; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          el = findMessageElement(id);
        }
      } catch { /* reported below */ } finally {
        toast.dismiss(loadingToast);
      }
    }
    const box = scrollRef.current;
    if (!el || !box) { toast.error('That message could not be found.'); return; }
    pinBlockedUntilRef.current = Date.now() + 1000;
    // Move only the chat, never the page behind it.
    const offset = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTop += offset - Math.max(16, (box.clientHeight - el.offsetHeight) / 2);
    el.animate?.([{ backgroundColor: 'rgba(22,101,52,0.35)' }, { backgroundColor: 'rgba(22,101,52,0)' }], { duration: 1600, easing: 'ease-out' });
  };

  /**
   * Send a file, a location or a forwarded message. The bubble shows at once;
   * a file uploads behind it. Offline messages join the normal send queue.
   */
  const sendExtra = async ({ partnerId, text = '', imageUrl = null, attachment = null, product: shared = null, forwarded = false, file = null, quoted = null, retry = null }) => {
    const stamp = Date.now();
    const random = Math.random().toString(36).slice(2);
    const tempId = retry?._id || `opt-${stamp}-${random}`;
    const clientId = retry?.client_id || `client-${stamp}-${random}`;
    const isActive = activePartnerIdRef.current?.toString() === partnerId;
    const productId = shared?._id || shared || null;
    let ready = attachment;
    let uploaded = !file;

    receiveMessage({
      _id: tempId,
      client_id: clientId,
      text,
      image_url: imageUrl,
      attachment,
      product_reference: shared,
      forwarded,
      reply_to: quoted,
      _uploading: Boolean(file),
      sender_id: user?._id,
      receiver_id: partnerId,
      createdAt: new Date().toISOString(),
      status: 'sending',
      delivered_status: onlineUsersMap[partnerId] === true,
    }, { partnerId, isActive });
    if (isActive) { setUnreadMarker(null); queuePinToLatest([0, 80, 180]); }

    try {
      if (file) {
        const result = await uploadService.uploadChatFile(file);
        ready = { ...attachment, url: result.data.url };
        uploaded = true;
        pendingFilesRef.current.delete(tempId);
        patchMessage(tempId, { attachment: ready, _uploading: false });
        if (attachment?.url?.startsWith('blob:')) URL.revokeObjectURL(attachment.url);
      }
      const res = await api.post('/chat', {
        receiver_id: partnerId,
        text,
        image_url: imageUrl,
        client_id: clientId,
        ...(ready && { attachment: ready }),
        ...(forwarded && { forwarded: true }),
        ...(productId && { product_reference: productId }),
        ...(quoted?.message_id && { reply_to: quoted.message_id }),
      }, { timeout: 12_000, __skipRetry: true });
      reconcileOptimisticMessage(partnerId, tempId, res.data.data?.message || res.data.message, clientId);
      return true;
    } catch (err) {
      if (uploaded && isNetworkError(err)) {
        enqueueMsg({ partnerId, text, imageUrl, attachment: ready, forwarded, clientId, tempId, productRef: productId, replyTo: quoted?.message_id || null });
        markMessageQueued(partnerId, tempId);
        return true;
      }
      if (!uploaded) pendingFilesRef.current.set(tempId, file);
      markMessageFailed(partnerId, tempId);
      toast.error(err?.response?.data?.message || 'Not sent. Tap "Retry send" to try again.');
      return false;
    }
  };

  const sendFile = (file, details) => {
    const quoted = replyTo ? replyQuote(replyTo) : null;
    setReplyTo(null);
    sendExtra({
      partnerId: activePartnerId.toString(),
      file,
      quoted,
      attachment: { url: URL.createObjectURL(file), name: file.name, size: file.size, mime: file.type, ...details },
    });
  };

  const handleDocuments = (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!activePartnerId) return;
    for (const picked of files.slice(0, 10)) {
      const file = asChatDocument(picked);
      if (!file) toast.error(`${picked.name}: only PDF, Word, Excel, PowerPoint, text, CSV and ZIP files can be sent.`);
      else if (file.size > CHAT_FILE_MAX_MB * 1024 * 1024) toast.error(`${picked.name} is larger than ${CHAT_FILE_MAX_MB} MB.`);
      else sendFile(file, { kind: 'document' });
    }
  };

  const shareLocation = () => {
    setAttachOpen(false);
    const partnerId = activePartnerId?.toString();
    if (!partnerId) return;
    if (!navigator.geolocation) { toast.error('Location is not available on this device.'); return; }
    if (!confirm(`Send your current location to ${partnerName || 'this person'}?`)) return;
    const waiting = toast.loading('Getting your location…');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        toast.dismiss(waiting);
        sendExtra({ partnerId, attachment: { kind: 'location', lat: coords.latitude, lng: coords.longitude, label: 'Current location' } });
      },
      (err) => {
        toast.dismiss(waiting);
        toast.error(err.code === 1 ? 'Allow location access to share where you are.' : 'Your location could not be found. Try again.');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
    );
  };

  const forwardTo = async (partnerIds) => {
    const payload = forwardPayload(forwardMsg);
    setForwardMsg(null);
    const results = await Promise.all(partnerIds.map((partnerId) => sendExtra({ partnerId, ...payload, forwarded: true })));
    if (results.every(Boolean)) toast.success('Forwarded');
  };

  const retrySend = (msg) => {
    const media = failedMediaRef.current.get(msg._id);
    if (media) { setMediaPreview(media); return; }
    const file = pendingFilesRef.current.get(msg._id) || null;
    if (!file && msg.attachment?.url?.startsWith('blob:')) { toast.error('Choose the file again to send it.'); return; }
    if (file || msg.attachment || msg.forwarded) {
      sendExtra({ partnerId: toId(msg.receiver_id), text: msg.text || '', imageUrl: msg.image_url || null, attachment: msg.attachment || null, product: msg.product_reference || null, forwarded: Boolean(msg.forwarded), file, quoted: msg.reply_to || null, retry: msg });
      return;
    }
    handleSend(msg.text, msg.image_url || null, msg);
  };

  // -- Typing Logic --
  const handleTyping = (val) => {
    inputValueRef.current = val;
    setInput(val);
    const targetPartnerId = activePartnerId?.toString?.();
    if (!targetPartnerId) return;

    if (!val.trim()) {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
      if (typingHeartbeatRef.current) clearInterval(typingHeartbeatRef.current);
      typingHeartbeatRef.current = null;
      if (typingPartnerIdRef.current) {
        socketService.emit('typing_stop', { receiver_id: typingPartnerIdRef.current });
      }
      typingPartnerIdRef.current = null;
      setIsTyping(false);
      return;
    }

    if (!isTyping || typingPartnerIdRef.current !== targetPartnerId) {
      if (typingPartnerIdRef.current && typingPartnerIdRef.current !== targetPartnerId) {
        socketService.emit('typing_stop', { receiver_id: typingPartnerIdRef.current });
        if (typingHeartbeatRef.current) clearInterval(typingHeartbeatRef.current);
      }
      setIsTyping(true);
      typingPartnerIdRef.current = targetPartnerId;
      socketService.emit('typing_start', { receiver_id: targetPartnerId });
      // Heartbeat at 1500ms — keeps the receiver's 3s indicator alive during long typing sessions.
      // Using 1500ms (not 2000ms) so the idle-stop timeout (2500ms) always fires first,
      // preventing both from co-firing in the same event-loop tick (race → flicker).
      if (typingHeartbeatRef.current) clearInterval(typingHeartbeatRef.current);
      typingHeartbeatRef.current = setInterval(() => {
        if (typingPartnerIdRef.current) {
          socketService.emit('typing_start', { receiver_id: typingPartnerIdRef.current });
        }
      }, 800);
    }

    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    // 2500ms idle timeout — longer than heartbeat interval so the heartbeat always fires
    // and clears itself before the idle stop, eliminating the heartbeat/stop race.
    typingTimeoutRef.current = setTimeout(() => {
      const partnerId = typingPartnerIdRef.current;
      setIsTyping(false);
      typingPartnerIdRef.current = null;
      if (typingHeartbeatRef.current) clearInterval(typingHeartbeatRef.current);
      typingHeartbeatRef.current = null;
      if (partnerId) socketService.emit('typing_stop', { receiver_id: partnerId });
    }, 4500);
  };

  const closeMediaPreview = () => {
    setMediaPreview((current) => {
      if (current?.objectUrl) URL.revokeObjectURL(current.objectUrl);
      return null;
    });
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !activePartnerId) return;

    // Android Capacitor gallery files often arrive as 'application/octet-stream'.
    // Fall back to extension-based detection so valid images aren't rejected.
    const isImage = file.type?.startsWith('image/') ||
      /\.(jpe?g|png|gif|webp|heic|heif|bmp|avif)$/i.test(file.name || '');
    if (!isImage) {
      toast.error('Select an image to send.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    // Use FileReader data URL instead of URL.createObjectURL — blob URLs can fail
    // to display in Android WebView when the file MIME type is octet-stream.
    const reader = new FileReader();
    reader.onload = (ev) => {
      let url = ev.target.result;
      // Android gallery often returns MIME type 'application/octet-stream'.
      // FileReader then produces data:application/octet-stream;base64,... which
      // <img> refuses to render. Force image/jpeg so the browser treats it as
      // an image regardless of how Capacitor labelled the file.
      if (url && url.startsWith('data:application/octet-stream')) {
        url = url.replace('data:application/octet-stream', 'data:image/jpeg');
      }
      setMediaPreview({
        mode: 'compose',
        file,
        url,
        objectUrl: null, // no blob URL to revoke
        caption: inputValueRef.current || input,
      });
    };
    reader.onerror = () => {
      toast.error('Could not load selected image.');
      if (fileInputRef.current) fileInputRef.current.value = '';
    };
    reader.readAsDataURL(file);
  };

  const sendPreviewMedia = async () => {
    if (!mediaPreview?.file || !activePartnerId || uploading) return;

    const file = mediaPreview.file;
    const caption = mediaPreview.caption || '';
    const objectUrl = mediaPreview.objectUrl;
    const previewUrl = mediaPreview.url;  // data URL for immediate display (objectUrl may be null on Android)
    const sendPartnerId = activePartnerId.toString();

    // 1. Show image bubble immediately — exactly like WhatsApp.
    const sendStamp = Date.now();
    const tempId = mediaPreview.retryId || `opt-${sendStamp}-${Math.random().toString(36).slice(2)}`;
    const clientId = mediaPreview.clientId || `client-${sendStamp}-${Math.random().toString(36).slice(2)}`;
    const optimisticImg = {
      _id: tempId,
      client_id: clientId,
      text: caption,
      image_url: previewUrl || objectUrl,  // data URL works on both web and Android
      _uploading: true,       // triggers spinner overlay
      sender_id: user?._id,
      receiver_id: sendPartnerId,
      createdAt: new Date().toISOString(),
      status: 'sending',
      delivered_status: onlineUsersMap[sendPartnerId] === true,
    };
    receiveMessage(optimisticImg, { partnerId: sendPartnerId, isActive: true });
    closeMediaPreview();
    if (caption) { inputValueRef.current = ''; setInput(''); }
    queuePinToLatest([0, 80, 180]);
    if (fileInputRef.current) fileInputRef.current.value = '';

    // 2. Upload + send in background — no UI blocking.
    setUploading(true);
    let uploadedImageUrl = null;
    try {
      const uploadRes = await uploadService.uploadSingle(file, 'chat');
      if (!uploadRes.success || !uploadRes.data?.url) throw new Error(uploadRes.message || 'Upload failed');
      uploadedImageUrl = uploadRes.data.url;

      const apiRes = await api.post('/chat', {
        receiver_id: sendPartnerId,
        text: caption,
        image_url: uploadedImageUrl,
        client_id: clientId,
      }, { timeout: 12_000, __skipRetry: true });
      if (apiRes.data.success) {
        const realMsg = apiRes.data.data?.message || apiRes.data.message;
        failedMediaRef.current.delete(tempId);
        reconcileOptimisticMessage(sendPartnerId, tempId, realMsg, clientId);
      }
    } catch (err) {
      if (isNetworkError(err) && uploadedImageUrl) {
        // If upload finished but the message POST timed out, retain the durable
        // image URL. Retrying without it used to silently turn an image into a
        // text-only message.
        enqueueMsg({ partnerId: sendPartnerId, text: caption, imageUrl: uploadedImageUrl, clientId, tempId, productRef: null });
        markMessageQueued(sendPartnerId, tempId);
      } else {
        failedMediaRef.current.set(tempId, { mode: 'compose', file, url: previewUrl || objectUrl, caption, retryId: tempId, clientId });
        markMessageFailed(sendPartnerId, tempId);
        toast.error('Failed to send image');
      }
    } finally {
      setUploading(false);
    }
  };

  const handleSend = async (customText = null, imageUrl = null, retryMessage = null) => {
    const fromComposer = customText === null;
    if (fromComposer && editing) { saveEdit(); return; }
    const imageUsesComposerText = Boolean(imageUrl && customText === '');
    const shouldClearComposer = fromComposer || imageUsesComposerText;
    const text = (shouldClearComposer ? inputValueRef.current : customText || '').trim();
    if ((!text && !imageUrl) || !activePartnerId || (uploading && !imageUrl)) return;
    const sendPartnerId = activePartnerId.toString();
    const sentDraftKey = draftKey;

    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    if (typingHeartbeatRef.current) clearInterval(typingHeartbeatRef.current);
    typingHeartbeatRef.current = null;
    const typingPartnerId = typingPartnerIdRef.current || activePartnerId?.toString?.();
    setIsTyping(false);
    typingPartnerIdRef.current = null;
    if (typingPartnerId) socketService.emit('typing_stop', { receiver_id: typingPartnerId });

    // Fire-and-forget: pull any pending messages before our optimistic bubble lands.
    // Non-blocking — the optimistic message still appears instantly.
    syncActivePid(sendPartnerId);

    haptic();
    setUnreadMarker(null);
    setPendingSendCount(count => count + 1);
    const sendStamp = Date.now();
    const quoting = retryMessage ? retryMessage.reply_to || null : (fromComposer && replyTo ? replyQuote(replyTo) : null);
    if (fromComposer) setReplyTo(null);
    const optimisticMsg = {
      _id: retryMessage?._id || `opt-${sendStamp}-${Math.random().toString(36).slice(2)}`,
      client_id: retryMessage?.client_id || `client-${sendStamp}-${Math.random().toString(36).slice(2)}`,
      text,
      image_url: imageUrl,
      product_reference: product ? {
        _id: product._id,
        name: product.name,
        price: product.price,
        images: product.images,
      } : null,
      sender_id: user?._id,
      receiver_id: sendPartnerId,
      createdAt: new Date().toISOString(),
      status: 'sending',
      delivered_status: onlineUsersMap[sendPartnerId] === true,
      reply_to: quoting,
    };

    receiveMessage(optimisticMsg, {
      partnerId: sendPartnerId,
      isActive: true,
    });
    if (shouldClearComposer) inputValueRef.current = '';
    setInput('');
    resetComposerHeight();
    if (shouldClearComposer) keepComposerFocusedAfterSend();
    if (sentDraftKey && typeof window !== 'undefined') localStorage.removeItem(sentDraftKey);
    queuePinToLatest([0, 80, 180]);

    try {
      const res = await api.post('/chat', {
        receiver_id: activePartnerId,
        text,
        image_url: imageUrl,
        client_id: optimisticMsg.client_id,
        ...(product && { product_reference: product._id }),
        ...(quoting?.message_id && { reply_to: quoting.message_id }),
      }, { timeout: 12_000, __skipRetry: true });
      if (res.data.success) {
        const realMsg = res.data.data?.message || res.data.message;
        reconcileOptimisticMessage(sendPartnerId, optimisticMsg._id, realMsg, optimisticMsg.client_id);
      }
    } catch (err) {
      if (isNetworkError(err)) {
        // Network is down — queue for automatic retry and show wifi-off icon so the
        // user knows the message is queued (not lost) and will send when back online.
        enqueueMsg({
          partnerId: sendPartnerId,
          text,
          imageUrl: imageUrl || null,
          clientId: optimisticMsg.client_id,
          tempId: optimisticMsg._id,
          productRef: product?._id || null,
          replyTo: quoting?.message_id || null,
        });
        markMessageQueued(sendPartnerId, optimisticMsg._id);
      } else {
        markMessageFailed(sendPartnerId, optimisticMsg._id);
        if (sentDraftKey && text && typeof window !== 'undefined') localStorage.setItem(sentDraftKey, text);
      }
    } finally {
      setPendingSendCount(count => Math.max(0, count - 1));
    }
  };

  // -- Computed --
  const [inboxFilter, setInboxFilter] = useState('All');
  const query = searchQuery.trim().toLowerCase();
  const filteredDeliveries = deliveryThreads.filter(thread =>
    thread.isActive && (inboxFilter !== 'Unread' || thread.unreadCount > 0) &&
    (thread.shipment?.tracking_code || '').toLowerCase().includes(query)
  );
  const filteredInbox = useMemo(() => {
    return inbox
      .filter(c => {
        const partnerId = (c.partner?._id || '').toString();
        const hiddenAt = deletedConvos[partnerId];
        if (hiddenAt === undefined) return true;
        return new Date(c.date || 0).getTime() > Number(hiddenAt || 0);
      })
      .filter(c => {
        const name = (c.partner?.store_name || c.partner?.name || '').toLowerCase();
        return inboxFilter !== 'Deliveries' && (inboxFilter !== 'Unread' || c.unread_count > 0) && name.includes(query);
      });
  }, [inbox, deletedConvos, inboxFilter, query]);

  const partnerName = (
    partnerInfo?.store_name       ||
    partnerInfo?.branding?.store_name ||
    partnerInfo?.name             ||
    initialData?.name             ||   // from senderData passed by SocketProvider
    initialData?.store_name       ||
    // Last resort: use the notification title that was already shown to the user.
    // This avoids the jarring "User" flash. Replace with your own prop name if different.
    notificationTitle             ||
    ''
  ).toString();
  const partnerAvatar = partnerInfo?.store?.logo || partnerInfo?.branding?.logo || partnerInfo?._id?.branding?.logo || partnerInfo?.avatar || partnerInfo?.profile_picture;
  const lastPartnerMessageAt = useMemo(() => {
    if (!activePartnerId) return null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      const senderId = toId(msg.sender_id);
      if (senderId && senderId === activePartnerId.toString()) {
        return msg.createdAt || msg.updatedAt || null;
      }
    }
    return null;
  }, [activePartnerId, messages]);
  const socketConnected = socketService.isConnected();
  const formatLastSeen = (value) => {
    if (!value) return 'offline';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return 'offline';
    return `last seen ${date.toLocaleString([], {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })}`;
  };
  const partnerIdStr = activePartnerId?.toString();
  const liveOnline = partnerIdStr ? onlineUsersMap[partnerIdStr] : undefined;
  const isOnline = isOnlineNow(partnerInfo, liveOnline);

  const partnerStatus = (() => {
    if (partnerTyping) {
      return { label: 'typing...', className: 'text-emerald-400' };
    }
    if (isOnline) {
      return { label: 'online', className: 'text-[var(--accent)]' };
    }
    return {
      label: formatLastSeen(partnerInfo?.last_seen || partnerInfo?.lastSeen || lastPartnerMessageAt),
      className: 'text-[var(--text-secondary)]',
    };
  })();
  const composerBusy = uploading;
  // Empty box: the send button records a voice message instead.
  const showMic = voiceSupported && !trimmedInput && !editing;

  const storyReplyMeta = (msg) => {
    const meta = msg?.metadata;
    return meta?.type === 'story_reply' ? meta : null;
  };

  const storyThumbnailSource = (meta) => {
    if (!meta) return null;
    return meta.storyThumbnail || meta.thumbnail_url || meta.storyPreviewUrl || null;
  };

  const storyPreviewSource = (meta) => {
    if (!meta) return null;
    if (meta.storyType === 'video') {
      return storyThumbnailSource(meta);
    }
    return meta.storyThumbnail || meta.storyPreviewUrl || meta.storyPreview || meta.content_url || null;
  };

  const renderFloatingMenu = () => {
    if (!floatingMenu) return null;

    const menuStyle = {
      top: floatingMenu.top,
      left: floatingMenu.left,
      zIndex: 90,
    };

    const menu = floatingMenu.type === 'chat' ? (
      <div
        className="absolute min-w-[206px] rounded-xl border border-[var(--glass-border)] bg-[var(--bg-primary)] p-1.5 text-[var(--text-primary)] shadow-2xl ring-1 ring-black/10"
        style={menuStyle}
        data-chat-action-menu="header"
        onClick={(event) => event.stopPropagation()}
      >
        {!isSystemWide && [['search', Search, 'Search'], ['starred', Star, 'Starred messages']].map(([panel, Icon, label]) => (
          <button
            key={panel}
            type="button"
            onClick={() => { closeFloatingMenu(); setSearchPanel(panel); }}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-fs-13 font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-secondary)]"
          >
            <Icon className="size-4 text-[var(--text-secondary)]" /> {label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => {
            closeFloatingMenu();
            if (confirm('Delete this conversation from your inbox?')) hideConversation(activePartnerId.toString());
          }}
          className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-fs-13 font-semibold text-red-600 transition hover:bg-red-50 dark:hover:bg-red-950/20"
        >
          <Trash2 className="size-4" />
          Delete conversation
        </button>
      </div>
    ) : (
      <div
        className="absolute w-[248px] overflow-y-auto rounded-xl border border-[var(--glass-border)] bg-[var(--bg-primary)] p-1.5 text-[var(--text-primary)] shadow-2xl ring-1 ring-black/10"
        style={{ ...menuStyle, maxHeight: `calc(100% - ${floatingMenu.top + 8}px)` }}
        data-chat-action-menu="message"
        onClick={(event) => event.stopPropagation()}
      >
        {isSavedMessage(floatingMenu.msg) && !isSystemWide && (
          <div className="mb-1 flex justify-between border-b border-[var(--glass-border)] pb-1" role="group" aria-label="React">
            {REACTIONS.map((emoji) => {
              const mine = (floatingMenu.msg.reactions || []).some((r) => r.emoji === emoji && toId(r.user_id) === user?._id?.toString?.());
              return (
                <button key={emoji} type="button" onClick={() => reactTo(floatingMenu.msg, emoji)} aria-label={`React ${emoji}`} aria-pressed={mine} className={`flex size-[38px] items-center justify-center rounded-full text-xl transition-transform active:scale-125 ${mine ? 'bg-[var(--accent)]/20' : 'hover:bg-[var(--bg-secondary)]'}`}>{emoji}</button>
              );
            })}
          </div>
        )}
        {/^[a-f0-9]{24}$/i.test(String(floatingMenu.msg?._id || '')) && (
          <button
            type="button"
            onClick={() => { stopEditing(); setReplyTo(floatingMenu.msg); closeFloatingMenu(); setTimeout(() => inputRef.current?.focus(), 0); }}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-fs-13 font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-secondary)]"
          >
            <Reply className="size-4 text-[var(--text-secondary)]" /> Reply
          </button>
        )}
        {floatingMenu.msg?.text && (
          <button
            type="button"
            onClick={() => { navigator.clipboard?.writeText(floatingMenu.msg.text).then(() => toast.success('Copied')).catch(() => {}); haptic(); closeFloatingMenu(); }}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-fs-13 font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-secondary)]"
          >
            <Copy className="size-4 text-[var(--text-secondary)]" /> Copy
          </button>
        )}
        {!isSystemWide && isSavedMessage(floatingMenu.msg) && [
          canEditMessage(floatingMenu.msg, user?._id) && [Pencil, 'Edit', () => startEditing(floatingMenu.msg)],
          [Forward, 'Forward', () => { setForwardMsg(floatingMenu.msg); closeFloatingMenu(); }],
          [Star, floatingMenu.msg.starred ? 'Remove star' : 'Star', () => toggleStarred(floatingMenu.msg)],
        ].filter(Boolean).map(([Icon, label, action]) => (
          <button
            key={label}
            type="button"
            onClick={action}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-fs-13 font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-secondary)]"
          >
            <Icon className="size-4 text-[var(--text-secondary)]" /> {label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => handleDeleteMessage(floatingMenu.msg._id, 'me')}
          className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-fs-13 font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-secondary)]"
        >
          <Trash2 className="size-4 text-[var(--text-secondary)]" /> Delete for me
        </button>
        {floatingMenu.isOwn && (
          <button
            type="button"
            onClick={() => handleDeleteMessage(floatingMenu.msg._id, 'everyone')}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-fs-13 font-medium text-red-600 transition hover:bg-red-50 dark:hover:bg-red-950/20"
          >
            <Trash2 className="size-4 text-red-500" /> Delete for everyone
          </button>
        )}
      </div>
    );

    return (
      <>
        <div className="absolute inset-0 cursor-default bg-transparent" style={{ zIndex: 89 }} onClick={closeFloatingMenu} />
        {menu}
      </>
    );
  };

  const openStoryReply = async (msg) => {
    const meta = storyReplyMeta(msg);
    const storyId = meta?.storyId || meta?.statusId;
    if (!storyId) return;
    try {
      const res = await api.get(`/statuses/story/${storyId}`);
      if (res.data.success && res.data.data) {
        setStoryViewer({ statuses: [res.data.data], storyId });
        return;
      }
      toast.error('That story is no longer active.');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'That story is no longer active.');
    }
  };

  const dismissOverlay = () => {
    setChatMenuOpen(false);
    setFloatingMenu(null);
    backViaButtonRef.current = true;
    if (typeof window !== 'undefined' && hasPushedHistoryRef.current) {
      hasPushedHistoryRef.current = false;
      // Use replaceState (not history.back()) to clear the chatInterceptor flag.
      // history.back() fires an async popstate that Next.js's own router intercepts,
      // causing a spurious re-render / navigation of the page behind the chat.
      // replaceState silently replaces the current history entry with no event fired.
      if (window.history.state?.chatInterceptor) {
        window.history.replaceState({ ...window.history.state, chatInterceptor: false }, '', window.location.href);
      }
    }
    onClose?.();
  };

  /** Back closes whatever is open on top of the chat first. True when something was. */
  closePanelsRef.current = () => {
    // Android can report one back press twice; the second must not close the chat.
    if (Date.now() - panelClosedAtRef.current < 400) return true;
    if (!floatingMenu && !searchPanel && !forwardMsg && !attachOpen && !recording && !mediaPreview) return false;
    panelClosedAtRef.current = Date.now();
    closeFloatingMenu();
    setSearchPanel(null);
    setForwardMsg(null);
    setAttachOpen(false);
    setRecording(false);
    closeMediaPreview();
    return true;
  };

  const goBackOrClose = () => {
    if (closePanelsRef.current()) return;
    dismissOverlay();
  };

  // A product shared in a message opens its page: close the chat first, then go.
  const openSharedProduct = (ref) => {
    const id = (ref && typeof ref === 'object' ? ref._id || ref.id : ref)?.toString();
    if (!id || id.startsWith('opt-')) return;
    dismissOverlay();
    router.push(`/products/${encodeURIComponent(id)}`);
  };

  // Keep goBackOrClose fresh every render so back-button effects never hold stale closures.
  goBackOrCloseRef.current = goBackOrClose;

  // ── Browser back button (popstate) ────────────────────────────────────────
  // Pushes a single dummy history entry when the overlay opens so pressing browser/hardware-back
  // calls goBackOrClose() instead of navigating away — mirrors WhatsApp: thread → inbox → close.
  // Crucial: depends ONLY on [isOpen, fullPage], NOT activePartnerId, so navigating between
  // conversations does NOT stack 3–5 dummy history entries that force repeated closing.
  useEffect(() => {
    if (typeof window === 'undefined' || fullPage) return;

    if (isOpen) {
      if (!hasPushedHistoryRef.current) {
        backViaButtonRef.current = false;
        window.history.pushState({ ...window.history.state, chatInterceptor: true }, '');
        hasPushedHistoryRef.current = true;
      }
    } else {
      if (hasPushedHistoryRef.current) {
        hasPushedHistoryRef.current = false;
        // replaceState instead of history.back() — see dismissOverlay() comment.
        if (window.history.state?.chatInterceptor) {
          window.history.replaceState({ ...window.history.state, chatInterceptor: false }, '', window.location.href);
        }
      }
    }

    const onPopState = () => {
      if (suppressPopStateRef.current) {
        suppressPopStateRef.current = false;
        return;
      }
      // Guard: if no history entry is live the overlay is already closing/closed.
      // This prevents the Android edge-swipe double-fire (Capacitor backButton +
      // popstate both arriving) from triggering dismissOverlay() a second time.
      if (!hasPushedHistoryRef.current) return;
      if (closePanelsRef.current?.()) {
        // Stay in the chat: put back the history entry this press used up.
        window.history.pushState({ ...window.history.state, chatInterceptor: true }, '');
        return;
      }
      backViaButtonRef.current = true;

      hasPushedHistoryRef.current = false;
      dismissOverlay();
    };

    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, fullPage, setActiveConversation]);

  // ── Capacitor Android hardware back button ─────────────────────────────────
  // The OS fires the hardware back button event before popstate on Android WebView.
  // Intercept it and mirror browser-back behaviour: thread → inbox → close.
  useEffect(() => {
    let listener = null;
    let cancelled = false;

    (async () => {
      try {
        const { Capacitor } = await import('@capacitor/core');
        if (!Capacitor.isNativePlatform() || cancelled) return;
        const { App } = await import('@capacitor/app');
        listener = await App.addListener('backButton', () => {
          goBackOrCloseRef.current?.();
        });
        if (cancelled) listener?.remove?.();
      } catch (_) {}
    })();

    return () => {
      cancelled = true;
      listener?.remove?.();
    };
  }, []); // Once only — goBackOrCloseRef is always current

  /** Reliable swipe-down dismiss only. Horizontal swipes are ignored to avoid browser-history navigation. */
  const handlePanelTouchStart = (e) => {
    if (!mobileLayout) return;
    const t = e.touches?.[0];
    // Scrolling a search or forward list must not close the chat.
    if (!t || e.target.closest('[role="dialog"]')) { panelTouchRef.current = null; return; }
    panelTouchRef.current = {
      y: t.clientY,
      t: Date.now(),
      fromMessages: !!e.target.closest('[data-chat-messages]'),
      fromComposer: !!e.target.closest('[data-chat-composer]'),
    };
  };

  const handlePanelTouchEnd = (e) => {
    if (!mobileLayout || !panelTouchRef.current) return;
    const t = e.changedTouches?.[0];
    if (!t) return;
    const start = panelTouchRef.current;
    panelTouchRef.current = null;

    const dy = t.clientY - start.y;
    const dt = Date.now() - start.t;
    if (dt > 650) return;

    if (dy > 64 && start.y < 120 && !start.fromComposer) {
      goBackOrClose();
    }
  };

  const pullToClose = (info) => {
    if (info.offset.y > 48 || info.velocity.y > 420) {
      dismissOverlay();
    }
  };

  const closeFloatingMenu = () => {
    setChatMenuOpen(false);
    setActiveMenuMsgId(null);
    setFloatingMenu(null);
  };

  const clampMenuPosition = (rect, width, height = 96, align = 'right') => {
    const root = chatRootRef.current;
    if (!root) return { top: 0, left: 0 };

    const rootRect = root.getBoundingClientRect();
    const scaleX = root.clientWidth ? rootRect.width / root.clientWidth : 1;
    const scaleY = root.clientHeight ? rootRect.height / root.clientHeight : 1;
    const toLocalX = (value) => (value - rootRect.left) / Math.max(scaleX, 0.01);
    const toLocalY = (value) => (value - rootRect.top) / Math.max(scaleY, 0.01);
    const gutter = 8;
    const localTop = toLocalY(rect.bottom) + 8;
    const localAboveTop = toLocalY(rect.top) - height - 8;
    const availableHeight = root.clientHeight || rootRect.height;
    const availableWidth = root.clientWidth || rootRect.width;
    const top = localTop + height <= availableHeight - gutter
      ? localTop
      : Math.max(gutter, localAboveTop);
    const localLeft = align === 'left'
      ? toLocalX(rect.left)
      : toLocalX(rect.right) - width;

    return {
      top: Math.round(Math.max(gutter, Math.min(top, availableHeight - height - gutter))),
      left: Math.round(Math.max(gutter, Math.min(localLeft, availableWidth - width - gutter))),
    };
  };

  const openChatMenu = (event) => {
    event.stopPropagation();
    if (chatMenuOpen) {
      closeFloatingMenu();
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    setActiveMenuMsgId(null);
    setChatMenuOpen(true);
    setFloatingMenu({ type: 'chat', ...clampMenuPosition(rect, 206, isSystemWide ? 52 : 130, 'right') });
  };

  const openMessageMenu = (event, msg, isOwn) => {
    event.stopPropagation();
    if (activeMenuMsgId === msg._id) {
      closeFloatingMenu();
      return;
    }
    showMessageMenu(event.currentTarget.getBoundingClientRect(), msg, isOwn);
  };

  const showMessageMenu = (rect, msg, isOwn) => {
    if (!rect) return;
    const items = 1 + (msg.text ? 1 : 0) + (isOwn ? 1 : 0) + (isSystemWide ? 1 : 3) + (!isSystemWide && canEditMessage(msg, user?._id) ? 1 : 0);
    setAttachOpen(false);
    setChatMenuOpen(false);
    setActiveMenuMsgId(msg._id);
    setFloatingMenu({
      type: 'message',
      msg,
      isOwn,
      ...clampMenuPosition(rect, 248, items * 39 + (isSystemWide ? 16 : 62), isOwn ? 'right' : 'left'),
    });
  };

  useEffect(() => {
    closeFloatingMenu();
  }, [activePartnerId]);

  const headerSwipeProps =
    mobileLayout
      ? {
          drag: 'y',
          dragConstraints: { top: 0, bottom: 0 },
          dragElastic: { top: 0, bottom: 0.28 },
          dragMomentum: false,
          onDragEnd: (_e, info) => {
            if (info.offset.y > 44 || info.velocity.y > 420) {
              goBackOrClose();
            }
          },
        }
      : {};
  const mobileShellStyle = mobileLayout
    ? {
        paddingTop: 'env(safe-area-inset-top, 0px)',
        position: 'fixed',
        top: 0,
        left: 0,
        bottom: 'auto',
        width: '100%',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--bg-secondary)',
      }
    : undefined;

  const outerClass = fullPage
    ? [
        'relative flex min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-secondary)] touch-manipulation',
        'max-md:w-full',
        'md:h-full md:flex-1',
      ].join(' ')
    : [
        'fixed z-[600] flex min-h-0 flex-col overflow-hidden bg-[var(--bg-secondary)] touch-manipulation overscroll-contain',
        'max-md:w-full',
        'max-md:rounded-none max-md:border-0 max-md:shadow-none',
        'md:left-auto md:right-5 md:top-[max(1rem,env(safe-area-inset-top))] md:bottom-5',
        'md:h-[min(86dvh,760px)] md:max-h-[86dvh] md:w-[min(440px,calc(100vw-2.5rem))]',
        'md:rounded-2xl md:border md:border-[var(--glass-border)] md:shadow-[0_24px_72px_rgba(0,0,0,0.28)]',
      ].join(' ');
  const mobileMotionProps = mobileLayout
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
      }
    : {
        initial: { opacity: 0, y: 18 },
        animate: { opacity: 1, y: 0 },
        exit: { opacity: 0, y: 16 },
      };

  return (
    <motion.div
      id="chat-root"
      ref={chatRootRef}
      style={{...mobileShellStyle, contain: 'layout style paint' }}
      onTouchStart={handlePanelTouchStart}
      onTouchEnd={handlePanelTouchEnd}
      {...(!fullPage
        ? mobileMotionProps
        : {})}
      transition={mobileLayout ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 34 }}
      className={activePartnerId ? outerClass + ' dark market-thread' : outerClass}
    >

      {/* -- HEADER ------------------------------------------------- */}
      {renderFloatingMenu()}

      <AnimatePresence mode="wait">
        {activePartnerId ? (
          /* Chat Header */
          <motion.div
            key="chat-header"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.1 }}
            className={product ? 'thread-header shrink-0' : 'thread-header thread-floating shrink-0'}
            data-chat-header
          >
            <motion.div {...headerSwipeProps} className="touch-pan-y">
              <div className="flex min-h-[54px] items-center gap-1.5 px-2 py-1.5 sm:min-h-[60px] sm:gap-2 sm:px-3 sm:py-2">
                <button
                  type="button"
                  onClick={() => { if (fullPage) dismissOverlay(); else setActiveConversation(null); }}
                  className="flex size-10 shrink-0 items-center justify-center rounded-full text-[var(--text-primary)]/95 transition-colors hover:bg-[var(--text-primary)]/10 active:bg-[var(--text-primary)]/15"
                  aria-label="Back to chats"
                >
                  <ChevronLeft className="size-6" />
                </button>

                <div className="thread-contact">
                <div className="relative shrink-0">
                  <div className="size-9 overflow-hidden rounded-full bg-[var(--text-primary)]/15 ring-2 ring-white/20 sm:size-10">
                    {partnerAvatar && typeof partnerAvatar === 'string'
                      ? <img src={partnerAvatar} className="size-full object-cover" alt="" />
                      : <div className="flex size-full items-center justify-center text-sm font-semibold text-[var(--text-primary)]">{(partnerName || notificationTitle || '?')[0]}</div>}
                  </div>
                </div>

                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-fs-14 font-semibold leading-tight text-[var(--text-primary)] capitalize sm:text-fs-15">
                    {isSystemWide && partnerBInfo
                      ? <span>{partnerName || notificationTitle} <span className="text-[var(--text-primary)]/40">&</span> {partnerBInfo?.name}</span>
                      : (partnerName || notificationTitle || 'Chat')}
                  </h3>
                  <div className={partnerTyping ? "flex items-center gap-1" : "sr-only"}>
                    {partnerTyping ? (
                      <span className="flex items-center gap-1 text-fs-11 text-[var(--text-primary)]/70">
                        <span className="flex gap-0.5">
                          {[0, 1, 2].map(d => (
                            <motion.span
                              key={d}
                              className="inline-block size-[3px] rounded-full bg-[var(--text-primary)]/45"
                              animate={{ y: [0, -3, 0] }}
                              transition={{ repeat: Infinity, duration: 0.8, delay: d * 0.15 }}
                            />
                          ))}
                        </span>
                        typing...
                      </span>
                    ) : (
                      <p className={`truncate text-fs-11 sm:text-fs-12 ${partnerStatus.className}`}>
                        {partnerStatus.label}
                      </p>
                    )}
                  </div>
                </div>

                </div>
                <div className="thread-tools relative ml-auto flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={openChatMenu}
                    className="flex size-9 items-center justify-center rounded-full text-[var(--text-primary)]/80 transition-colors hover:bg-[var(--text-primary)]/10 active:bg-[var(--text-primary)]/15"
                    aria-label="Chat options"
                    aria-expanded={chatMenuOpen}
                  >
                    <MoreVertical className="size-[18px]" />
                  </button>
                  <button
                    type="button"
                    onTouchEnd={(e) => {
                      e.preventDefault();
                      dismissOverlay();
                    }}
                    onClick={dismissOverlay}
                    className="flex size-9 items-center justify-center rounded-full text-[var(--text-primary)]/85 transition-colors hover:bg-[var(--text-primary)]/10 active:bg-[var(--text-primary)]/15"
                    aria-label="Close chat"
                  >
                    <X className="size-[20px]" />
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        ) : (
          /* Inbox Header */
          <motion.div
            key="inbox-header"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.1 }}
            className="shrink-0"
            data-chat-header
          >
            {/* Mobile drag pill */}
            {mobileLayout && (
              <motion.div
                role="presentation"
                aria-hidden
                drag="y"
                dragConstraints={{ top: 0, bottom: 0 }}
                dragElastic={{ top: 0, bottom: 0.35 }}
                onDragEnd={(_e, info) => pullToClose(info)}
                className="flex w-full cursor-grab touch-none justify-center bg-[var(--bg-primary)] pb-1 pt-2 active:cursor-grabbing"
              >
                <span className="h-1 w-10 rounded-full bg-[var(--text-primary)]/20" />
              </motion.div>
            )}
            <motion.div {...headerSwipeProps} className="bg-[var(--bg-primary)] px-3 pb-2.5 pt-2 sm:px-4 sm:pb-3 sm:pt-3 touch-pan-y">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-fs-18">Chats</h2>
                  {inbox.length > 0 && (
                    <p className="mt-0.5 text-fs-11 text-[var(--text-primary)]/70 sm:text-fs-12">
                      {inbox.filter(c => c.unread_count > 0).length > 0
                        ? `${inbox.filter(c => c.unread_count > 0).length} unread`
                        : `${inbox.length} chat${inbox.length > 1 ? 's' : ''}`}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {isSystemWide && (
                    <button
                      type="button"
                      onClick={() => { setComposeOpen(true); setComposeQuery(''); setComposeResults([]); }}
                      className="flex size-9 shrink-0 items-center justify-center rounded-full text-[var(--text-primary)]/90 transition-colors hover:bg-[var(--text-primary)]/10 active:bg-[var(--text-primary)]/15"
                      aria-label="New chat"
                    >
                      <UserPlus className="size-[18px]" />
                    </button>
                  )}
                  <button
                    type="button"
                    onTouchEnd={(e) => {
                      e.preventDefault();
                      dismissOverlay();
                    }}
                    onClick={dismissOverlay}
                    className="flex size-9 shrink-0 items-center justify-center rounded-full text-[var(--text-primary)]/90 transition-colors hover:bg-[var(--text-primary)]/10 active:bg-[var(--text-primary)]/15"
                    aria-label="Close"
                  >
                    <X className="size-[20px]" />
                  </button>
                </div>
              </div>
              {isSystemWide && (
                <p className="mt-1 text-fs-10 font-medium uppercase tracking-wider text-[var(--text-primary)]/50">System Comms — All Platform Chats</p>
              )}
            </motion.div>
            <div className="bg-[var(--bg-primary)] px-3 py-1.5 sm:px-3 sm:py-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-[15px] -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  type="search"
                  enterKeyHint="search"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Search"
                  className="w-full rounded-full border-0 bg-[var(--bg-secondary)] py-2 pl-8 pr-2.5 text-fs-13 placeholder:text-fs-11 placeholder:font-normal text-[var(--text-primary)] shadow-sm outline-none ring-1 ring-[var(--glass-border)] placeholder:text-[var(--text-secondary)] focus:ring-2 focus:ring-[var(--accent)]/40 sm:py-2.5"
                />
              </div>
              <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Filter chats">
                {['All', 'Unread', 'Deliveries'].map(filter => (
                  <button key={filter} type="button" aria-pressed={inboxFilter === filter}
                    onClick={() => setInboxFilter(filter)}
                    className="rounded-full bg-[var(--bg-secondary)] px-3 py-1.5 text-fs-12 font-medium text-[var(--text-secondary)] aria-pressed:bg-[var(--accent)] aria-pressed:text-white">
                    {filter}
                  </button>
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* -- PRODUCT CONTEXT ---------------------------------------- */}
      {activePartnerId && product && (
        <div className="shrink-0 border-b border-[var(--glass-border)] bg-[var(--bg-secondary)] px-3 py-2 sm:px-4">
          <div className="flex items-center gap-3">
            <div className="size-10 shrink-0 overflow-hidden rounded-lg bg-[var(--bg-primary)] ring-1 ring-[var(--glass-border)] sm:size-11">
              <img src={product.images?.[0]?.url || product.images?.[0]} className="size-full object-cover" alt="" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-fs-10 font-medium uppercase tracking-wide text-[var(--text-secondary)]">Product</p>
              <h4 className="truncate text-fs-13 font-semibold text-[var(--text-primary)]">{product.name}</h4>
              <p className="text-fs-11 text-[var(--text-secondary)]">{(product.price || 0).toLocaleString()} XAF</p>
            </div>
            <button type="button" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--bg-primary)] text-[var(--text-secondary)] shadow-sm ring-1 ring-[var(--glass-border)] transition active:bg-[var(--bg-secondary)]">
              <Package className="size-[17px]" />
            </button>
          </div>
        </div>
      )}

      {/* -- ADMIN COMPOSE PANEL ----------------------------------- */}
      {composeOpen && isSystemWide && (
        <div className="absolute inset-0 z-50 flex flex-col bg-[var(--bg-primary)]">
          <div className="flex items-center gap-3 border-b border-[var(--glass-border)] bg-[var(--nav-bg)] px-3 py-3 sm:px-4">
            <button type="button" onClick={() => setComposeOpen(false)} className="flex size-9 shrink-0 items-center justify-center rounded-full text-[var(--nav-text)]/90 hover:bg-white/10">
              <ArrowLeft className="size-5" />
            </button>
            <div className="min-w-0 flex-1">
              <h3 className="text-fs-15 font-semibold text-[var(--nav-text)]">New Chat</h3>
              <p className="text-fs-11 text-[var(--nav-text)]/60">Search for any user to message</p>
            </div>
          </div>
          <div className="border-b border-[var(--glass-border)] bg-[var(--bg-secondary)] px-3 py-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-[15px] -translate-y-1/2 text-[var(--text-secondary)]" />
              <input
                autoFocus
                type="search"
                value={composeQuery}
                onChange={(e) => setComposeQuery(e.target.value)}
                placeholder="Search by name or email..."
                className="w-full rounded-lg border-0 bg-[var(--bg-primary)] py-2.5 pl-8 pr-3 text-fs-13 text-[var(--text-primary)] shadow-sm outline-none ring-1 ring-[var(--glass-border)] placeholder:text-[var(--text-secondary)] focus:ring-2 focus:ring-[var(--accent)]/40"
              />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto">
            {composeLoading && (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="size-5 animate-spin text-[var(--accent)]" />
              </div>
            )}
            {!composeLoading && composeQuery.trim().length >= 2 && composeResults.length === 0 && (
              <div className="px-4 py-10 text-center text-fs-13 text-[var(--text-secondary)]">No users found</div>
            )}
            {composeResults.map((u) => (
              <button
                key={u._id}
                type="button"
                onClick={() => {
                  setComposeOpen(false);
                  setPartnerBInfo(null);
                  setActiveConversation(u._id, u);
                }}
                className="flex w-full items-center gap-3 border-b border-[var(--glass-border)] px-4 py-3 text-left hover:bg-[var(--bg-secondary)] active:bg-[var(--bg-secondary)]"
              >
                <div className="size-10 shrink-0 overflow-hidden rounded-full bg-[var(--bg-secondary)]">
                  {u.avatar || u.branding?.logo
                    ? <img src={u.avatar || u.branding?.logo} className="size-full object-cover" alt="" />
                    : <div className="flex size-full items-center justify-center text-sm font-semibold text-[var(--text-secondary)]">{(u.name || 'U')[0]}</div>}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-fs-14 font-medium text-[var(--text-primary)]">{u.branding?.store_name || u.name}</p>
                  <p className="truncate text-fs-12 text-[var(--text-secondary)]">{u.email} · <span className="capitalize">{u.role}</span></p>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* -- SCROLLABLE BODY (inbox list OR chat messages) ---------- */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        {...(activePartnerId ? { 'data-chat-messages': true } : {})}
        style={{ flex: 1, minHeight: 0, contain: 'layout style paint', scrollbarGutter: 'stable', willChange: 'transform' }}
        className={[
          'min-h-0 flex-1 touch-pan-y overflow-y-auto overflow-x-hidden overscroll-contain',
          activePartnerId ? 'chat-bg-pattern chat-scrollbar' : 'bg-[var(--bg-primary)]',
        ].join(' ')}
      >
        {!activePartnerId ? (
          /* - Inbox list - */
          <div className="p-1.5 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:p-3">

            {/* ── Active P2P Delivery Threads ──────────────────── */}
            {filteredDeliveries.length > 0 && (
              <div className="mb-2">
                <div className="flex items-center gap-2 px-2 py-1.5">
                  <Truck className="size-3.5 text-[var(--accent)]" />
                  <span className="text-fs-10 font-bold uppercase tracking-wider text-[var(--text-secondary)] opacity-70">Active Deliveries</span>
                </div>
                <div className="space-y-px overflow-hidden rounded-xl bg-[var(--bg-primary)] shadow-sm ring-1 ring-[var(--accent)]/20">
                  {filteredDeliveries.map((thread) => {
                    const s = thread.shipment;
                    const statusColors = {
                      assigned: 'bg-blue-500', picked_up: 'bg-indigo-500', in_transit: 'bg-blue-500',
                      out_for_delivery: 'bg-violet-500', pending: 'bg-amber-500',
                    };
                    const dot = statusColors[s.status] || 'bg-blue-500';
                    const label = (s.status || '').replace(/_/g, ' ');
                    const snippet = thread.lastMessage?.text || '';
                    const hasUnread = (thread.unreadCount || 0) > 0;
                    return (
                      <a
                        key={s._id}
                        href={`/delivery/track?code=${s.tracking_code}`}
                        className="flex w-full items-center gap-3 border-b border-[var(--glass-border)] px-3 py-2.5 text-left transition-colors active:bg-[var(--bg-secondary)] sm:gap-4 sm:px-4 sm:py-3 bg-[var(--bg-primary)] hover:bg-[var(--bg-secondary)]"
                      >
                        <div className="relative flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/10 sm:size-12">
                          <Navigation className="size-5 text-[var(--accent)]" />
                          <span className={`absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-[var(--bg-primary)] ${dot}`} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="mb-0.5 flex items-start justify-between gap-2">
                            <h4 className={`truncate text-fs-14 sm:text-fs-15 ${hasUnread ? 'font-bold text-[var(--text-primary)]' : 'font-medium text-[var(--text-primary)]'}`}>
                              {s.tracking_code}
                            </h4>
                            <span className="shrink-0 pt-0.5 text-fs-10 text-[var(--text-secondary)] sm:text-fs-11">
                              {new Date(s.updatedAt || s.createdAt).toLocaleDateString([], { day: 'numeric', month: 'short' })}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0 flex-1">
                              <span className={`size-1.5 rounded-full ${dot} shrink-0 animate-pulse`} />
                              <span className="text-fs-12 capitalize text-[var(--text-secondary)] truncate sm:text-fs-13">{label}</span>
                              {snippet && <span className={`text-fs-11 truncate ${hasUnread ? 'text-[var(--text-primary)] font-semibold' : 'text-[var(--text-secondary)] opacity-40'}`}>· {snippet}</span>}
                            </div>
                            {hasUnread && (
                              <span className="flex size-[20px] shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-fs-10 font-bold text-white">
                                {thread.unreadCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </a>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="overflow-hidden bg-[var(--bg-primary)]">
              {filteredInbox.length === 0 && filteredDeliveries.length === 0 ? (
                <div className="bg-[var(--bg-primary)] px-6 py-16 text-center">
                  <MessageCircle className="mx-auto mb-4 size-14 text-[var(--text-secondary)]" />
                  <p className="text-fs-15 font-medium text-[var(--text-primary)]">
                    {inboxLoading ? 'Chats will appear here' : query ? 'No matches' : inboxFilter === 'Unread' ? 'No unread chats' : inboxFilter === 'Deliveries' ? 'No active deliveries' : 'No chats yet'}
                  </p>
                  <p className="mt-2 text-fs-13 leading-snug text-[var(--text-secondary)]">
                    {inboxLoading ? 'Your saved chats stay visible as they sync.' : query ? 'Try another name or tracking code.' : inboxFilter !== 'All' ? 'Select All to see your chats.' : 'Start a conversation from a product or store.'}
                  </p>
                </div>
              ) : (
                filteredInbox.map((chat, i) => (
                  <button
                    key={chat._id || i}
                    type="button"
                    onClick={() => {
                      setActiveConversation(chat.partner?._id, chat.partner);
                      if (chat.isSystemWide) setPartnerBInfo(chat.partnerB);
                    }}
                    className={`flex w-full items-center gap-3 border-b border-[var(--glass-border)] px-3 py-2.5 text-left transition-colors active:bg-[var(--bg-secondary)] sm:gap-4 sm:px-4 sm:py-3 ${
                      chat.unread_count > 0 ? 'bg-[var(--accent)]/[0.08]' : 'bg-[var(--bg-primary)] hover:bg-[var(--bg-secondary)]'
                    }`}
                  >
                    <div className="relative size-11 shrink-0 overflow-hidden rounded-full bg-[var(--component-bg)] sm:size-12">
                      {chat.partner?.avatar || chat.partner?.branding?.logo || chat.partner?.store?.logo
                        ? <img src={chat.partner?.avatar || chat.partner?.branding?.logo || chat.partner?.store?.logo} className="size-full object-cover" alt="" />
                        : <div className="flex size-full items-center justify-center text-lg font-semibold text-[var(--text-secondary)]">{(chat.partner?.store_name || chat.partner?.name || 'U')[0]}</div>}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="mb-0.5 flex items-start justify-between gap-2">
                        <h4 className={`truncate text-fs-14 capitalize sm:text-fs-15 ${chat.unread_count > 0 ? 'font-semibold text-[var(--text-primary)]' : 'font-medium text-[var(--text-primary)]'}`}>
                          {chat.isSystemWide
                            ? `${chat.partner?.name} & ${chat.partnerB?.name}`
                            : (chat.partner?.store_name || chat.partner?.name)}
                        </h4>
                        <span className="shrink-0 pt-0.5 text-fs-10 text-[var(--text-secondary)] sm:text-fs-11">
                          {new Date(chat.date).toLocaleDateString([], { day: 'numeric', month: 'short' })}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <p className={`min-w-0 flex-1 truncate text-fs-12 leading-snug sm:text-fs-13 ${chat.unread_count > 0 ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}>
                          {chat.snippet
                            ? ((chat.last_message?.sender_id?._id || chat.last_message?.sender_id)?.toString() === user?._id?.toString()
                                ? `You: ${chat.snippet}`
                                : chat.snippet)
                            : 'Tap to open'}
                        </p>
                        {chat.unread_count > 0 && (
                          <span className="flex size-[20px] shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-fs-11 font-semibold text-white">
                            {chat.unread_count > 99 ? '99+' : chat.unread_count}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        ) : (
          /* - Messages - */
          <div className="mx-auto w-full max-w-4xl space-y-0.5 px-3 pb-4 pt-2 sm:space-y-1 sm:px-4 sm:pb-6">
            {messages.length === 0 && loading && hasSeedPartnerData ? null : messages.length === 0 ? (
              <div className="flex min-h-[42dvh] flex-col items-center justify-center px-8 py-16 text-center">
                <MessageCircle className="mb-4 size-12 text-[var(--text-secondary)]/70" />
                <p className="text-fs-15 font-semibold text-[var(--text-primary)]">
                  Start the conversation
                </p>
                <p className="mt-1 max-w-[280px] text-fs-13 leading-snug text-[var(--text-secondary)]">
                  Send a message or pick a quick reply below.
                </p>
              </div>
            ) : (
              <>
              {messages.map((msg, i) => {
                const prevMsg = messages[i - 1];
                const nextMsg = messages[i + 1];
                const isOwn = (msg.sender_id?._id || msg.sender_id)?.toString() === user?._id?.toString();
                const showDate = !prevMsg || !sameDay(prevMsg.createdAt, msg.createdAt);
                const withPrev = sameGroup(prevMsg, msg);
                const withNext = sameGroup(msg, nextMsg);
                const rounding = bubbleRounding(isOwn, withPrev, withNext);
                const canDeleteMessage = Boolean(
                  msg._id &&
                  !msg._id.toString().startsWith('opt-') &&
                  msg.status !== 'sending'
                );

                return (
                  <div key={msg.client_id || msg.clientId || msg._id || i} data-message-id={msg._id} className="rounded-lg">
                    {showDate && (
                      <div className="my-3 flex justify-center sm:my-5">
                        <span className="rounded-lg bg-[var(--bg-primary)]/95 px-2.5 py-1 text-fs-10 font-medium uppercase tracking-wide text-[var(--text-secondary)] shadow-sm ring-1 ring-[var(--glass-border)] sm:text-fs-11">
                          {fmtDate(msg.createdAt)}
                        </span>
                      </div>
                    )}

                    {unreadMarker?.partnerId === activePartnerId?.toString() && unreadMarker.messageId === String(msg._id) && (
                      <div data-unread-marker className="-mx-2 my-3 flex justify-center bg-[var(--bg-primary)]/60 py-1.5 sm:-mx-4">
                        <span className="rounded-full bg-[var(--bg-primary)] px-3 py-1 text-fs-12 font-semibold text-[var(--text-primary)] shadow-sm">
                          {unreadMarker.count}{unreadMarker.more ? '+' : ''} unread {unreadMarker.count === 1 ? 'message' : 'messages'}
                        </span>
                      </div>
                    )}

                    <div className={`flex w-full min-w-0 ${isOwn ? 'justify-end' : 'justify-start'} ${withNext ? 'mb-0.5' : 'mb-1.5 sm:mb-2.5'}`}>
                      <div className={`flex min-w-0 max-w-[88%] flex-col gap-0.5 sm:max-w-[72%] lg:max-w-[68%] ${isOwn ? 'items-end' : 'items-start'}`}>

                        <MessageGestures
                          className={withNext ? 'max-w-full' : isOwn ? 'max-w-full tail-right' : 'max-w-full tail-left'}
                          enabled={canDeleteMessage && !msg.deleted_everyone}
                          canReply={!isSystemWide && isSavedMessage(msg)}
                          onHold={(rect) => showMessageMenu(rect, msg, isOwn)}
                          onReply={() => { stopEditing(); setReplyTo(msg); setTimeout(() => inputRef.current?.focus(), 0); }}
                        >
                        <motion.div
                          initial={mobileLayout ? false : { opacity: 0, scale: 0.96, y: 8 }}
                          animate={mobileLayout ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
                          transition={mobileLayout ? { duration: 0.08, ease: 'easeOut' } : { type: 'spring', stiffness: 350, damping: 28 }}
                          className={`
                            thread-bubble group relative min-w-[76px] max-w-full overflow-hidden px-2 py-1.5 text-fs-13 leading-snug break-words [overflow-wrap:anywhere]
                            text-[var(--wa-text)] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]
                            sm:px-2.5 sm:text-fs-14 md:pr-8
                            ${isOwn ? 'wa-own bg-[var(--wa-out)]' : 'bg-[var(--wa-in)]'}
                            ${rounding}
                          `}
                        >
                          {!msg.deleted_everyone && canDeleteMessage && (
                            <button
                              type="button"
                              onClick={(e) => openMessageMenu(e, msg, isOwn)}
                              className={`absolute right-1 top-1 hidden size-5 items-center justify-center rounded bg-black/[0.03] text-[var(--text-secondary)] transition-opacity hover:bg-black/[0.08] focus-visible:opacity-100 group-hover:opacity-60 md:flex ${activeMenuMsgId === msg._id ? 'opacity-100' : 'opacity-0'}`}
                              aria-label="Message options"
                            >
                              <MoreVertical className="size-3" />
                            </button>
                          )}

                          {msg.forwarded && !msg.deleted_everyone && (
                            <p className="mb-0.5 flex items-center gap-1 text-fs-11 italic text-[var(--wa-meta)]"><Forward className="size-3" /> Forwarded</p>
                          )}

                          {storyReplyMeta(msg) && (
                            <button
                              type="button"
                              onClick={() => openStoryReply(msg)}
                              className="mb-2 w-full overflow-hidden rounded-xl border border-[var(--wa-accent)]/25 bg-[var(--wa-accent)]/10 p-2.5 text-left transition-colors active:bg-[var(--wa-accent)]/15"
                            >
                              <div className="flex items-center gap-2">
                                {storyReplyMeta(msg).storyType === 'image' && storyPreviewSource(storyReplyMeta(msg)) ? (
                                  <img src={storyPreviewSource(storyReplyMeta(msg))} className="size-10 rounded-lg object-cover" alt="" />
                                ) : storyReplyMeta(msg).storyType === 'video' && storyThumbnailSource(storyReplyMeta(msg)) ? (
                                  <div className="relative size-10 overflow-hidden rounded-lg">
                                    <img src={storyThumbnailSource(storyReplyMeta(msg))} className="size-full object-cover" alt="" />
                                    <span className="absolute inset-0 flex items-center justify-center bg-black/25 text-fs-9 font-bold uppercase tracking-wide text-white">Video</span>
                                  </div>
                                ) : (
                                  <div className="flex size-10 items-center justify-center rounded-lg bg-[var(--wa-accent)]/15">
                                    <MessageCircle className="size-4 text-[var(--wa-accent)]" />
                                  </div>
                                )}
                                <div className="min-w-0 flex-1">
                                  <p className="text-fs-10 font-bold uppercase tracking-[0.14em] text-[var(--wa-accent)]">Story reply</p>
                                  <p className="line-clamp-2 text-fs-12 font-semibold leading-snug text-[var(--text-primary)]">
                                    {storyReplyMeta(msg).storyType === 'text'
                                      ? storyReplyMeta(msg).storyPreview
                                      : storyReplyMeta(msg).storyCaption || storyReplyMeta(msg).storyCategory || 'Replied to a story'}
                                  </p>
                                </div>
                              </div>
                            </button>
                          )}

                          {msg.reply_to && (
                            <button type="button" onClick={() => jumpToMessage(msg.reply_to.message_id)} aria-label="Go to the quoted message" className="mb-1 block w-full rounded-lg border-l-[3px] border-[var(--wa-accent)] bg-[var(--wa-preview)] px-2.5 py-1.5 text-left">
                              <p className="text-fs-11 font-semibold text-[var(--wa-accent)]">{toId(msg.reply_to.sender_id) === user?._id?.toString?.() ? 'You' : (partnerName || 'Them')}</p>
                              <p className="line-clamp-2 text-fs-12 leading-snug opacity-80">{quoteText(msg.reply_to)}</p>
                            </button>
                          )}

                          {msg.attachment?.kind && !msg.deleted_everyone && (
                            <AttachmentBubble own={isOwn} avatar={isOwn ? user?.avatar : partnerAvatar} attachment={msg.attachment} uploading={Boolean(msg._uploading && msg.status === 'sending')} />
                          )}

                          {msg.image_url && (
                            <button
                              type="button"
                              onClick={() => !msg._uploading && setMediaPreview({ mode: 'view', url: msg.image_url, caption: msg.text || '' })}
                              className="-mx-0.5 mb-2 block overflow-hidden rounded-md border border-black/10 text-left relative"
                              aria-label="Preview shared image"
                            >
                              <img src={msg.image_url} className={`max-h-60 w-full object-cover ${msg._uploading ? 'opacity-60' : ''}`} alt="Shared" />
                              {msg._uploading && (
                                <span className="absolute inset-0 flex items-center justify-center bg-black/20">
                                  <Loader2 className="size-7 animate-spin text-white drop-shadow" />
                                </span>
                              )}
                            </button>
                          )}

                          {msg.product_reference && !withPrev && (
                            <button
                              type="button"
                              onClick={() => openSharedProduct(msg.product_reference)}
                              aria-label={`Open product ${msg.product_reference.name || ''}`.trim()}
                              className="-mx-1 -mt-0.5 mb-1.5 block w-[calc(100%+0.5rem)] min-w-[200px] overflow-hidden rounded-md bg-[var(--wa-preview)] text-left active:opacity-80"
                            >
                              {(msg.product_reference.images?.[0]?.url || msg.product_reference.images?.[0]) && (
                                <img
                                  src={msg.product_reference.images?.[0]?.url || msg.product_reference.images?.[0]}
                                  className="aspect-[16/10] w-full object-cover"
                                  alt=""
                                />
                              )}
                              <span className="block border-l-[3px] border-[var(--wa-accent)] px-2.5 py-2">
                                <span className="block truncate text-fs-13 font-semibold">{msg.product_reference.name || 'Product'}</span>
                                {msg.product_reference.price != null && <span className="block text-fs-12 tabular-nums text-[var(--wa-meta)]">{Number(msg.product_reference.price || 0).toLocaleString()} XAF</span>}
                                <span className="mt-1 block text-fs-12 font-semibold text-[var(--wa-accent)]">View product ›</span>
                              </span>
                            </button>
                          )}

                          <div className="thread-caption flex flex-wrap items-end justify-end gap-x-2">
                          {msg.deleted_everyone ? (
                            <p className="whitespace-pre-wrap break-words text-fs-13 italic text-[var(--wa-meta)] [overflow-wrap:anywhere] sm:text-fs-14">
                              This message was deleted
                            </p>
                          ) : msg.text ? (
                            <p className="mr-auto min-w-0 whitespace-pre-wrap break-words text-fs-14 [overflow-wrap:anywhere] sm:text-fs-15">{msg.text}</p>
                          ) : null}

                          <div className="-mb-0.5 mt-0.5 flex items-center justify-end gap-1 text-fs-10 tabular-nums text-[var(--wa-meta)] sm:text-fs-11">
                            {msg.starred && <Star className="size-3 fill-current" aria-label="Starred" />}
                            {msg.edited_at && !msg.deleted_everyone && <span>Edited</span>}
                            <span>{new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                            {isOwn && (
                              msg.status === 'failed'
                                ? <AlertCircle className="size-3.5 text-[var(--wa-error)]" />
                                : msg.status === 'queued'
                                  ? <WifiOff className="size-3 text-amber-400 transition-colors duration-300" />
                                  : msg.status === 'sending'
                                  ? <Clock className="size-3 text-[var(--wa-meta)] transition-colors duration-300" />
                                  : msg.read_status
                                    ? <CheckCheck className="size-3.5 text-[var(--wa-read)] transition-colors duration-300" aria-label="Read" />
                                    : msg.delivered_status
                                      ? <CheckCheck className="size-3.5 text-[var(--wa-meta)] transition-colors duration-300" />
                                      : <Check className="size-3.5 text-[var(--wa-meta)] transition-colors duration-300" />
                            )}
                          </div>
                          </div>
                        </motion.div>
                        </MessageGestures>

                        {msg.reactions?.length > 0 && !msg.deleted_everyone && (
                          <div className="relative z-[1] -mt-1.5 flex gap-1 px-2">
                            {groupReactions(msg.reactions, user?._id).map((r) => (
                              <button
                                key={r.emoji}
                                type="button"
                                disabled={isSystemWide}
                                onClick={() => reactTo(msg, r.emoji)}
                                aria-label={`${r.emoji} ${r.count}${r.mine ? ', tap to remove yours' : ''}`}
                                className={`flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-fs-12 shadow-sm ring-1 ${r.mine ? 'bg-[var(--bg-primary)] ring-[var(--accent)]' : 'bg-[var(--bg-primary)] ring-[var(--glass-border)]'}`}
                              >
                                {r.emoji}{r.count > 1 && <span className="text-fs-11 tabular-nums">{r.count}</span>}
                              </button>
                            ))}
                          </div>
                        )}

                        {msg.status === 'failed' && (
                          <button
                            type="button"
                            onClick={() => retrySend(msg)}
                            className="flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-1 text-fs-11 font-semibold text-red-600 ring-1 ring-red-200 transition-colors active:bg-red-100"
                          >
                            <AlertCircle className="size-3.5 shrink-0" /> Retry send
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              {partnerTyping && (
                <div className="mt-1 flex w-full justify-start">
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 8, scale: 0.96 }}
                    className="flex items-center gap-1.5 rounded-2xl rounded-bl-md border border-[var(--glass-border)] bg-[var(--bg-primary)] px-3 py-2 text-fs-12 text-[var(--text-secondary)] shadow-sm"
                    aria-live="polite"
                  >
                    <span className="flex gap-1">
                      {[0, 1, 2].map((dot) => (
                        <motion.span
                          key={dot}
                          className="size-1.5 rounded-full bg-white/45"
                          animate={{ y: [0, -4, 0], opacity: [0.55, 1, 0.55] }}
                          transition={{ repeat: Infinity, duration: 0.9, delay: dot * 0.14 }}
                        />
                      ))}
                    </span>
                    <span className="sr-only">{partnerName} is typing</span>
                  </motion.div>
                </div>
              )}
              </>
            )}
            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {/* Sits just above the composer: ↓ button and the attach menu */}
      {activePartnerId && attachOpen && (
        <div className="absolute inset-0" style={{ zIndex: 88 }} onClick={() => setAttachOpen(false)} />
      )}
      {activePartnerId && (
        <div className="relative h-0 shrink-0" style={{ zIndex: attachOpen ? 89 : 2 }}>
          {scrolledUp && !attachOpen && (
            <button
              type="button"
              onClick={() => { setNewWhileUp(0); pinToLatestMessage(); }}
              aria-label={newWhileUp ? `${newWhileUp} new, go to the latest message` : 'Go to the latest message'}
              className="absolute bottom-3 right-3 flex size-10 items-center justify-center rounded-full bg-[var(--bg-primary)] text-[var(--text-secondary)] shadow-lg ring-1 ring-[var(--glass-border)]"
            >
              <ChevronDown className="size-5" />
              {newWhileUp > 0 && <span className="absolute -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-fs-11 font-semibold text-white">{newWhileUp > 99 ? '99+' : newWhileUp}</span>}
            </button>
          )}
          {attachOpen && (
            <div className="absolute bottom-2 left-2 w-[190px] rounded-xl border border-[var(--glass-border)] bg-[var(--bg-primary)] p-1.5 shadow-2xl" role="menu" aria-label="Attach">
              {[
                [ImageIcon, 'Photo', () => { setAttachOpen(false); fileInputRef.current?.click(); }],
                [FileText, 'Document', () => { setAttachOpen(false); documentInputRef.current?.click(); }],
                [MapPin, 'Location', shareLocation],
              ].map(([Icon, label, action]) => (
                <button key={label} type="button" role="menuitem" onClick={action} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-fs-14 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]">
                  <Icon className="size-5 text-[var(--accent)]" /> {label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* -- COMPOSER (only in an active chat) --------------------- */}
      {activePartnerId && (
        <div
          data-chat-composer
          className="shrink-0 thread-composer"
          style={{
            paddingBottom: viewportHeight?.mode === 'keyboard'
              ? '0px'
              : 'env(safe-area-inset-bottom, 0px)',
            flexShrink: 0,
            contain: 'layout style paint',
          }}
        >
          {/* Quick replies */}
          {messages.length === 0 && !replyTo && !editing && !input && (
            <div className="no-scrollbar flex gap-1.5 overflow-x-auto border-b border-[var(--glass-border)] px-2 py-2 sm:px-3" style={{ contain: 'layout style paint' }}>
              {QUICK_REPLIES.map(q => (
                <motion.button
                  key={q}
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleSend(q); }}
                  className="shrink-0 whitespace-nowrap rounded-full bg-[var(--bg-primary)] px-2.5 py-1.5 text-fs-11 font-medium text-[var(--accent)] shadow-sm ring-1 ring-[var(--glass-border)] transition-colors active:bg-[var(--bg-secondary)] sm:px-3 sm:py-1.5 sm:text-fs-12"
                >
                  {q}
                </motion.button>
              ))}
            </div>
          )}

          {replyTo && (
            <div className="thread-reply mx-auto flex w-full max-w-4xl min-w-0 items-center gap-2 px-3 pt-2">
              <div className="min-w-0 flex-1 rounded-lg border-l-[3px] border-[var(--accent)] bg-[var(--bg-primary)] px-2.5 py-1.5">
                <p className="text-fs-11 font-semibold text-[var(--accent)]"><span className="sr-only">Replying to </span>{toId(replyTo.sender_id) === user?._id?.toString?.() ? 'You' : (partnerName || 'them')}</p>
                <p className="truncate text-fs-12 text-[var(--text-secondary)]">{quoteText(replyQuote(replyTo))}</p>
              </div>
              <button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply" className="flex size-9 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-primary)]"><CloseIcon className="size-4" /></button>
            </div>
          )}

          {editing && (
            <div className="mx-auto flex w-full max-w-4xl min-w-0 items-center gap-2 px-3 pt-2">
              <div className="min-w-0 flex-1 rounded-lg border-l-[3px] border-[var(--accent)] bg-[var(--bg-primary)] px-2.5 py-1.5">
                <p className="text-fs-11 font-semibold text-[var(--accent)]">Editing message</p>
                <p className="truncate text-fs-12 text-[var(--text-secondary)]">{editing.msg.text}</p>
              </div>
              <button type="button" onClick={stopEditing} aria-label="Cancel editing" className="flex size-9 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-primary)]"><CloseIcon className="size-4" /></button>
            </div>
          )}

          {/* Input row */}
          <div className="mx-auto flex w-full max-w-4xl min-w-0 items-end gap-1.5 px-2 pb-1 pt-1.5 sm:gap-2 sm:px-3 sm:pb-1.5 sm:pt-2" style={{ contain: 'layout style paint' }}>
            <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={handleFileUpload} />
            <input type="file" ref={documentInputRef} className="hidden" accept={DOCUMENT_ACCEPT} multiple onChange={handleDocuments} />

            {recording ? (
              <VoiceRecorder
                onCancel={() => setRecording(false)}
                onDone={(file, duration) => { setRecording(false); sendFile(file, { kind: 'audio', duration }); }}
              />
            ) : (<>
            <motion.button
              type="button"
              onPointerDown={(e) => e.preventDefault()}
              whileTap={composerBusy ? {} : { scale: 0.92 }}
              onClick={() => setAttachOpen((open) => !open)}
              disabled={composerBusy || Boolean(editing)}
              aria-expanded={attachOpen}
              className="mb-0 flex size-10 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-all hover:bg-[var(--bg-primary)] hover:text-[var(--accent)] active:bg-[var(--bg-primary)] disabled:opacity-50"
              aria-label="Attach"
            >
              {uploading ? <Loader2 className="size-5 animate-spin" /> : <Plus className={`size-6 transition-transform ${attachOpen ? 'rotate-45' : ''}`} />}
            </motion.button>

            <div className="relative flex min-h-[42px] min-w-0 flex-1 items-end overflow-hidden rounded-[22px] bg-[var(--wa-in)] shadow-sm ring-1 ring-[var(--glass-border)] transition-all duration-200 focus-within:ring-2 focus-within:ring-[var(--accent)]/35">
              <textarea
                ref={inputRef}
                value={input}
                onChange={e => handleTyping(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder="Message"
                rows={1}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="sentences"
                spellCheck={false}
                className="max-h-[88px] min-h-[42px] w-full min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-3 py-2.5 text-fs-14 leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)]"
                style={{ height: 'auto', contain: 'layout style paint', willChange: 'height' }}
                onFocus={() => {
                  // Immediate — before keyboard starts rising
                  viewportSyncRef.current?.();
                  keepChatInView('auto');
                  // Mid-animation — catches most Android keyboards
                  setTimeout(() => { viewportSyncRef.current?.(); keepChatInView('auto'); }, 250);
                  // Fully open — catches iOS spring animation finish
                  setTimeout(() => { viewportSyncRef.current?.(); keepChatInView('auto'); }, 520);
                  // Pull any pending messages the moment the user taps to type — zero send-latency impact
                  syncActivePid(activePartnerIdRef.current);
                }}
                onBlur={() => {
                  setTimeout(() => viewportSyncRef.current?.(), 100);
                }}
                onInput={(e) => {
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 88)}px`;
                  keepChatInView('auto');
                }}
              />
            </div>
              {!editing && !trimmedInput && (
                <button type="button" aria-label="Choose photo" disabled={composerBusy}
                  onPointerDown={e => e.preventDefault()}
                  onClick={() => { setAttachOpen(false); fileInputRef.current?.click(); }}
                  className="flex size-11 shrink-0 items-center justify-center text-[var(--text-secondary)] hover:text-[var(--accent)]">
                  <Camera className="size-5" />
                </button>
              )}

            <motion.button
              type="button"
              onPointerDown={(e) => e.preventDefault()}
              whileTap={composerBusy || (!trimmedInput && !showMic) ? {} : { scale: 0.92 }}
              onClick={() => (showMic ? setRecording(true) : handleSend())}
              disabled={composerBusy || (!trimmedInput && !showMic)}
              aria-busy={pendingSendCount > 0 || uploading}
              className="mb-0 flex size-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-lg shadow-[var(--accent)]/25 transition-all hover:shadow-[var(--accent)]/40 disabled:bg-[var(--text-secondary)] disabled:opacity-80 disabled:shadow-none"
              aria-label={showMic ? 'Record a voice message' : editing ? 'Save changes' : 'Send'}
            >
              {uploading ? <Loader2 className="size-5 animate-spin" /> : showMic ? <Mic className="size-5" /> : editing ? <Check className="size-5" /> : <Send className="size-[18px]" />}
            </motion.button>
            </>)}
          </div>
        </div>
      )}

      {searchPanel && activePartnerId && (
        <ChatSearchPanel
          partnerId={activePartnerId.toString()}
          partnerName={partnerName}
          userId={user?._id}
          starredOnly={searchPanel === 'starred'}
          onPick={jumpToMessage}
          onClose={() => setSearchPanel(null)}
        />
      )}
      {forwardMsg && (
        <ForwardSheet
          conversations={conversations}
          preview={quoteText(replyQuote(forwardMsg))}
          onSend={forwardTo}
          onClose={() => setForwardMsg(null)}
        />
      )}

      <AnimatePresence>
        {mediaPreview && (
          <motion.div
            className="fixed inset-0 z-[900] flex flex-col bg-black/95 text-white"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div className="flex shrink-0 items-center justify-between px-3 py-3 sm:px-5">
              <button
                type="button"
                onClick={closeMediaPreview}
                className="flex size-10 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/15"
                aria-label="Close media preview"
              >
                <X className="size-5" />
              </button>
              <span className="text-fs-13 font-semibold uppercase tracking-[0.18em] text-white/60">
                {mediaPreview.mode === 'compose' ? 'Preview' : 'Media'}
              </span>
              <div className="size-10" />
            </div>

            <div className="flex min-h-0 flex-1 items-center justify-center p-2 sm:p-6">
              <img
                src={mediaPreview.url}
                className="max-h-full max-w-full rounded-2xl object-contain shadow-2xl"
                alt="Chat media preview"
              />
            </div>

            {mediaPreview.mode === 'compose' ? (
              <div className="shrink-0 border-t border-white/10 bg-black/90 px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-3 sm:px-5">
                <div className="mx-auto flex max-w-3xl items-end gap-2">
                  <textarea
                    value={mediaPreview.caption || ''}
                    onChange={(event) => setMediaPreview((current) => current ? { ...current, caption: event.target.value } : current)}
                    placeholder="Add a caption"
                    rows={1}
                    className="min-h-[44px] flex-1 resize-none rounded-2xl border border-white/10 bg-white/10 px-4 py-3 text-fs-16 leading-snug text-white outline-none placeholder:text-white/45 focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    onClick={sendPreviewMedia}
                    disabled={uploading}
                    className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-lg shadow-[var(--accent)]/25 disabled:opacity-60"
                    aria-label="Send image"
                  >
                    {uploading ? <Loader2 className="size-5 animate-spin" /> : <Send className="size-5" />}
                  </button>
                </div>
              </div>
            ) : mediaPreview.caption ? (
              <div className="shrink-0 px-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] text-center text-fs-14 text-white/80">
                {mediaPreview.caption}
              </div>
            ) : null}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {storyViewer.statuses && (
          <StatusViewer
            initialStatuses={storyViewer.statuses}
            initialStoryId={storyViewer.storyId}
            onClose={() => setStoryViewer({ statuses: null, storyId: null })}
          />
        )}
      </AnimatePresence>

    </motion.div>
  );
}
