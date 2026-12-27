# Money Settlements Implementation Plan (Phase 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Delivery payments that lose their webhook still dispatch; cancelled MoMo deliveries are refunded to the MoMo account they came from; riders and agencies get monthly statements.

**Architecture:** Three independent tasks. (1) A fast delivery-payment reconciler in `staleTransactionCleanup.service.js` that settles through the same `settleGatewayTransaction` the webhook uses. (2) A new `deliveryRefund.service.js` that `cancelP2PShipment` calls after its transaction commits. It refunds through PawaPay `createRefund` and falls back to the wallet. The PawaPay refund webhook reports back into it. (3) A statement service and endpoints built on the `DeliveryAssignment` and `Transaction` ledgers that already exist.

**Tech Stack:** Node/Express, Mongoose transactions, Vitest + supertest, PawaPay v2.

**Spec:** [2026-12-27-delivery-roadmap.md](2026-12-27-delivery-roadmap.md), Phase 2. The user decided on 2026-12-27 that withdrawals keep auto-approval **off**; Orange payouts are enabled via `PAWAPAY_ORANGE_ENABLED`.

## Global Constraints

- Money is settled once only: every state change uses a conditional update on the current status (the pattern used in `settleGatewayTransaction`).
- Uncertain provider results (timeouts, 5xx) are never treated as failed. They stay pending and are re-checked.
- `backend/controllers/payment.controller.js` and `backend/services/payment/gateways/pawapay.gateway.js` contain someone else's uncommitted work. Change them minimally and commit only our own hunks.
- Customer copy is plain English, the same tone as the existing notifications.

## Review Focus

1. **The refund webhook arrives before `createRefund` returns.** The refund record must already exist (persist first, call second). Test in Task 2.
2. **The customer cancels twice quickly.** Only one refund. A unique reference `P2P-REFUND-<shipmentId>` guarantees it. Test in Task 2.
3. **A late SUCCESSFUL deposit for an already cancelled delivery.** Existing behaviour creates a refund-review record. The reconciler must reach that same path, not credit a wallet. Test in Task 1.
4. **PawaPay rejects the refund (e.g. the deposit is too old).** A logged-in payer gets a wallet credit. A guest's refund goes to admin review with an alert. Test in Task 2.
5. **Statement for a month with no deliveries.** Zeros, not a 404 or NaN. Test in Task 3.

---

### Task 1: Delivery payments settle when the webhook is missed

**Files:**
- Modify: `backend/services/staleTransactionCleanup.service.js`
- Modify: `backend/server.js` only if the worker start needs a new line (prefer reusing `startStaleTransactionCleanupWorker`)
- Test: `backend/tests/integration/delivery-payment-reconcile.test.js`

**Interfaces:**
- Produces: `reconcileDeliveryPayments(app?, now?: Date) -> Promise<{ settled, failed, expired }>` exported from `staleTransactionCleanup.service.js`. It checks pending PawaPay `payment` transactions with `metadata.type === 'p2p'` older than 2 minutes and younger than 24 h. It runs every 2 minutes from the same worker start function.
- The slow sweep's `settleDeposit` routes `metadata.type === 'p2p'` through `settleGatewayTransaction` (lazy require from `controllers/payment.controller`) and never calls `creditBalance` for it.

Tests (`delivery-payment-reconcile.test.js`), with `vi.spyOn(pawapay, 'getDepositStatus')`:
- `marks the delivery paid and leaves the wallet alone when PawaPay says SUCCESSFUL`: shipment `payment_status: 'paid'`, `status: 'assigned'`, `payment_reference` = txn reference; user `wallet_balance` unchanged; txn `completed`.
- `fails the payment when PawaPay says FAILED`: txn `failed`; shipment still `pending`/unpaid.
- `leaves it pending when PawaPay is unreachable`: getDepositStatus rejects → txn still `pending`.
- `ignores payments younger than 2 minutes`: getDepositStatus not called.
- `sends a late payment for a cancelled delivery to refund review, never to the wallet`: shipment `cancelled` → a `P2P-REVIEW-<txnId>` refund transaction exists, wallet unchanged.
- `the slow 4-hour sweep also settles a delivery payment as a delivery`: call `runCleanup` (export it for tests) with a txn backdated 5 h → shipment paid, wallet unchanged.

Commit: `Settle delivery payments that missed their webhook as deliveries, not wallet top-ups`

---

### Task 2: Refund cancelled MoMo deliveries to the original MoMo account

