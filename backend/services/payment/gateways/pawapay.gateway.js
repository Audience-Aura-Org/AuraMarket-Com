/**
 * services/payment/gateways/pawapay.gateway.js
 * Auradime — PawaPay Mobile Money Gateway
 *
 * Supports XAF deposits via MTN MoMo and Orange Money (Cameroon).
 * API docs: https://docs.pawapay.io/
 *
 * Env vars required:
 *   PAWAPAY_API_TOKEN    — Bearer token from PawaPay dashboard
 *   PAWAPAY_SANDBOX_MODE — 'true' for sandbox, anything else for production
 */

const axios = require('axios');
const crypto = require('crypto');
const Transaction = require('../../../models/Transaction.model');

// ---------------------------------------------------------------------------
// API Client Helpers
// ---------------------------------------------------------------------------

const getBaseUrl = () =>
  process.env.PAWAPAY_SANDBOX_MODE === 'true'
    ? 'https://api.sandbox.pawapay.io'
    : 'https://api.pawapay.io';

const getHeaders = () => ({
  Authorization: `Bearer ${process.env.PAWAPAY_API_TOKEN}`,
  'Content-Type': 'application/json',
});

/**
 * Strip non-digits and normalize to MSISDN without leading '+'.
 * PawaPay expects the raw MSISDN, e.g. "237678901234".
 */
