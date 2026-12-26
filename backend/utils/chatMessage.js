/**
 * Shared rules for chat messages (used by the chat controllers).
 */
const ATTACHMENT_KINDS = new Set(['document', 'audio', 'location']);

/** Stars are private: the viewer gets "starred", never the list of who starred. */
const forViewer = (message, viewerId) => {
  if (!message) return message;
  const { starred_by: starredBy, ...rest } = message;
  return { ...rest, starred: (starredBy || []).some((id) => String(id) === String(viewerId)) };
};

/** Where chat files may live: our own storage only, never a link to another site. */
const isOwnFileUrl = (value) => {
  const url = String(value || '');
  if (/^\/uploads\/chat-files\//.test(url)) return true;
  try {
    const u = new URL(url);
    if (!/(^|\/)chat-files\//.test(u.pathname)) return false;
    const bucket = process.env.AWS_S3_BUCKET;
    const cdn = [process.env.AWS_CLOUDFRONT_URL, process.env.CLOUDFRONT_URL, process.env.S3_PUBLIC_URL]
      .filter(Boolean).map((v) => { try { return new URL(v).hostname; } catch { return null; } });
    const ownHosts = ['api.auradime.com', ...cdn];
    if (ownHosts.includes(u.hostname)) return u.protocol === 'https:';
    if (bucket && u.protocol === 'https:' && u.hostname.endsWith('.amazonaws.com')) {
      return u.hostname.startsWith(`${bucket}.`) || u.pathname.startsWith(`/${bucket}/`);
    }
    return process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(u.hostname);
  } catch {
    return false;
  }
};

/** A document, voice note or location, checked before it is stored. null when invalid. */
const cleanAttachment = (raw) => {
  if (!raw || typeof raw !== 'object' || !ATTACHMENT_KINDS.has(raw.kind)) return null;
  if (raw.kind === 'location') {
    if (raw.lat === null || raw.lat === '' || raw.lng === null || raw.lng === '') return null;
    const lat = Number(raw.lat);
    const lng = Number(raw.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    const label = String(raw.label || '').slice(0, 120);
    return { kind: 'location', lat, lng, ...(label ? { label } : {}) };
  }
  if (!isOwnFileUrl(raw.url)) return null;
  const size = Math.max(0, Number(raw.size) || 0);
  const mime = String(raw.mime || '').slice(0, 120);
  return {
    kind: raw.kind,
    url: String(raw.url),
    name: String(raw.name || (raw.kind === 'audio' ? 'Voice message' : 'Document')).slice(0, 140),
    ...(size ? { size } : {}),
    ...(mime ? { mime } : {}),
    ...(raw.kind === 'audio' ? { duration: Math.min(3600, Math.max(0, Math.round(Number(raw.duration) || 0))) } : {}),
  };
};

/** One line for a notification or an inbox preview. */
const attachmentPreview = (attachment) => {
  if (attachment?.kind === 'audio') return '🎤 Voice message';
  if (attachment?.kind === 'document') return `📄 ${attachment.name || 'Document'}`;
  if (attachment?.kind === 'location') return '📍 Location';
  return null;
};

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = { forViewer, cleanAttachment, isOwnFileUrl, attachmentPreview, escapeRegex };
