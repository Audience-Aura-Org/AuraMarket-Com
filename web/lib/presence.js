/**
 * Is this person online? Live socket presence wins. Without it, the stored
 * is_online flag counts only while last_seen is recent: the server refreshes
 * last_seen every minute for connected users, and a flag left true by a server
 * restart (no clean disconnect) would otherwise say "online" forever.
 */
export const STORED_PRESENCE_WINDOW_MS = 150_000;

export const isOnlineNow = (user, live, now = Date.now()) => {
  if (typeof live === 'boolean') return live;
  if (user?.is_online !== true || !user?.last_seen) return false;
  const seen = new Date(user.last_seen).getTime();
  return Number.isFinite(seen) && now - seen < STORED_PRESENCE_WINDOW_MS;
};