const normalizePhone = (phone) => {
  let digits = phone.replace(/[^\d]/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (!digits.startsWith('237')) {
    if (digits.startsWith('0')) digits = digits.slice(1);
    digits = `237${digits}`;
  }
  return digits;
};

/**
 * Auto-detect Cameroon mobile operator from phone prefix.
 * MTN: 65x, 67x, 68x (650-689)
 * Orange: 69x, 62x (620-629, 690-699)
 */
const detectProvider = (phone) => {
  const digits = phone.replace(/\D/g, '');
  const local = digits.length >= 9 ? digits.slice(-9) : digits;
  const prefix = parseInt(local.substring(0, 2), 10);
  if (prefix === 65) return Number(local[2]) <= 4 ? 'MTN_MOMO_CMR' : 'ORANGE_MONEY_CMR';
  if ([67, 68].includes(prefix)) return 'MTN_MOMO_CMR';
  if ([69, 62].includes(prefix)) return 'ORANGE_MONEY_CMR';
  // Fallback: caller should surface this as a prompt to the user
  return 'MTN_MOMO_CMR';
};

// Keep this aligned with the PawaPay live active configuration. The current
// Auradime account has MTN Cameroon enabled; set PAWAPAY_ORANGE_ENABLED=true
// once PawaPay activates Orange Money for the account.
const isOrangeEnabled = () => process.env.PAWAPAY_ORANGE_ENABLED === 'true';
const isSupportedCameroonProvider = (provider) =>
  provider === 'MTN_MOMO_CMR' || (provider === 'ORANGE_MONEY_CMR' && isOrangeEnabled());
const UNSUPPORTED_PROVIDER_MESSAGE = 'PawaPay is currently available for MTN Mobile Money only. Please use PayUnit for Orange Money.';

/**
 * Map PawaPay status strings to our internal status tokens.
 */
const normalizeStatus = (status) => {
  switch ((status || '').toUpperCase()) {
    case 'COMPLETED':         return 'SUCCESSFUL';
    case 'FAILED':            return 'FAILED';
    case 'ACCEPTED':          return 'PENDING';
    case 'DUPLICATE_IGNORED': return 'DUPLICATE';
    default:                  return 'PENDING';
  }
};

// ---------------------------------------------------------------------------
// Amount Formatting
// ---------------------------------------------------------------------------

/**
 * XAF, XOF, and several other African currencies are "zero-decimal" in ISO 4217 —
 * they have no subunit. PawaPay rejects amounts that include a decimal point for
 * these currencies (e.g. "500.00" → HTTP 400). For all other currencies we keep
 * the standard two-decimal representation.
 */
const ZERO_DECIMAL_CURRENCIES = new Set([
  'XAF', 'XOF', // CFA franc (Central / West Africa)
  'GNF', 'RWF', 'BIF', 'MGA', 'UGX', 'KMF', // other zero-decimal African currencies
]);

const formatAmount = (amount, currency) =>
  ZERO_DECIMAL_CURRENCIES.has((currency || '').toUpperCase())
    ? String(Math.round(Number(amount)))
    : Number(amount).toFixed(2);

// ---------------------------------------------------------------------------
// PawaPay API Calls
// ---------------------------------------------------------------------------

/**
 * Initiate a deposit (PUSH to subscriber's phone).
 */
const createDeposit = async ({ depositId, amount, currency, correspondent, phone, description, returnUrl }) => {
  const payload = {
    depositId,
    amount: formatAmount(amount, currency),
    currency,
    payer: {
      type: 'MMO',
      accountDetails: {
        phoneNumber: normalizePhone(phone),
        provider: correspondent,
      },
    },
    // PawaPay v2 enforces a 4–22 character, alphanumeric message.
    customerMessage: (description || 'Auradime payment')
      .replace(/[^A-Za-z0-9 ]/g, '')
      .slice(0, 22)
      .padEnd(4, ' '),
  };

  const { data } = await axios.post(
    `${getBaseUrl()}/v2/deposits`,
    payload,
    { headers: getHeaders(), timeout: 30000 }
  );
  return data;
};

/**
 * Merchant wallet balances for a country (for the daily finance check).
 * Tries the v2 endpoint, then v1. Returns [{ currency, balance, ... }].
 */
const getWalletBalances = async (country = 'CMR') => {
  const attempts = [`${getBaseUrl()}/v2/wallet-balances?country=${country}`, `${getBaseUrl()}/v1/wallet-balances/${country}`];
  let lastError;
  for (const url of attempts) {
    try {
      const { data } = await axios.get(url, { headers: getHeaders(), timeout: 15000 });
      const list = data?.balances || data?.data?.balances || data?.data || data;
      if (Array.isArray(list)) return list;
    } catch (err) { lastError = err; }
  }
  throw lastError || new Error('PawaPay wallet balances unavailable');
};

/**
 * Fetch the latest status of a deposit by its depositId.
 */
const getDepositStatus = async (depositId) => {
  const { data } = await axios.get(
    `${getBaseUrl()}/v2/deposits/${depositId}`,
    { headers: getHeaders(), timeout: 15000 }
  );
  // v2 wraps a found deposit in { status: 'FOUND', data: { ...deposit } }.
  return data?.data || (Array.isArray(data) ? data[0] : data);
};

/**
 * Create a PawaPay hosted checkout (redirect flow).
 * User is sent to PawaPay's checkout page to enter their own phone number.
 * @param {{ checkoutId, amounts, returnUrl, description }} opts
 * amounts = [{ amount, currency }]
 */
const createCheckout = async ({ checkoutId, amounts, returnUrl, description }) => {
  const amount = amounts?.[0];
  if (!amount) throw new Error('PawaPay payment page requires an amount.');

  const { data } = await axios.post(
    `${getBaseUrl()}/v2/paymentpage`,
    {
      // PawaPay v2 Payment Page creates a deposit, not a checkout resource.
      depositId: checkoutId,
      returnUrl,
      amountDetails: {
        amount: formatAmount(amount.amount, amount.currency),
        currency: amount.currency,
      },
      country: 'CMR',
      customerMessage: (description || 'Auradime payment')
        .replace(/[^A-Za-z0-9 ]/g, '')
        .slice(0, 22)
        .padEnd(4, ' '),
      reason: (description || 'Auradime payment').slice(0, 50),
    },
    { headers: getHeaders(), timeout: 30000 }
  );
  return data;
};

/**
 * Fetch the latest status of a checkout by its checkoutId.
 */
const getCheckoutStatus = async (checkoutId) => {
  return getDepositStatus(checkoutId);
};

/**
 * Initiate a payout (PUSH from merchant wallet to subscriber's phone).
 * Uses PawaPay v2 disbursement API — different body shape from deposits:
 *   recipient.type = 'MMO', accountDetails = { phoneNumber, provider }
 * @param {{ payoutId, amount, currency, correspondent, phone, description, clientRef }} opts
 */
const createPayout = async ({ payoutId, amount, currency, correspondent, phone, description, clientRef }) => {
  const payload = {
    payoutId,
    amount: formatAmount(amount, currency),
    currency,
    recipient: {
      type: 'MMO',
      accountDetails: {
        phoneNumber: normalizePhone(phone),  // digits-only, country-code included e.g. 237XXXXXXXXX
        provider:    correspondent,           // e.g. MTN_MOMO_CMR or ORANGE_MONEY_CMR
      },
    },
    // customerMessage: 4–22 chars, alphanumeric + spaces only (PawaPay constraint)
    customerMessage: (description || 'Auradime withdrawal').replace(/[^A-Za-z0-9 ]/g, '').slice(0, 22).padEnd(4, ' '),
    ...(clientRef ? { clientReferenceId: clientRef } : {}),
  };

  const { data } = await axios.post(
    `${getBaseUrl()}/v2/payouts`,
    payload,
    { headers: getHeaders(), timeout: 30000 }
  );
  return data;
};

/**
 * Fetch the latest status of a payout by its payoutId.
 * Response: { status: 'FOUND', data: { payoutId, status, ... } }
 */
const getPayoutStatus = async (payoutId) => {
  const { data } = await axios.get(
    `${getBaseUrl()}/v2/payouts/${payoutId}`,
    { headers: getHeaders(), timeout: 15000 }
  );
  // PawaPay wraps payout status in { status: 'FOUND', data: {...} }
  return data?.data || data;
};

/**
 * Map PawaPay payout status strings to our internal tokens.
 * Payout has more intermediate statuses than deposit.
 */
const normalizePawaPayoutStatus = (status) => {
  switch ((status || '').toUpperCase()) {
    case 'COMPLETED':          return 'SUCCESSFUL';
    case 'FAILED':             return 'FAILED';
    case 'ACCEPTED':
    case 'ENQUEUED':
    case 'SUBMITTED':
    case 'PROCESSING':
    case 'IN_RECONCILIATION':
      return 'PENDING';
    default:                   return 'PENDING';
  }
};

/**
 * Request a refund for a completed deposit.
 */
const createRefund = async ({ refundId, depositId, amount, currency }) => {
  const { data } = await axios.post(
    `${getBaseUrl()}/v2/refunds`,
    {
      refundId,
      depositId,
      amount: formatAmount(amount, currency),
      currency,
    },
    { headers: getHeaders(), timeout: 30000 }
  );
  return data;
};

// ---------------------------------------------------------------------------
// Webhook Signature Verification (RFC-9421) + IP Allowlist
// ---------------------------------------------------------------------------

/**
 * PawaPay's known callback IP ranges.
 * Source: https://docs.pawapay.io/technical/callbacks
 *
 * Production and sandbox share the same egress IPs.
 * Set PAWAPAY_ENFORCE_IP_ALLOWLIST=true in .env to activate.
 * If disabled (default), only Content-Digest / RSA is checked.
 */
const PAWAPAY_CALLBACK_IPS = new Set([
  '18.192.208.15',
  '18.195.113.136',
  '3.72.212.107',
  '3.65.153.31',
  // Sandbox additional IPs (same pool as production per PawaPay docs)
]);

/**
 * Extract the real caller IP from the request, honouring X-Forwarded-For
 * set by Nginx (trust proxy must be enabled on the Express app).
 * @param {Object} headers
 * @param {string} remoteAddress  — req.socket.remoteAddress
 */
const resolveCallerIp = (headers, remoteAddress = '') => {
  const xff = headers['x-forwarded-for'];
  if (xff) {
    // X-Forwarded-For can be a comma-separated list; first entry is the client
    return xff.split(',')[0].trim();
  }
  return remoteAddress.replace(/^::ffff:/, '');
};

/**
 * Check whether req.ip (after trust-proxy) is one of PawaPay's egress IPs.
 * Only enforced when PAWAPAY_ENFORCE_IP_ALLOWLIST=true.
 * @param {string} callerIp
 * @returns {{ allowed: boolean, reason?: string }}
 */
const checkCallerIp = (callerIp) => {
  if (process.env.PAWAPAY_ENFORCE_IP_ALLOWLIST !== 'true') {
    return { allowed: true }; // allowlist not enforced — skip
  }
  if (!callerIp || !PAWAPAY_CALLBACK_IPS.has(callerIp)) {
    return { allowed: false, reason: `IP ${callerIp} not in PawaPay allowlist` };
  }
  return { allowed: true };
};

/**
 * Verify the Content-Digest header (SHA-256 of body).
 * This is the minimum integrity check. Full ECDSA P-256 signature verification
 * can be enabled by setting PAWAPAY_WEBHOOK_PUBLIC_KEY to PawaPay's EC public
 * key in PEM format (available from GET /v2/public-key/http).
 *
 * @param {Buffer} rawBody
 * @param {Object} headers  — lowercased header map
 * @param {{ method?: string, path?: string, authority?: string }} [reqInfo]
 *   Optional request metadata for RFC-9421 derived components.
 *   Pass { method: req.method, path: req.originalUrl, authority: req.get('host') }.
 * @returns {boolean}
 */
const verifyWebhookSignature = (rawBody, headers, reqInfo = {}) => {
  // 1. Content-Digest check (mandatory — confirms body wasn't tampered with)
  const contentDigest = headers['content-digest'];
  if (!contentDigest) {
    console.warn('[PawaPay] Webhook missing content-digest header');
    return false;
  }
  // PawaPay may send sha-256 or sha-512 — parse the algorithm from the header.
  const digestMatch = contentDigest.match(/^(sha-(?:256|512))=:([A-Za-z0-9+/=]+):$/);
  if (!digestMatch) {
    console.warn('[PawaPay] Webhook Content-Digest header format unrecognised:', contentDigest);
    return false;
  }
  const algoLabel = digestMatch[1];                       // "sha-256" or "sha-512"
  const nodeAlgo  = algoLabel === 'sha-512' ? 'sha512' : 'sha256';
  const bodyHash  = crypto.createHash(nodeAlgo).update(rawBody).digest('base64');
  const expectedDigest = `${algoLabel}=:${bodyHash}:`;
  if (contentDigest !== expectedDigest) {
    console.warn('[PawaPay] Webhook Content-Digest mismatch', { received: contentDigest, expected: expectedDigest });
    return false;
  }

  // 2. ECDSA P-256 / SHA-256 signature verification (RFC-9421, algorithm: ecdsa-p256-sha256)
  // PawaPay's public key type is HTTP_EC_P256_KEY — fetch from GET /v2/public-key/http
  const pubKey = process.env.PAWAPAY_WEBHOOK_PUBLIC_KEY;
  if (!pubKey) {
    // No public key configured — accept after Content-Digest check
    return true;
  }

  const signatureInput = headers['signature-input'];
  const signatureHeader = headers['signature'];

  if (!signatureInput || !signatureHeader) {
    console.warn('[PawaPay] Missing signature/signature-input headers for full verification');
    return false;
  }

  try {
    // Parse the signature label dynamically — PawaPay uses "sig-pp" but other
    // implementations may use "sig1" or any other RFC-9421 label.
    // Format: <label>=("component1" "component2" ...);params...
    const labelMatch = signatureInput.match(/^([a-zA-Z][a-zA-Z0-9_.-]*)=(\([^)]*\).*)$/);
    if (!labelMatch) {
      console.warn('[PawaPay] Could not parse signature label from Signature-Input:', signatureInput);
      return false;
    }
    const sigLabel  = labelMatch[1]; // e.g. "sig-pp", "sig1"
    const sigParams = labelMatch[2]; // e.g. ("@method" ...);alg=...

    const componentsMatch = sigParams.match(/\(([^)]*)\)/);
    const componentIds = componentsMatch
      ? componentsMatch[1].replace(/"/g, '').trim().split(/\s+/).filter(Boolean)
      : [];

    // Build signature base string (RFC-9421 §2.5)
    // Resolve each covered component — derived (@-prefixed) and regular headers.
    const lines = [];
    for (const comp of componentIds) {
      if (comp.startsWith('@')) {
        // Derived component (RFC-9421 §2.2)
        switch (comp) {
          case '@method':
            lines.push(`"@method": ${(reqInfo.method || 'POST').toUpperCase()}`);
            break;
          case '@authority':
            lines.push(`"@authority": ${reqInfo.authority || headers['host'] || ''}`);
            break;
          case '@path':
            lines.push(`"@path": ${reqInfo.path || '/'}`);
            break;
          case '@target-uri':
            lines.push(`"@target-uri": ${reqInfo.targetUri || ''}`);
            break;
          case '@scheme':
            lines.push(`"@scheme": ${reqInfo.scheme || 'https'}`);
            break;
          default:
            console.warn(`[PawaPay] Unsupported derived component "${comp}" — skipping`);
            break;
        }
      } else {
        // Regular header field — look up the value from request headers
        const headerVal = headers[comp.toLowerCase()];
        if (headerVal !== undefined) {
          lines.push(`"${comp}": ${headerVal}`);
        } else {
          console.warn(`[PawaPay] Missing header "${comp}" required by Signature-Input — skipping`);
        }
      }
    }
    // RFC-9421 §2.3: @signature-params is the Dictionary Member VALUE only,
    // i.e. everything after "sig-pp=" in the Signature-Input header.
    lines.push(`"@signature-params": ${sigParams}`);
    const signatureBase = lines.join('\n');

    // Extract base64 signature bytes using the dynamic label
    const sigRegex = new RegExp(`${sigLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=:([^:]+):`);
    const sigMatch = signatureHeader.match(sigRegex);
    if (!sigMatch) {
      console.warn(`[PawaPay] Could not parse ${sigLabel} from Signature header:`, signatureHeader);
      return false;
    }
    const signatureBytes = Buffer.from(sigMatch[1], 'base64');
    const sigBase = Buffer.from(signatureBase);

    // PawaPay uses DER-encoded ECDSA signatures (~70-72 bytes).
    // Try DER first, fall back to IEEE P1363 (64 bytes, per RFC-9421 §3.3.5).
    let verified = false;
    for (const encoding of ['der', 'ieee-p1363']) {
      try {
        verified = crypto.verify('sha256', sigBase, { key: pubKey, dsaEncoding: encoding }, signatureBytes);
        if (verified) break;
      } catch (_) { /* encoding mismatch — try next */ }
    }

    if (!verified) {
      console.warn('[PawaPay] ECDSA signature verification failed (Content-Digest OK, key mismatch or wrong algorithm)');
    }
    return verified;
  } catch (err) {
    console.error('[PawaPay] Signature verification error:', err.message);
    return false;
  }
};

