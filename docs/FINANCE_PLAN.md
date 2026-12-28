# Auradime finance plan

How platform money should be held, reported, balanced and withdrawn. Status as
of December 2026: step 1 is done (finance approvers), steps 2–5 are proposals.

## Where the money is today

- **Real money** sits in Auradime's merchant accounts at the payment providers
  (PawaPay, PayUnit, Eversend). Every customer payment lands there.
- **Wallet balances** (customers, vendors, logistics) are numbers in the database
  that the providers' money is supposed to cover.
- **Platform earnings** (commission, escrow fee, Mobile Money fee margin,
  subscriptions) are recorded per order as `gateway: 'platform'` transactions,
  but attached to the vendor's account. There is no Auradime account that adds
  them up.
- **Admin hand edits** could add or remove wallet money (vendor balance adjust),
  mark transactions completed (which can credit wallets), and send money from
  the provider accounts to any phone (treasury payout) without recording which
  balance it came from.

## 1. Finance approvers (done)

- **Admins** can do everything with money (balances, transactions,
  reconciliation, withdrawals users asked for) **except** withdraw platform money
  to Mobile Money.
- **Finance approvers**, chosen in Admin → Settings → Finance, are the only ones
  who can withdraw (Treasury → New payout). Checked on the server
  (`controllers/finance.controller.js`), not only hidden in the screens.
- Who can change the approver list: any admin while it is empty (first setup);
  after that only an approver. Every change is written to the audit log.
- For now: no OTP, and a withdrawal can go to any Mobile Money number, as before.

## 2. Give Auradime its own accounts (a ledger)

Every franc belongs to exactly one account, and every movement is two entries
(one account down, one up), so the books always balance.

| Account | What it is |
|---|---|
| Provider float: PawaPay, PayUnit, Eversend | Real money at each provider |
| User wallets | What Auradime owes each user |
| Escrow held | Paid orders waiting for delivery confirmation |
| Pending withdrawals | Payouts requested, not yet sent |
| Platform revenue | Commission, escrow fees, fee margins, subscriptions |
| Platform costs | Provider fees Auradime absorbs, refunds it covers, promotions |
| Reserve | Money kept aside for refunds and disputes (e.g. 10% of revenue) |
| Available to withdraw | Revenue − costs − reserve |

The rule to check every day:
**provider float = user wallets + escrow held + pending withdrawals + platform money**

Work: record new platform earnings against the platform account instead of the
vendor's, and backfill from the existing `gateway: 'platform'` transactions.

## 3. Balance the accounts every day (reconciliation)

- A daily job reads each provider's real balance (the code to fetch it exists:
  `GET /admin/treasury/gateway-balances`) and compares it with the ledger.
- The result is a report: matched, or off by X with the transactions behind it.
- Fixing a difference is never "edit the balance". It is a correction entry with
  a reason and evidence, requested by one person and approved by another, and it
  stays in the history.
- Month end: a closing statement (opening balance, in, out, closing balance per
  account), exportable as CSV for an accountant.

## 4. How Auradime withdraws its own money

Only from **Available to withdraw**, only to pre-approved company destinations:

1. **Destinations** (company Mobile Money numbers or a bank account) are added
   by an approver and usable only after 24 hours. (Later: confirmation by OTP
   once it is available. For now any number is allowed.)
2. **Two people per withdrawal.** One requests (amount, destination, reason),
   a second owner approves. One person can never do both.
3. **Limits.** A daily limit, and never more than Available to withdraw.
4. **Recorded.** On approval the payout is sent and the ledger records it
   (platform money down, provider float down). Every owner is notified.

## 5. Finance section in admin settings

One place, read-only by default:

- money per provider, user wallets, escrow, pending withdrawals
- platform revenue, costs, reserve, **available to withdraw**
- daily reconciliation result and history
- platform withdrawals: request, approve (owners only), history
- payout destinations (owners only)
- exports for the accountant

Roles: **Finance viewer** (admins), **Finance approver** (owners: separate
login, two-factor required). Managers see nothing financial.

## Order of work

1. Finance approvers (only they withdraw to Mobile Money): **done**.
2. Platform ledger accounts plus backfill: 2–3 days.
3. Daily reconciliation job and report: 2 days.
4. Finance settings section (dashboard, exports): 2–3 days.
5. Platform withdrawals with two-person approval: 3 days.

## Decisions needed from the owner

- Who are the finance approvers (at least two people)?
- Which company Mobile Money numbers or bank account receive withdrawals?
- Reserve size: a % of revenue, or a fixed amount?
- Who pays provider fees on payouts: the platform or the recipient?
