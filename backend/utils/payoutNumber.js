/**
 * Guard rails against sending a withdrawal to the wrong number.
 * Money sent by Mobile Money cannot be pulled back, so we check before sending:
 *
 *  1. The number must look like a real Cameroon MTN/Orange number (9 digits, starts with 6).
 *  2. When the screen asked for it twice, the two must match.
 *  3. A number this account has never been paid to (and is not its own phone)
 *     is a "new number": it is never paid out automatically; an admin checks it first.
 */

/** Local 9-digit form: "+237 6 77 12 34 56" → "677123456". */
const localCmNumber = (value) => String(value || '').replace(/\D/g, '').replace(/^00237|^237/, '').replace(/^0+/, '');

const isValidCmMobileMoney = (value) => /^6\d{8}$/.test(localCmNumber(value));

const NETWORK = (value) => {
  const n = localCmNumber(value);
  if (!/^6\d{8}$/.test(n)) return null;
  const p3 = Number(n.slice(0, 3));
  return (p3 >= 655 && p3 <= 659) || ['69', '62'].includes(n.slice(0, 2)) ? 'Orange Money' : 'MTN Mobile Money';
};

/**
 * @returns {{ ok: true, number, confirmed } | { ok: false, message }}
 *  confirmed: false when no confirmation was sent (older app versions).
 */
const checkPayoutNumber = ({ phone, confirmPhone, country = 'CM' }) => {
  if (String(country || 'CM').toUpperCase() === 'CM' && !isValidCmMobileMoney(phone)) {
    return { ok: false, message: 'This is not a valid MTN or Orange Money number in Cameroon. Check it and try again.' };
  }
  const number = String(country || 'CM').toUpperCase() === 'CM' ? localCmNumber(phone) : String(phone || '').replace(/\D/g, '');
  if (confirmPhone !== undefined && confirmPhone !== null && confirmPhone !== '') {
    const again = String(country || 'CM').toUpperCase() === 'CM' ? localCmNumber(confirmPhone) : String(confirmPhone).replace(/\D/g, '');
    if (again !== number) return { ok: false, message: 'The two numbers do not match. Type the same number twice.' };
    return { ok: true, number, confirmed: true };
  }
  return { ok: true, number, confirmed: false };
};

/** Has this account been paid to this number before, or is it the account's own phone? */
const isKnownPayoutNumber = async ({ userId, userPhone, number, session = null }) => {
  if (userPhone && localCmNumber(userPhone) === number) return true;
  const WithdrawalRequest = require('../models/WithdrawalRequest.model');
  const previous = await WithdrawalRequest.find({ requested_by: userId, status: 'completed' })
    .select('recipient_details.phone_number').sort({ createdAt: -1 }).limit(50).session(session).lean();
  return previous.some((w) => localCmNumber(w.recipient_details?.phone_number) === number);
};

module.exports = { localCmNumber, isValidCmMobileMoney, networkName: NETWORK, checkPayoutNumber, isKnownPayoutNumber };
