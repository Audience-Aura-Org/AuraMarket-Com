/**
 * Usernames: every real (non-guest) account has one. Generated from the name,
 * lowercase letters and digits only, made unique with a number suffix.
 * Rules match the User model: 3–20 chars of a-z 0-9 . _
 */
const RESERVED_USERNAMES = new Set([
  'admin', 'support', 'aura', 'auradime', 'auradime_support', 'help', 'system',
  'moderator', 'mod', 'staff', 'root', 'superadmin', 'delivery', 'logistics',
  'vendor', 'customer', 'api', 'www', 'mail', 'info', 'contact', 'null', 'undefined',
]);

const baseFromName = (name, fallback = 'user') => {
  const base = String(name || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // é → e
    .toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 15);
  if (base.length >= 3) return base;
  const fb = String(fallback || 'user').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 15);
  return (base + fb).slice(0, 15).padEnd(3, '0');
};

/**
 * @param {string} name
 * @param {(candidate: string) => Promise<boolean>} isTaken
 * @param {string} [fallback] used when the name has too few letters (e.g. the email's local part)
 */
const generateUsername = async (name, isTaken, fallback) => {
  const base = baseFromName(name, fallback);
  let candidate = base;
  for (let suffix = 1; suffix <= 50; suffix += 1) {
    if (!RESERVED_USERNAMES.has(candidate) && !(await isTaken(candidate))) return candidate;
    candidate = `${base.slice(0, 17)}${suffix}`;
  }
  return `${base.slice(0, 15)}${Math.floor(1000 + Math.random() * 8999)}`;
};

/** "user", "user1"…: what an account got when it was created before a name was entered. */
const isPlaceholderUsername = (u) => /^user\d*$/.test(String(u || ''));

/**
 * The real username for an account still on a placeholder, from its name (else email),
 * or null when it should keep what it has (chosen by the person, or nothing better).
 */
const realUsernameFor = async (user, User, name = user?.name) => {
  if (!user || user.is_guest || user.username_changed_at || (user.username && !isPlaceholderUsername(user.username))) return null;
  const next = await generateUsername(name,
    (c) => isPlaceholderUsername(c) ? Promise.resolve(true) : User.exists({ username: c, _id: { $ne: user._id } }).then(Boolean),
    String(user.email || '').split('@')[0]);
  return isPlaceholderUsername(next) ? null : next;
};

module.exports = { RESERVED_USERNAMES, baseFromName, generateUsername, isPlaceholderUsername, realUsernameFor };
