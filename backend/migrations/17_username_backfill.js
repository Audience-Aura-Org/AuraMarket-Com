/**
 * migrations/17_username_backfill.js
 * Gives every existing real (non-guest) account a username. New accounts get
 * one automatically (User model pre-save hook), so this is for older accounts.
 *
 * Generated from the name (else the email's local part), lowercase letters and
 * digits, made unique with a number. People can change it in Profile later.
 * Safe to re-run (only touches accounts that still have no username).
 *
 * Usage:
 *   node backend/migrations/17_username_backfill.js --dry-run   (shows what it would set)
 *   node backend/migrations/17_username_backfill.js
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { generateUsername } = require('../utils/username');

const MONGO_URI = process.env.MONGODB_URI || process.env.MONGO_URI;
const DRY_RUN = process.argv.includes('--dry-run');

(async () => {
  await mongoose.connect(MONGO_URI);
  const users = mongoose.connection.collection('users');
  const missing = { is_guest: { $ne: true }, $or: [{ username: { $exists: false } }, { username: null }, { username: '' }] };
  const total = await users.countDocuments(missing);
  console.log(`${total} account(s) without a username${DRY_RUN ? ' (dry run: nothing is written)' : ''}.`);

  const taken = new Set();
  let done = 0;
  for await (const u of users.find(missing, { projection: { name: 1, email: 1 } })) {
    const username = await generateUsername(
      u.name,
      async (c) => taken.has(c) || Boolean(await users.findOne({ username: c }, { projection: { _id: 1 } })),
      String(u.email || '').split('@')[0],
    );
    taken.add(username);
    if (DRY_RUN) console.log(`  ${u._id}  ${u.name || '(no name)'}  →  @${username}`);
    else {
      // Guarded: never overwrite a username set meanwhile.
      const r = await users.updateOne({ _id: u._id, $or: missing.$or }, { $set: { username } });
      done += r.modifiedCount;
    }
  }
  if (!DRY_RUN) console.log(`Set ${done} username(s).`);
  await mongoose.disconnect();
})().catch((err) => { console.error(err); process.exit(1); });
