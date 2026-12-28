# Dispatch Reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Riders are searched in widening rings around the pickup, and a delivery taken by a rider whose phone goes silent before pickup is handed to the next rider automatically.

**Architecture:** Both features hang off the existing 30-second dispatch worker in `backend/services/riderDispatch.service.js` (`expireDueOffers` → `sweepUndispatched`). Ring widening is a filter inside `rankRiders` driven by a new `dispatch.search_started_at` timestamp. Stalled-rider release is a new service, `stalledRiderRelease.service.js`, called from the same worker tick. It reuses the unassign logic that `cancel()` already has.

**Tech Stack:** Node/Express, Mongoose (replica set, transactions), Vitest + supertest integration tests (`backend/tests/integration`).

**Spec:** [2026-12-27-delivery-roadmap.md](2026-12-27-delivery-roadmap.md), Phase 1.

## Global Constraints

- Rings: `DISPATCH_RINGS_KM` env, default `3,6,10`; after the last ring, there is no distance limit (whole agency, same as today).
- Ring step: `DISPATCH_RING_SECONDS` env, default `60`.
- Riders with no fresh location (`distance_km == null`) are eligible only once the search is unlimited.
- If the pickup has no coordinates (`pickupPoint` returns null), rings do not apply: rank as today.
- Stalled = accepted assignment, shipment still `assigned` (not picked up), rider `last_location.at` older than `RIDER_STALL_MINUTES` (default `5`), and accepted at least that long ago.
- Warning first, release `RIDER_STALL_GRACE_MINUTES` (default `3`) after the warning, and only if the location is still stale then.
- Never release after pickup (status other than `pending`/`assigned`).
- A released rider is never re-offered the same shipment.
- Copy is plain English, the same tone as the existing notifications in `riderDispatch.service.js`.

## Review Focus

1. **Rider sends one location fix between warning and release.** Expect no release. The fresh fix clears the warning (`stall_warned_at` reset), so the rider gets a full window again. Test in Task 3.
2. **The agency cancels the delivery by hand while the release runs.** The release must not double-unassign or throw. The conditional update on `active: true` makes it a no-op. Test in Task 3.
3. **The rider has two accepted deliveries and goes silent.** Both are released. Rider availability becomes `offline` once, not `online`. Test in Task 3.
4. **Shadow mode (`auto_rider_dispatch: 'shadow'`).** Ring logic must not write offers; the stall release still warns and releases (an agency still loses the rider), but re-dispatch only suggests. Covered by `autoDispatch`'s existing mode check, so no new test is needed. Verify by reading the code in Task 3.
5. **Clock: `search_started_at` set on a scheduled pickup days ahead.** The search must start when the shipment becomes ready, not when it was booked. `search_started_at` is set by `autoDispatch` only after `readyForRider` passes. Test in Task 2.

---

### Task 1: Ring radius helper

**Files:**
- Create: `backend/services/dispatchRings.js`
- Test: `backend/tests/unit/dispatchRings.test.js`

**Interfaces:**
- Produces: `ringRadiusKm(searchStartedAt: Date|null, now?: Date) -> number` (returns `Infinity` when unlimited); `ringConfig() -> { rings: number[], stepSeconds: number }` (reads env each call so tests can override).

- [ ] **Step 1: Write the failing test**