**Files:**
- Create: `backend/services/deliveryRefund.service.js`
- Modify: `backend/models/Shipment.model.js` (add `refund: { status: enum ['pending','completed','failed','review'], method: enum ['momo','wallet','review'], amount: Number, reference: String, refund_id: String, requested_at: Date, completed_at: Date }`, default undefined)
- Modify: `backend/controllers/p2p.controller.js` `cancelP2PShipment`
- Modify: `backend/controllers/payment.controller.js` `pawapayRefundWebhook` (one call into the service; commit only that hunk)
- Test: `backend/tests/integration/delivery-refund.test.js`

**Interfaces:**
- Produces, in `deliveryRefund.service.js`:
  - `refundCancelledDelivery({ shipmentId, amount, app }) -> Promise<{ method: 'momo'|'wallet'|'review', status }>`. Finds the completed PawaPay payment transaction by `shipment.payment_reference`. If found, it creates the refund `Transaction` first (`reference: 'P2P-REFUND-<shipmentId>'`, unique, `type: 'refund'`, `gateway: 'pawapay'`, `status: 'pending'`, `metadata.refund_id: <uuid>`, `metadata.deposit_id`, `metadata.shipment_id`), then calls `pawapay.createRefund`. If there is no PawaPay payment and the shipment has `paid_by`, it credits the wallet in a transaction (today's behaviour). Otherwise it is `review`, with an admin alert.
  - `onRefundResult({ refundId, status, raw, app }) -> Promise<void>`: SUCCESSFUL → refund txn `completed`, shipment `refund.status: 'completed'`, `payment_status: 'refunded'`, customer notified. FAILED → refund txn `failed`, then wallet credit if `paid_by`, else `review` + admin alert.
  - `resolvePendingRefunds(app?) -> Promise<number>`: polls `GET /v2/refunds/{refundId}` for refunds pending more than 10 minutes, then applies `onRefundResult`. Add `getRefundStatus(refundId)` to the PawaPay gateway, our hunk only.
- `cancelP2PShipment` keeps its wallet path inside its transaction **only** when the payment was not PawaPay. For PawaPay payments it sets `shipment.refund = { status: 'pending', method: 'momo', amount }` in the transaction, and calls `refundCancelledDelivery` after commit. The response adds `refund_method`.

Tests:
- `refunds a MoMo-paid guest booking to the original deposit`: `createRefund` is called with `{ depositId, amount: price }`, and the refund txn exists **before** the call (assert inside the mock).
- `does not refund twice when the customer cancels twice`: two parallel cancels → one `createRefund` call.
- `completes the refund when PawaPay confirms`: `onRefundResult(SUCCESSFUL)` → shipment `payment_status: 'refunded'`, `refund.status: 'completed'`.
- `falls back to the wallet for a logged-in payer when PawaPay rejects`: wallet +amount, `refund.method: 'wallet'`.
- `sends a guest refund to review when PawaPay rejects`: `refund.status: 'review'`, no wallet change.
- `keeps a timed-out refund pending and resolves it by polling`: createRefund rejects with a timeout → status `pending`; `resolvePendingRefunds` with `getRefundStatus` → COMPLETED → completed.
- `still refunds wallet-paid bookings to the wallet` (regression).

Commit: `Refund cancelled Mobile Money deliveries to the paying MoMo account`

---

### Task 3: Earnings and commission statements

**Files:**
- Create: `backend/services/statement.service.js`
- Modify: rider routes/controller and logistics routes/controller (whichever expose earnings today) to add `GET /riders/me/statements/:month` and `GET /logistics/statements/:month` (`month` = `YYYY-MM`, `?format=csv`)
- Create: web pages or sections that list the last 6 months with View and CSV download buttons, in the existing rider earnings and agency finance screens
- Test: `backend/tests/integration/statements.test.js`

**Interfaces:**
- `riderStatement(riderUserId, month) -> { month, deliveries, gross_fees, rider_pay, cash_collected, cash_handed_over, payouts, closing_balance, lines: [{ date, tracking_code, fee, rider_pay, outcome }] }`
- `agencyStatement(agencyId, month) -> { month, deliveries, gross_fees, platform_commission, rider_pay, net_to_agency, settlements, lines: [...] }`
- `toCsv(statement) -> string` (header row + one row per line, then the totals).
- Month boundaries use Africa/Douala (UTC+1).

Tests: totals for a month with 2 delivered and 1 failed delivery; the empty month returns zeros; CSV has header + 3 lines; a rider cannot read another rider's statement (403); a bad month string returns 400.

Commit: `Monthly earnings and commission statements for riders and agencies`
