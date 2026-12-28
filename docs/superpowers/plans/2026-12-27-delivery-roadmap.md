# Delivery Roadmap: from "works" to Yango-level

**Date:** 2026-12-27
**Source:** the "What I recommend improving next" list (23 items in 5 groups).
**How to use this file:** this is the order of work, the current state of each item, and what "done" means. Each phase gets its own detailed step-by-step plan in this folder when it starts. Phase 1 already has one: [2026-12-27-dispatch-reliability.md](2026-12-27-dispatch-reliability.md).

## What already exists (checked in the code today)

Several items on the list are partly or fully built. The work there is finishing or verifying, not starting from zero.

| Item | State in the repo | Remaining work |
|---|---|---|
| Background GPS when phone is locked | Built: `web/components/rider/useShareLocation.js` uses `@capacitor-community/background-geolocation` with a foreground notice | Real-device test on Android and iPhone; check Android/iOS permission strings in the native projects |
| Automatic rider withdrawals via MoMo | Built, **off** in production: PawaPay auto-approval for MTN only (`docs/withdrawal-automation-2026-10-23.md`) | One live 100 XAF payout test, then an admin switches it on. Orange stays manual until PawaPay Orange payouts are tested |
| Rerouting when rider leaves route | Partly built: `routing.service.js` recomputes the route when the rider is off the line (navigation mode) | Show "Rerouting…" in the rider app; test with a real ride |
| Landmark coverage | Base built: `Place` model (approved landmarks per quartier, OSM or manual) | Bulk OSM import + customer "suggest a place" + admin approval queue |
| Refunds to the original MoMo account | Gateway call exists (`pawapay.gateway.js` `createRefund`), **nothing calls it** | Wire it to cancelled/failed paid deliveries (Phase 2) |
| Pending payment reconciliation | Exists for escrow and stale transactions (`escrowReconciliation`, `staleTransactionCleanup`) | Extend to delivery-booking deposits that stay "pending" (Phase 2) |
| Ratings | Products/stores only (`Review` model); agencies have a `rating` number nobody writes | Two-way delivery ratings (Phase 3) |
| Disputes | Order disputes only (`Dispute.order_id`) | Delivery disputes + emergency button (Phase 3) |
| Automatic rider search radius | **No radius at all:** dispatch ranks every online rider in the agency, nearest first | Phase 1 |
| Reassign when accepted rider goes silent | **Missing:** an accepted rider who disappears keeps the delivery until the agency cancels by hand | Phase 1 |

## Order of work

The order follows the earlier recommendation (dispatch, money and real-world accuracy before polish). Phases 1 and 6 can run in parallel because Phase 6 is mostly people testing on phones.

### Phase 1: Dispatch reliability (plan written)
- Search radius widens in rings (3 km → 6 km → 10 km → whole agency), one ring a minute.
- An accepted rider whose phone goes silent before pickup gets a warning, then the delivery goes to the next rider.
- **Done when:** a paid delivery never waits on a rider who is gone, and the agency is alerted only after the last ring finds nobody.

### Phase 2: Money (MoMo settlements)
1. **Automatic refunds**: when a paid delivery is cancelled before pickup or fails for a platform/rider reason, call `createRefund` against the original deposit, once only (idempotent by shipment id), and set `payment_status: 'refunded'` only after PawaPay confirms. Uncertain results stay pending and are re-checked, the same way withdrawals work.
2. **Delivery deposit reconciliation**: a worker re-checks delivery deposits still "pending" after 10 minutes against PawaPay status, then confirms (and dispatches) or fails them.
3. **Earnings and commission statements**: monthly statement per rider and per agency (deliveries, fees, commission, payouts, closing balance) as a page + CSV download. PDF later if asked.
4. **Withdrawals go-live**: live 100 XAF test, then switch on (operator action, see table).
- **Done when:** no customer has to ask for a refund, and every rider can see why their balance is what it is.

### Phase 3: Customer experience
1. **Rider-search screen** after payment: animated "Finding your rider" with the ring radius from Phase 1 ("Looking within 3 km…"), turning into the rider card on accept. Keep it light: CSS animation, no map library on this screen (speed-first rule).
2. **Live delivery notifications**: push (FCM/web push already in `push.service.js` / `fcm.service.js`) on rider assigned, picked up, nearby (≤ 500 m), delivered, failed.
3. **Ratings**: customer rates the rider 1–5 after delivery, rider rates the customer; averages on `RiderProfile` and feed `logistics.service.js` ranking.
4. **Delivery disputes + emergency**: extend `Dispute` to accept `shipment_id`; "Report a problem" on the tracking page; rider SOS button that alerts the agency and admin with the live location.
5. **Delivery insurance**: **needs a business decision first** (insurer partner, or platform-backed declared value with a fee and a payout cap). Do not build until decided.

### Phase 4: Maps and addresses
1. **Recent searches and frequent destinations**: last 10 picks per user, shown above suggestions in the single address field; frequent = picked 3+ times. Store server-side so it follows the user across devices.
2. **Landmarks**: OSM bulk import script for Douala and Yaoundé into `Place` (unapproved), admin approval queue, customer "Can't find it? Suggest this place".
3. **Entrance photos and building notes** on saved addresses and per delivery: one photo + text ("blue gate behind Total station"), shown to the rider at pickup/drop.
4. **Traffic-aware arrival times**: **needs a cost decision.** ORS (today) has no live traffic. Options: (a) Google Routes API with traffic for the customer-facing ETA only, cached; (b) learn per-zone, per-hour correction factors from completed deliveries (free, slower to become accurate). Recommended: start with (b), add (a) if ETAs are still off.
5. **Rerouting UI**: see table.

### Phase 5: Rider growth
1. **Multi-delivery route order**: when a rider carries 2–3 deliveries, order stops by shortest total route (ORS optimisation or nearest-neighbour fallback), and respect pickup-before-drop.
2. **Bonuses, targets, rankings**: agency-defined daily/weekly targets (e.g. 15 deliveries → bonus), weekly leaderboard per agency, bonus paid into rider earnings with its own ledger line.

### Phase 6: Production readiness (people, not code)
- Physical Android and iPhone test pass on a written checklist (booking, GPS permission, locked-phone tracking, push, MoMo).
- GPS field test: 20 real addresses in Douala, record reported accuracy vs. the real spot.
- Live MoMo: one real deposit, refund and payout of 100 XAF each.
- New app builds through `codemagic.yaml` after Phases 1–3 land.

## Decisions needed from you

These block their items. Everything else can go ahead.
1. **Delivery insurance**: insurer partner or platform-backed cover?
2. **Traffic ETAs**: OK to start with learned corrections (free) instead of the paid Google traffic API?
3. **Withdrawals**: OK to run a live 100 XAF payout and then switch auto-approval on?