```js
const { ringRadiusKm } = require('../../services/dispatchRings')
const t0 = new Date('2026-12-27T10:00:00Z')
const at = (s) => new Date(t0.getTime() + s * 1000)
it('starts at the first ring', () => expect(ringRadiusKm(t0, at(0))).toBe(3))
it('widens one ring per step', () => { expect(ringRadiusKm(t0, at(60))).toBe(6); expect(ringRadiusKm(t0, at(125))).toBe(10) })
it('becomes unlimited after the last ring', () => expect(ringRadiusKm(t0, at(180))).toBe(Infinity))
it('treats a missing start as the first ring', () => expect(ringRadiusKm(null, at(999))).toBe(3))
it('reads env overrides', () => { process.env.DISPATCH_RINGS_KM = '2,4'; process.env.DISPATCH_RING_SECONDS = '30'
  expect(ringRadiusKm(t0, at(31))).toBe(4); expect(ringRadiusKm(t0, at(61))).toBe(Infinity)
  delete process.env.DISPATCH_RINGS_KM; delete process.env.DISPATCH_RING_SECONDS })
it('ignores a bad env value', () => { process.env.DISPATCH_RINGS_KM = 'abc'; expect(ringRadiusKm(t0, at(0))).toBe(3); delete process.env.DISPATCH_RINGS_KM })
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `cd backend && npx vitest run tests/unit/dispatchRings.test.js`
Expected: FAIL, "Cannot find module".

- [ ] **Step 3: Implement `ringRadiusKm` and `ringConfig` in `backend/services/dispatchRings.js`**

Ring index = `floor(elapsedSeconds / stepSeconds)`. If the index is at or past `rings.length`, return `Infinity`. A bad or empty env value falls back to the defaults `[3, 6, 10]` / `60`.

- [ ] **Step 4: Run it and confirm it passes**

Run: `cd backend && npx vitest run tests/unit/dispatchRings.test.js`
Expected: 6 passed.

- [ ] **Step 5: Commit**

```bash
git add backend/services/dispatchRings.js backend/tests/unit/dispatchRings.test.js
git commit -m "Add widening dispatch ring radius helper"
```

---

### Task 2: Widen the rider search in rings

**Files:**
- Modify: `backend/models/Shipment.model.js` (add `dispatch.search_started_at: { type: Date, default: undefined }` beside `unassigned_alerted_at`)
- Modify: `backend/services/riderDispatch.service.js` (`rankRiders`, `autoDispatch`)
- Modify: `backend/tests/integration/rider-dispatch.test.js` (existing tests that expect the ~7 km "far" rider to be offered right after the near one: give those shipments `dispatch: { search_started_at: <10 minutes ago> }`)
- Test: `backend/tests/integration/dispatch-reliability.test.js` (new; copy the `rider` / `parcel` / `setMode` helpers and the `beforeEach` from `rider-dispatch.test.js`)

**Interfaces:**
- Consumes: `ringRadiusKm` from Task 1.
- Produces: `rankRiders(shipment, { now?: Date })` now returns only riders inside the current ring. `autoDispatch` returns `{ assigned: false, reason: 'widening_search', radius_km: number }` when riders exist outside the ring but none inside. `Shipment.dispatch.search_started_at` is set once, on the first `autoDispatch` call after the shipment is ready.

- [ ] **Step 1: Write the failing tests** in `dispatch-reliability.test.js`

```js
describe('Widening search', () => {
  it('does not offer a rider 7 km away while the search is inside 3 km', async () => {
    await setMode('on'); await RiderProfile.deleteOne({ user_id: near._id })
    const s = await parcel()
    const r = await dispatch.autoDispatch(s._id)
    expect(r).toMatchObject({ assigned: false, reason: 'widening_search', radius_km: 3 })
    expect((await Shipment.findById(s._id)).dispatch.search_started_at).toBeInstanceOf(Date)
  })
  it('offers the far rider once the rings reach 10 km', async () => {
    await setMode('on'); await RiderProfile.deleteOne({ user_id: near._id })
    const s = await parcel({ dispatch: { search_started_at: new Date(Date.now() - 125_000) } })
    expect((await dispatch.autoDispatch(s._id)).offered.toString()).toBe(far._id.toString())
  })
  it('keeps the first search start on later sweeps', async () => {
    await setMode('on'); await RiderProfile.deleteOne({ user_id: near._id })
    const s = await parcel(); await dispatch.autoDispatch(s._id)
    const first = (await Shipment.findById(s._id)).dispatch.search_started_at
    await dispatch.autoDispatch(s._id)
    expect((await Shipment.findById(s._id)).dispatch.search_started_at.getTime()).toBe(first.getTime())
  })
  it('does not alert the agency until the search is unlimited', async () => {
    await setMode('on'); await RiderProfile.deleteOne({ user_id: near._id })
    const s = await parcel(); await dispatch.autoDispatch(s._id)
    expect((await Shipment.findById(s._id)).dispatch.unassigned_alerted_at).toBeUndefined()
  })
  it('only considers riders without a location once the search is unlimited', async () => {
    await setMode('on'); await RiderProfile.deleteMany({ user_id: { $in: [near._id, far._id] } })
    const s = await parcel({ package_details: { category: 'clothing', weight_tier: 'light', description: 'x' } })
    expect((await dispatch.autoDispatch(s._id)).reason).toBe('widening_search')
    await Shipment.updateOne({ _id: s._id }, { $set: { 'dispatch.search_started_at': new Date(Date.now() - 600_000) } })
    expect((await dispatch.autoDispatch(s._id)).offered.toString()).toBe(cyclist._id.toString())
  })
  it('starts the search clock at the scheduled pickup, not at booking', async () => {
    await setMode('on')
    const s = await parcel({ type: 'p2p', scheduled_pickup: new Date(Date.now() + 3 * 86400_000) })
    await dispatch.autoDispatch(s._id)
    expect((await Shipment.findById(s._id)).dispatch?.search_started_at).toBeUndefined()
  })
  it('applies no ring when the pickup has no coordinates', async () => {
    await setMode('on'); await RiderProfile.deleteOne({ user_id: near._id })
    const s = await parcel({ pickup_address: { quartier: 'Nowhere-Unknown', city: 'Douala' } })
    expect((await dispatch.autoDispatch(s._id)).offered).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `cd backend && npx vitest run tests/integration/dispatch-reliability.test.js`
Expected: the first 5 FAIL (the far rider or the cyclist is offered immediately). The last 2 may already pass.

- [ ] **Step 3: Implement the change in `riderDispatch.service.js`**

- In `autoDispatch`, after `readyForRider` passes, set `dispatch.search_started_at` with a conditional update (`{ _id, 'dispatch.search_started_at': null }` → `$set: new Date()`), then use the stored value.
- In `rankRiders`, take `radius = pickup ? ringRadiusKm(shipment.dispatch?.search_started_at, now) : Infinity` and keep a ranked rider only if `radius === Infinity || (x.distance_km != null && x.distance_km <= radius)`. Apply this before the ORS shortlist step.
- In `autoDispatch`, when the filtered list is empty but `radius !== Infinity` and the unfiltered list was not empty, return `widening_search` and skip the agency alert. Have `rankRiders` also return how many riders it filtered out, for example by attaching `ranked.outside = n`.
- Ordering inside the ring is unchanged.

- [ ] **Step 4: Run the new tests and confirm they pass**

Run: `cd backend && npx vitest run tests/integration/dispatch-reliability.test.js`
Expected: 7 passed.

- [ ] **Step 5: Update the existing dispatch tests and run them**

Run: `cd backend && npx vitest run tests/integration/rider-dispatch.test.js tests/integration/payment-dispatch-cash.test.js tests/integration/live-tracking.test.js`
Expected: all pass. A failure in a test that expects the far rider straight after the near one gets the `search_started_at` backdate in the shipment it creates. Change no assertions.

- [ ] **Step 6: Commit**

```bash
git add backend/models/Shipment.model.js backend/services/riderDispatch.service.js backend/tests/integration/dispatch-reliability.test.js backend/tests/integration/rider-dispatch.test.js
git commit -m "Search for riders in widening rings around the pickup"
```

---

### Task 3: Release accepted riders whose phone goes silent

**Files:**
- Modify: `backend/models/DeliveryAssignment.model.js` (add `stall_warned_at: { type: Date, default: null }`)
- Create: `backend/services/stalledRiderRelease.service.js`
- Modify: `backend/services/riderDispatch.service.js` (`rankRiders` `tried` filter; `expireDueOffers` calls the release; export a shared `unassignRider` taken from `cancel()`)
- Modify: `backend/services/liveTracking.service.js` (when a rider location update is saved, clear `stall_warned_at` on that rider's active accepted assignments)
- Test: `backend/tests/integration/dispatch-reliability.test.js` (add a `describe`)

**Interfaces:**
- Consumes: `autoDispatch(shipmentId, app)`, `notify` pattern, `withLock` from `utils/locks`.
- Produces:
  - `releaseStalledRiders(app?: object, now?: Date) -> Promise<{ warned: number, released: number }>` in `stalledRiderRelease.service.js`.
  - `unassignRider({ assignment, shipment, actorId: ObjectId|null, note: string, availability: 'online'|'offline' }) -> Promise<void>` in `riderDispatch.service.js`. It closes the assignment conditionally (`active: true`), clears `rider_id` / `rider_assigned_at`, pushes a shipment log, and sets the rider's availability when they have no other accepted delivery. `cancel()` is refactored to use it with `'online'`.
  - Released assignments get `status: 'cancelled'`, `reject_reason: 'unreachable'`. `rankRiders` excludes riders with `status in ['rejected','expired']` **or** `reject_reason: 'unreachable'` for that shipment.

- [ ] **Step 1: Write the failing tests**

```js
describe('Silent rider release', () => {
  const { releaseStalledRiders } = require('../../services/stalledRiderRelease.service')
  const min = (n) => new Date(Date.now() - n * 60_000)
  const accepted = async (riderUser, { acceptedAgo = 10, seenAgo = 10, status = 'assigned' } = {}) => {
    const s = await parcel({ status, rider_id: riderUser._id, rider_assigned_at: min(acceptedAgo) })
    const a = await DeliveryAssignment.create({ shipment_id: s._id, agency_id: firm._id, rider_id: riderUser._id, status: 'accepted', active: true,
      mode: 'auto', offered_at: min(acceptedAgo), responded_at: min(acceptedAgo), expires_at: min(acceptedAgo - 2) })
    await RiderProfile.updateOne({ user_id: riderUser._id }, { $set: { availability: 'busy', 'last_location.at': min(seenAgo) } })
    return { s, a }
  }

  it('warns first and does not release on the first pass', async () => {
    await setMode('on'); const { s, a } = await accepted(near)
    expect(await releaseStalledRiders()).toEqual({ warned: 1, released: 0 })
    expect((await DeliveryAssignment.findById(a._id)).stall_warned_at).toBeInstanceOf(Date)
    expect((await Shipment.findById(s._id)).rider_id.toString()).toBe(near._id.toString())
  })
  it('releases after the grace period and offers the next rider', async () => {
    await setMode('on'); const { s, a } = await accepted(near)
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    await Shipment.updateOne({ _id: s._id }, { $set: { 'dispatch.search_started_at': min(10) } })
    expect((await releaseStalledRiders()).released).toBe(1)
    const after = await DeliveryAssignment.findById(a._id)
    expect(after).toMatchObject({ status: 'cancelled', active: false, reject_reason: 'unreachable' })
    expect((await RiderProfile.findOne({ user_id: near._id })).availability).toBe('offline')
    const next = await DeliveryAssignment.findOne({ shipment_id: s._id, active: true })
    expect(next.rider_id.toString()).not.toBe(near._id.toString())
  })
  it('keeps the rider when a location fix arrived after the warning', async () => {
    await setMode('on'); const { a } = await accepted(near, { seenAgo: 1 })
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    expect((await releaseStalledRiders()).released).toBe(0)
  })
  it('never releases after pickup', async () => {
    await setMode('on'); const { a } = await accepted(near, { status: 'picked_up' })
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    expect(await releaseStalledRiders()).toEqual({ warned: 0, released: 0 })
  })
  it('leaves a just-accepted rider alone', async () => {
    await setMode('on'); await accepted(near, { acceptedAgo: 2, seenAgo: 10 })
    expect(await releaseStalledRiders()).toEqual({ warned: 0, released: 0 })
  })
  it('releases every delivery of a silent rider and sets them offline once', async () => {
    await setMode('on'); const one = await accepted(near); const two = await accepted(near)
    await DeliveryAssignment.updateMany({ _id: { $in: [one.a._id, two.a._id] } }, { $set: { stall_warned_at: min(4) } })
    expect((await releaseStalledRiders()).released).toBe(2)
    expect((await RiderProfile.findOne({ user_id: near._id })).availability).toBe('offline')
  })
  it('is a no-op when the agency cancelled the assignment in the meantime', async () => {
    await setMode('on'); const { a } = await accepted(near)
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4), active: false, status: 'cancelled' } })
    expect((await releaseStalledRiders()).released).toBe(0)
  })
  it('does not re-offer the same shipment to the released rider', async () => {
    await setMode('on'); const { s, a } = await accepted(near)
    await DeliveryAssignment.updateOne({ _id: a._id }, { $set: { stall_warned_at: min(4) } })
    await RiderProfile.updateOne({ user_id: far._id }, { $set: { status: 'inactive' } })
    await releaseStalledRiders()
    await RiderProfile.updateOne({ user_id: near._id }, { $set: { availability: 'online', 'last_location.at': new Date() } })
    await dispatch.autoDispatch(s._id)
    expect(await DeliveryAssignment.exists({ shipment_id: s._id, rider_id: near._id, active: true })).toBeNull()
  })
})
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `cd backend && npx vitest run tests/integration/dispatch-reliability.test.js -t "Silent rider"`
Expected: FAIL, "Cannot find module '../../services/stalledRiderRelease.service'".

- [ ] **Step 3: Implement `releaseStalledRiders` in `backend/services/stalledRiderRelease.service.js`, plus `unassignRider` and the `tried` filter in `riderDispatch.service.js`**

- Query active `accepted` assignments with `responded_at <= now - STALL` joined to shipments with status `pending`/`assigned` (do it in two queries: assignments first, then `Shipment.find({ _id: { $in }, status: { $in: ['pending','assigned'] } })`). Join rider profiles with `last_location.at` missing or `<= now - STALL`.
- No `stall_warned_at`: set it conditionally, then notify the rider ("Are you still on delivery {tracking_code}? Open the app so we know you're on your way, or it will go to another rider in 3 minutes.").
- `stall_warned_at <= now - GRACE`: call `unassignRider({ ..., actorId: null, note: 'Rider unreachable: delivery handed to another rider', availability: 'offline' })`. Notify the agency owner ("{rider} stopped responding; {tracking_code} was handed to another rider."), then call `autoDispatch(shipment._id, app)`.
- Wrap the whole pass in `withLock('worker:rider-stall-release', 50, …)`.
- Call `releaseStalledRiders(app)` from `expireDueOffers` before `sweepUndispatched`, and add `{ released }` to its result.
- In `liveTracking.service.js`, where a rider location is saved, run `DeliveryAssignment.updateMany({ rider_id, status: 'accepted', active: true, stall_warned_at: { $ne: null } }, { $set: { stall_warned_at: null } })`.

- [ ] **Step 4: Run the new tests and confirm they pass**

Run: `cd backend && npx vitest run tests/integration/dispatch-reliability.test.js`
Expected: 15 passed.

- [ ] **Step 5: Run the dispatch, tracking and earnings suites**

Run: `cd backend && npx vitest run tests/integration/rider-dispatch.test.js tests/integration/live-tracking.test.js tests/integration/rider-earnings.test.js tests/integration/payment-dispatch-cash.test.js`
Expected: all pass, including the existing agency-cancel tests now that `cancel()` uses `unassignRider`.

- [ ] **Step 6: Commit**

```bash
git add backend/models/DeliveryAssignment.model.js backend/services/stalledRiderRelease.service.js backend/services/riderDispatch.service.js backend/services/liveTracking.service.js backend/tests/integration/dispatch-reliability.test.js
git commit -m "Hand deliveries to another rider when the accepted rider goes silent before pickup"
```