// ---------------------------------------------------------------------------
// Gateway Object (GatewayInterface)
// ---------------------------------------------------------------------------

const pawapayGateway = {
  id: 'pawapay',
  label: 'PawaPay Mobile Money',
  description: 'Pay via MTN MoMo or Orange Money (Cameroon).',
  icon: '📱',
  currencies: ['XAF'],
  regions: ['CM'],
  // Disabled at startup if no API token is present
  get enabled() {
    return !!process.env.PAWAPAY_API_TOKEN;
  },
  fields: [
    {
      name: 'phone',
      label: 'Mobile Money Number',
      type: 'tel',
      placeholder: '+237 6XX XXX XXX',
      required: true,
    },
    {
      name: 'provider',
      label: 'Mobile Operator',
      type: 'select',
      required: false,
      options: [
        { value: 'MTN_MOMO_CMR', label: 'MTN MoMo' },
        { value: 'ORANGE_MONEY_CMR', label: 'Orange Money' },
      ],
    },
  ],

  // Expose internals so controller can use them
  normalizePhone,
  detectProvider,
  isOrangeEnabled,
  isSupportedCameroonProvider,
  UNSUPPORTED_PROVIDER_MESSAGE,
  normalizeStatus,
  normalizePawaPayoutStatus,
  formatAmount,
  createDeposit,
  getDepositStatus,
  getWalletBalances,
  createCheckout,
  getCheckoutStatus,
  createPayout,
  getPayoutStatus,
  createRefund,
  verifyWebhookSignature,
  checkCallerIp,
  resolveCallerIp,
  PAWAPAY_CALLBACK_IPS,

  /**
   * Start a PawaPay deposit (PUSH to subscriber's phone).
   * @param {Object} ctx - { user, amount, currency, orderIds, fields, req }
   * @returns {{ checkout_url, reference, transaction_id }}
   */
  async initialize({ user, amount, currency = 'XAF', orderIds = [], fields = {}, req }) {
    const { phone, provider } = fields;
    if (!phone) throw new Error('Phone number is required for PawaPay payment.');

    // Idempotency guard: if there is already a pending PawaPay transaction for
    // these exact orders, return it rather than creating a duplicate.
    if (orderIds.length > 0) {
      const existing = await Transaction.findOne({
        user_id:   user._id,
        gateway:   'pawapay',
        status:    'pending',
        order_ids: { $all: orderIds, $size: orderIds.length },
      }).lean();
      if (existing) {
        const webUrl = process.env.WEB_CLIENT_URL || 'https://auradime.com';
        const returnUrl = `${webUrl}/wallet/verify?gateway=pawapay&ref=${existing.reference}`;
        return {
          checkout_url:   returnUrl,
          reference:      existing.reference,
          transaction_id: existing.gateway_transaction_id,
        };
      }
    }

    const correspondent = provider || detectProvider(phone);
    const depositId = crypto.randomUUID();
    const transactionRef = `AURA-PP-${depositId}`;
    const webUrl = process.env.WEB_CLIENT_URL || 'https://auradime.com';
    const returnUrl = `${webUrl}/wallet/verify?gateway=pawapay&ref=${transactionRef}`;

    // Persist the reference, NET credit and fee metadata before the provider can callback.
    const fee = fields.feeBreakdown;
    const transaction = await Transaction.create({
      user_id: user._id, type: fields.paymentContext?.type === 'p2p' || orderIds.length > 0 ? 'payment' : 'deposit',
      amount: Number(fee?.netAmount ?? amount), currency, reference: transactionRef,
      gateway_transaction_id: depositId, status: 'pending', gateway: 'pawapay', order_ids: orderIds,
      description: orderIds.length ? 'Checkout payment via PawaPay' : 'Wallet deposit via PawaPay',
      metadata: { ...fields.paymentContext, depositId, correspondent, phone: normalizePhone(phone), checkout_key: fields.checkoutKey || null,
        ...(fee ? { net_amount: fee.netAmount, collection_fee: fee.collectionFee, gross_amount: fee.grossAmount, ...(fee.includeWithdrawalFee === undefined ? {} : { requested_amount: fee.requestedAmount, deposit_fee: fee.depositFee, withdrawal_fee: fee.withdrawalFee, include_withdrawal_fee: fee.includeWithdrawalFee }) } : {}),
        ...(process.env.PAWAPAY_SANDBOX_MODE === 'true' ? { is_sandbox: true } : {}) },
    });
    if (process.env.PAWAPAY_SANDBOX_MODE === 'true') {
      return { checkout_url: returnUrl + '&sandbox=true', reference: transactionRef, transaction_id: depositId };
    }
    try {
      const result = await createDeposit({ depositId, amount, currency, correspondent, phone,
        description: orderIds.length ? 'Auradime order' : 'Auradime deposit', returnUrl });
      if (['REJECTED', 'FAILED'].includes(String(result?.status || '').toUpperCase())) {
        await Transaction.updateOne({ _id: transaction._id, status: 'pending' }, { $set: { status: 'failed', gateway_response: result } });
        const failure = require('../../../utils/paymentFailure').paymentFailure(result);
        await require('../../../utils/paymentFailure').notifyDepositFailure(req?.app, transaction, result);
        throw Object.assign(new Error(failure.message), { status: 422, paymentFailure: failure });
      }
    } catch (error) {
      // A transport failure is ambiguous: keep the provider ID available to webhooks/rechecks.
      await Transaction.updateOne({ _id: transaction._id, status: 'pending' }, { $set: { 'metadata.initialization_error': error.message } });
      error.paymentReference = transactionRef;
      if (error.response?.status >= 400 && error.response.status < 500 && ![408,409,429].includes(error.response.status)) {
        const response = error.response.data || {};
        await Transaction.updateOne({ _id: transaction._id, status: 'pending' }, { $set: { status: 'failed', gateway_response: response } });
        error.paymentFailure = require('../../../utils/paymentFailure').paymentFailure(response);
        await require('../../../utils/paymentFailure').notifyDepositFailure(req?.app, transaction, response);
      }
      if ((!error.response && error.code) || error.response?.status >= 500) {
        return { checkout_url: returnUrl, reference: transactionRef, transaction_id: depositId, pending_confirmation: true };
      }
      throw error;
    }

    return { checkout_url: returnUrl, reference: transactionRef, transaction_id: depositId };
  },

  /**
   * Verify a PawaPay deposit by our internal reference.
   * @param {string} reference
   * @returns {{ status: 'SUCCESSFUL'|'FAILED'|'PENDING', amount?, reason? }}
   */
  async verify(reference) {
    const transaction = await Transaction.findOne({ reference, gateway: 'pawapay' });
    if (!transaction) return { status: 'PENDING' };
    if (transaction.status === 'completed') return { status: 'SUCCESSFUL', amount: transaction.amount };
    if (transaction.status === 'failed') return { status: 'FAILED', ...require('../../../utils/paymentFailure').paymentFailure(transaction.gateway_response) };

    const depositId = transaction.gateway_transaction_id || transaction.metadata?.depositId;
    if (!depositId) return { status: 'PENDING' };

    // Sandbox: auto-succeed
    if (transaction.metadata?.is_sandbox) return { status: 'SUCCESSFUL', amount: transaction.amount };

    const result = await getDepositStatus(depositId);
    const norm = normalizeStatus(result?.status);
    if (norm === 'SUCCESSFUL') return { status: 'SUCCESSFUL', amount: transaction.amount };
    if (norm === 'FAILED') {
      return { status: 'FAILED', ...require('../../../utils/paymentFailure').paymentFailure(result) };
    }
    return { status: 'PENDING' };
  },
};

module.exports = pawapayGateway;
