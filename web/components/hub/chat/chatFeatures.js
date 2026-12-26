/** Rules shared by the WhatsApp-style chat features. Keep in step with backend/controllers/chatExtras.controller.js. */
export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
export const EDIT_WINDOW_MS = 15 * 60 * 1000;
export const CHAT_FILE_MAX_MB = 15;
export const VOICE_MAX_SECONDS = 10 * 60;

const DOCUMENT_TYPES = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  csv: 'text/csv',
  zip: 'application/zip',
};
export const DOCUMENT_ACCEPT = Object.keys(DOCUMENT_TYPES).map((ext) => `.${ext}`).join(',');

const idOf = (value) => (value?._id || value || '').toString();

/** A message the server has stored (so it can be reacted to, forwarded…). */
export const isSavedMessage = (msg) => /^[a-f0-9]{24}$/i.test(String(msg?._id || ''));

export const canEditMessage = (msg, userId, now = Date.now()) => Boolean(
  isSavedMessage(msg) && msg.text && !msg.deleted_everyone && !msg.forwarded &&
  idOf(msg.sender_id) === idOf(userId) &&
  now - new Date(msg.createdAt).getTime() < EDIT_WINDOW_MS
);

/** The file with the type its name says; phones often give no type or a generic one. null when not allowed. */
export const asChatDocument = (file) => {
  const ext = String(file?.name || '').split('.').pop().toLowerCase();
  const type = DOCUMENT_TYPES[ext];
  if (!type) return null;
  return file.type === type ? file : new File([file], file.name, { type });
};

export const attachmentText = (attachment) => {
  if (attachment?.kind === 'audio') return '🎤 Voice message';
  if (attachment?.kind === 'document') return `📄 ${attachment.name || 'Document'}`;
  if (attachment?.kind === 'location') return '📍 Location';
  return '';
};

export const formatSize = (bytes) => {
  const n = Number(bytes) || 0;
  if (!n) return '';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
};

export const formatDuration = (seconds) => {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** [{ emoji, count, mine }] in the order people first used them. */
export const groupReactions = (reactions, userId) => {
  const groups = new Map();
  for (const r of reactions || []) {
    const group = groups.get(r.emoji) || { emoji: r.emoji, count: 0, mine: false };
    group.count += 1;
    if (idOf(r.user_id) === idOf(userId)) group.mine = true;
    groups.set(r.emoji, group);
  }
  return [...groups.values()];
};

/** Reactions after this person picks an emoji; picking their current one removes it. */
export const toggleReaction = (reactions, userId, emoji) => {
  const mine = (reactions || []).find((r) => idOf(r.user_id) === idOf(userId));
  const others = (reactions || []).filter((r) => idOf(r.user_id) !== idOf(userId));
  return mine?.emoji === emoji ? others : [...others, { user_id: userId, emoji }];
};

/** What forwarding sends on: the content, never the reply quote or who wrote it. */
export const forwardPayload = (msg) => ({
  text: msg.text || '',
  imageUrl: msg.image_url || null,
  attachment: msg.attachment || null,
  product: msg.product_reference || null,
});

/** The oldest message from the other person that has not been read yet, and how many there are. */
export const findUnread = (messages, partnerId) => {
  const unread = (messages || []).filter((m) => idOf(m.sender_id) === idOf(partnerId) && !m.read_status && !m.deleted_everyone);
  return unread.length ? { messageId: String(unread[0]._id), count: unread.length } : null;
};
