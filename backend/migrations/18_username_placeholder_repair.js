/**
 * migrations/18_username_placeholder_repair.js
 * Accounts created before their name was entered got the placeholder username
 * "user" (or user1, user2…). This gives each one a username from its name (else the
 * email's local part). Usernames people chose themselves (username_changed_at set)
 * are left alone. Safe to re-run.
 *
 * Usage:
 *   node backend/migrations/18_username_placeholder_repair.js --dry-run   (shows what it would set)
 *   node backend/migrations/18_username_placeholder_repair.js
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { generateUsername, isPlaceholderUsername } = require('../utils/username');

const MONGO_URI = process.env.MONGODB_URI || process.env.MONGO_URI;
const DRY_RUN = process.argv.includes('--dry-run');

(async () => {
  await mongoose.connect(MONGO_URI);
  const users = mongoose.connection.collection('users');
  const placeholder = { is_guest: { $ne: true }, username: /^user\d*$/, $or: [{ username_changed_at: null }, { username_changed_at: { $exists: false } }] };
  const total = await users.countDocuments(placeholder);
  console.log(`${total} account(s) with a placeholder username${DRY_RUN ? ' (dry run: nothing is written)' : ''}.`);

  const taken = new Set();
  let done = 0;
  for await (const u of users.find(placeholder, { projection: { name: 1, email: 1, username: 1 } })) {
    const username = await generateUsername(
      u.name,
      async (c) => isPlaceholderUsername(c) || taken.has(c) || Boolean(await users.findOne({ username: c }, { projection: { _id: 1 } })),
      String(u.email || '').split('@')[0],
    );
    if (isPlaceholderUsername(username)) continue; // no name and no email: nothing better to give
    taken.add(username);
    if (DRY_RUN) console.log(`  ${u._id}  ${u.name || '(no name)'}  @${u.username}  →  @${username}`);
    else {
      const r = await users.updateOne({ _id: u._id, username: u.username, $or: placeholder.$or }, { $set: { username } });
      done += r.modifiedCount;
    }
  }
  if (!DRY_RUN) console.log(`Updated ${done} username(s).`);
  await mongoose.disconnect();
})().catch((err) => { console.error(err); process.exit(1); });
