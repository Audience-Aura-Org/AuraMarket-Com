# Plain Delivery Screens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Send a package, New package, the Deliveries dashboard and Track a delivery one plain, ChatGPT-like look, built from shared parts, with no change in behaviour.

**Architecture:** One new module, `web/components/plain/index.js`, holds small presentational parts. Each screen keeps its state and logic and swaps its markup to those parts. The parts use only the existing CSS variables and `text-fs-*` sizes.

**Tech Stack:** Next.js (app router, client components), Tailwind, lucide-react, Vitest with Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-28-plain-delivery-screens-design.md`

## Global Constraints

- **Only the look changes.** Untouched:
  - API calls, state, polling, links and payment
  - address search (`AddressRow`, `AddressSheet`)
  - live rider and arrival data
- **Banned on the four screens:** cards, `shadow-*`, gradients, `backdrop-blur`, `uppercase` labels.
- **Column width:** at most `max-w-[640px]`. The dashboard uses `max-w-3xl`.
- **Main button:** inverted colours (`bg-[var(--text-primary)] text-[var(--bg-primary)]`), 48 px tall, fully rounded. One per screen.
- **Colour:** only on status dots, warnings, errors and the Pickup PIN block.
- **Tap targets:** at least 44 px.
- **Accessible names and roles stay the same,** including:
  - "Tracking code", "Back to deliveries", "Swap pickup and delivery", "Refresh", "Search by tracking code", "Type"
  - "Share this tracking page", "Copy tracking code"
  - `role="tab"`/`aria-selected`, `aria-pressed`, `role="radio"`/`aria-checked`
- **No new dependencies.** No edits to `globals.css`.
- **Commits:** by path only (`git commit -- <paths>`). The branch holds the owner's unrelated finance work, which must not be staged.

## Review Focus

1. **Dark mode:** every part must read correctly with the dark variables. In particular, the inverted button must not turn white-on-white. Pinned by the `PrimaryButton` test, which checks it uses the variables and not fixed colours.
2. **Long names and addresses on a narrow phone (320 px):** rows must truncate and never push the price or chevron off-screen. Pinned by the `PlainRow` test (`min-w-0` and `truncate` on the main text, `shrink-0` on the value).
3. **Booking with an empty quote list or a quote error:** the Book button and the error text must still show. Pinned in the Task 2 smoke test.
4. **Dashboard with zero shipments and a failed wallet call:** the empty state shows, and the wallet row shows `0 XAF` without crashing. Pinned in the Task 4 smoke test.
5. **Track a delivery when the shipment is redacted (opened from a link, not signed in):** price, carrier and payment rows render without the carrier name and don't crash. Pinned in the Task 5 smoke test.

---

### Task 1: Shared plain parts

**Files:**
- Create: `web/components/plain/index.js`
- Test: `web/components/plain/plain.test.js`

**Interfaces:**
- Produces (all named exports):
  - `PlainPage({ wide?: boolean, className?, children })`: a `div` with a plain `bg-[var(--bg-primary)]` background and bottom padding `pb-[max(6rem,env(safe-area-inset-bottom))] lg:pb-10`. Inner column `mx-auto w-full px-4 pt-4 md:pt-8`, `max-w-[640px]`, or `max-w-3xl` when `wide`.
  - `PlainHeader({ title, subtitle?, backHref?, backLabel?, actions? })`: renders an `h1` (`text-fs-20 font-semibold`). The back link is a bare icon link with `aria-label={backLabel}`, at least 44 px.
  - `PlainSection({ label?, labelId?, action?, children, className? })`: a `section` with a grey `text-fs-12 font-medium` label (an `h2` with `id={labelId}`) and `aria-labelledby` when there is a label. Sections are separated by `border-t border-[var(--glass-border)] pt-4 mt-4` (the first one has no line).
  - `PlainList({ children, label? })`: a `ul` whose items are separated by `divide-y divide-[var(--glass-border)]`.
  - `PlainRow({ href?, onClick?, leading?, title, sub?, value?, chevron?, children?, ...aria })`: a `li` containing a `Link` (with `href`), a `button` (with `onClick`) or a `div`. Main text `min-w-0 flex-1 truncate`, value `shrink-0 tabular-nums`, `min-h-11`. Passes `aria-*`/`role` props to the interactive element.
  - `PrimaryButton({ children, loading?, disabled?, type='button', onClick?, href?, className? })`: when `loading`, shows a `Loader2` spinner and sets `aria-busy="true"`.
  - `QuietButton({ children, onClick?, href?, ...rest })`: a light grey pill, `bg-[var(--bg-secondary)]`, `min-h-11`.
  - `Chip({ selected, children, role?, onClick, ...rest })`: selected uses the inverted colours, otherwise `bg-[var(--bg-secondary)] text-[var(--text-secondary)]`. Sets `aria-checked` when `role="radio"`, `aria-selected` when `role="tab"`, and `aria-pressed` otherwise.
  - `StatusDot({ tone })` with `tone` one of `'amber'|'blue'|'green'|'red'|'gray'`. Exported `DOT_TONE` map, the same values as today's dashboard `DOT`.
  - `Notice({ tone='info'|'error', children })`: `role="alert"` when `error`. No border.

- [ ] **Step 1: Write the failing tests** in `plain.test.js`:
  - `PrimaryButton uses theme variables and shows busy state`: render `<PrimaryButton loading>Book</PrimaryButton>`. Expect `getByRole('button',{name:/Book/})` to have `aria-busy="true"`, and its `className` to contain `bg-[var(--text-primary)]` and to not match `/bg-(black|white)\b/`.
  - `PlainRow keeps the value visible next to long text`: render it with `title={'x'.repeat(200)}` and `value="1,500 XAF"` inside a `PlainList`. The title element has classes `truncate` and `min-w-0`, and the value element has `shrink-0`.
  - `PlainRow with href renders a link, with onClick a button`: check both roles exist.
  - `Chip sets the right state attribute per role`: `role="tab" selected` gives `aria-selected="true"`, `role="radio"` gives `aria-checked="false"`, and no role gives `aria-pressed`.
  - `PlainSection labels itself`: `getByRole('region',{name:'Courier'})` exists for `<PlainSection label="Courier" labelId="c">`.
  - `Notice error is an alert`.
  - `no part uses banned decoration`: render every part together. The container's HTML must not match `/shadow-|gradient|backdrop-blur|uppercase/`.
- [ ] **Step 2: Run** `cd web && npx vitest run components/plain`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** the parts in `web/components/plain/index.js` with the interfaces above. Use `"use client"` and import `Link` from `next/link` and `Loader2` from lucide-react.
- [ ] **Step 4: Run** `cd web && npx vitest run components/plain`. Expected: PASS.
- [ ] **Step 5: Commit** with `git add -- web/components/plain && git commit -m "Plain building blocks for the delivery screens" -- web/components/plain`.

### Task 2: Send a package (customer booking)

**Files:**
- Modify: `web/app/delivery/page.js` (markup only, roughly the render section from `const errorNote` down)
- Test: `web/app/delivery/page.test.js` (new smoke test)

**Interfaces:**
- Consumes: Task 1's `PlainPage, PlainHeader, PlainSection, PlainList, PlainRow, PrimaryButton, QuietButton, Chip, Notice`.

- [ ] **Step 1: Write the failing smoke test** `page.test.js`.
  - Mock: `@/services/api` (`get` resolves `{data:{success:true,data:[]}}`, `post` resolves `{data:{success:true,data:{coverage:false,quotes:[],reason:'No courier covers this trip yet.'}}}`), `@/hooks/useAuth` (a user with no addresses), `next/navigation` (`useRouter`, `useSearchParams`), and the map component the page imports (to a stub `div`).
  - Test `renders the trip, package and book button in the plain style`:
    - expect `getByRole('button',{name:'Swap pickup and delivery'})`
    - expect a button matching `/Book/`
    - expect the container's HTML not to match `/shadow-|gradient|backdrop-blur|uppercase/`
  - The mock names come from the page's own imports. Read the top of `page.js` for them.
- [ ] **Step 2: Run** `cd web && npx vitest run app/delivery/page.test.js`. Expected: FAIL on the banned-decoration assertion.
- [ ] **Step 3: Restyle the screen.** The order and copy follow the spec's "Send a package" section:
  - the map stays on top
  - the From/To block is a `PlainList` of two `PlainRow`s with the swap button
  - Contacts, Package (chips), More options (collapsed), Courier (a `PlainList` of radio rows: `role="radio"`, `aria-checked`, time as `sub`, price as `value`) and Payment are each a `PlainSection`
  - the sticky bottom bar holds `PrimaryButton` "Book · {price}" (just "Book" without a quote), keeping `onClick={handleBook}`, `loading`, and `disabled={loading}`
  - `errorNote` becomes `<Notice tone="error">`
  - the step-5 views are centred text with `PrimaryButton` "Track" and a `QuietButton` for the second action
  - all handlers stay exactly as they are
- [ ] **Step 4: Run** `cd web && npx vitest run app/delivery`. Expected: PASS.
- [ ] **Step 5: Commit** with `git add -- web/app/delivery/page.js web/app/delivery/page.test.js && git commit -m "Send a package: plain look" -- web/app/delivery/page.js web/app/delivery/page.test.js`.

### Task 3: New package (agency booking)

**Files:**
- Modify: `web/app/logistics/packages/page.js`
- Test: `web/app/logistics/packages/page.test.js` (new)

**Interfaces:**
- Consumes: Task 1's parts. `AddressRow`, `AssignRiderPanel` and `FIELD`/`LABEL` from `@/lib/formStyles` stay.

- [ ] **Step 1: Write the failing smoke test.**
  - Mock `@/services/api`, `@/lib/featureFlags` (`useFeatureFlag` returns `false`) and `react-hot-toast`.
  - Test `shows step 1 open and later steps as rows`:
    - `getByRole('region',{name:/Sender & pickup/})` exists
    - `getByRole('button',{name:'Recipient & delivery'})` is disabled
    - `getByRole('button',{name:'Continue'})` exists
    - no banned decoration in the HTML
- [ ] **Step 2: Run** `cd web && npx vitest run app/logistics/packages`. Expected: FAIL (banned decoration: `CARD`, `bg-[var(--accent)]` step circles).
- [ ] **Step 3: Restyle the screen.**
  - Header: `PlainHeader title="New package"`.
  - `Step` open: a `PlainSection` with `label` = "{n}. {title}" (`labelId` = `step-${n}`), its children, and `PrimaryButton` "Continue".
  - `Step` done: a `PlainRow` button with `aria-label={`Edit ${title}`}`, a grey check, the summary as `sub`, and "Edit" as `value`.
  - `Step` not reached: a disabled grey row with `aria-label={title}`.
  - Remove `CARD` and `StepTitle`.
  - After creation: the share link, copy and WhatsApp become `PlainRow`s and `QuietButton`s, and `AssignRiderPanel` sits in a `PlainSection`.
- [ ] **Step 4: Run** `cd web && npx vitest run app/logistics`. Expected: PASS.
- [ ] **Step 5: Commit** both paths with `git commit -- <paths>`.

### Task 4: Deliveries dashboard

**Files:**
- Modify: `web/app/logistics/dashboard/page.js`
- Test: `web/app/logistics/dashboard/page.test.js` (new)

**Interfaces:**
- Consumes: Task 1's parts, including `StatusDot` (replaces the local `DOT`). `statusInfo`, `shipmentRow` and `DASHBOARD_TABS` from `@/lib/shipmentView` stay.

- [ ] **Step 1: Write the failing tests.**
  - Mock `@/hooks/useAuth` (a `{role:'logistics', name:'Ada Obi'}` user), `@/hooks/useWalletBalance` (`displayedBalance: 0`) and `next/navigation`.
  - Mock `@/services/api` `get` by URL:
    - `/logistics/shipments/firm`: `{data:{success:true,data:{shipments:[]},total:0,pages:1,meta:{counts:{pending:2,active:1,delivered:5}}}}`
    - `/wallet`: rejects
    - `/subscriptions/me`: `{data:{success:true,data:{subscribed:true}}}`
  - Test `empty list and failed wallet still render`:
    - `findByText('Nothing here right now')`
    - the text `0 XAF` is present
    - `getByRole('button',{name:/To pick up/})` has `aria-pressed`
  - Test `tapping a number filters the list`: click "On the road". It gets `aria-pressed="true"`, and the matching tab has `aria-selected="true"`.
  - Test `no banned decoration`.
- [ ] **Step 2: Run** `cd web && npx vitest run app/logistics/dashboard`. Expected: FAIL (`shadow-sm` is present).
- [ ] **Step 3: Restyle the screen** as in the spec's dashboard section.
  - **Header:** `PlainHeader` with the greeting as `subtitle`, a refresh icon button (`aria-label="Refresh"`) and a "New package" inverted pill.
  - **Numbers:** a `grid-cols-3` row of `Stat` buttons (a big number with a grey label and `StatusDot`, no card, keeping `aria-pressed`).
  - **Wallet:** a `PlainRow` with `href="/logistics/wallet"`, balance as `value`, "{earned} earned" as `sub`.
  - **Quick links:** plain text links.
  - **List:**
    - tabs use `Chip role="tab"` and search keeps its label
    - each shipment is a `PlainRow` linking to the same URL as now
    - status words are coloured text. "Needs a rider" is amber and "Not paid yet" is grey.
  - Paging uses `QuietButton`s. The polling and visibility logic stay as they are.
- [ ] **Step 4: Run** `cd web && npx vitest run app/logistics/dashboard`. Expected: PASS.
- [ ] **Step 5: Commit** both paths with `git commit -- <paths>`.

### Task 5: Track a delivery

**Files:**
- Modify: `web/app/delivery/track/page.js`, `web/components/delivery/ArrivalCard.js`, `web/components/delivery/LiveRiderCard.js`
- Test: `web/app/delivery/track/page.test.js` (new). The existing `web/components/delivery/ArrivalCard.test.js` must pass unchanged.

**Interfaces:**
- Consumes: Task 1's parts. `ArrivalCard` keeps its props `{ arrival }` and all its visible text. `LiveRiderCard` keeps its props `{ token, code, destination, onArrival }`.

- [ ] **Step 1: Write the failing smoke test.**
  - Mock `next/navigation` (`useSearchParams` returns `code=AURA-TEST1`), `@/services/api` and `LiveRiderCard` (to a stub).
  - The `api.get` for `/p2p/track/AURA-TEST1` resolves a redacted shipment: `{tracking_code:'AURA-TEST1', status:'in_transit', price:1500, payment_status:'pending', redacted:true, createdAt:new Date().toISOString(), shipment_logs:[], arrival:{basis:'route',status:'in_transit',at:new Date(Date.now()+600000).toISOString(),minutes:10,late:false,updated_at:new Date().toISOString()}}` with no `logistics_id`.
  - Test `redacted shipment shows code, price and payment as rows`:
    - `findByRole('button',{name:'Copy tracking code'})`
    - the text `1,500 XAF` is present
    - `getByText('Carrier')` exists
    - no banned decoration in the HTML
  - Test `empty state lists codes tracked on this device`: no code param, localStorage holds the recent key with `['AURA-OLD1']`, and a button `AURA-OLD1` exists. Read `RECENT_KEY` from the page.
- [ ] **Step 2: Run** `cd web && npx vitest run app/delivery/track components/delivery`. Expected: the page test FAILS, the `ArrivalCard` tests pass.
- [ ] **Step 3: Restyle the screen** as in the spec's "Track a delivery" section.
  - **Header and search:**
    - `PlainHeader` with `backHref="/delivery"` and `backLabel="Back to deliveries"`
    - one line: the code input (`aria-label="Tracking code"`, input without border, `bg-[var(--bg-secondary)]`, fully rounded) and a "Track" submit button with inverted colours
  - **`ArrivalCard`:** no box. Big time text, a small "Live"/"Estimate" word, the same strings.
  - **Status line:** a `StatusDot` with the label, "updated …", and the code with copy and share icon buttons (same aria names).
  - **`StatusStepper`:** a thin line of dots with no uppercase labels.
  - **Pickup PIN:** keeps its light emerald tint.
  - **Extra stops:** `PlainRow`s.
  - **`LiveRiderCard`:** no card border or shadow. The map keeps its rounded corners.
  - **Price, Carrier and Payment:** a `PlainList` of three rows (label as `title`, value on the right, "—" when the carrier is missing).
  - **Addresses, history and proof of delivery:** each a `PlainSection` with plain labels.
- [ ] **Step 4: Run** `cd web && npx vitest run app/delivery components/delivery`. Expected: PASS, including the unchanged `ArrivalCard.test.js`.
- [ ] **Step 5: Commit** the four paths with `git commit -- <paths>`.

### Task 6: Whole-suite check

- [ ] **Step 1: Run** `cd web && npx vitest run`. Expected: everything passes (319 tests before this work, plus the new ones).
- [ ] **Step 2: Run** `cd web && npx esbuild --loader:.js=jsx --log-level=error app/delivery/page.js app/delivery/track/page.js app/logistics/dashboard/page.js app/logistics/packages/page.js components/plain/index.js components/delivery/ArrivalCard.js components/delivery/LiveRiderCard.js > /dev/null`. Expected: no output.
- [ ] **Step 3: Grep check.** Run `grep -nE "shadow-|gradient|backdrop-blur|uppercase" web/app/delivery/page.js web/app/delivery/track/page.js web/app/logistics/dashboard/page.js web/app/logistics/packages/page.js web/components/delivery/ArrivalCard.js web/components/delivery/LiveRiderCard.js web/components/plain/index.js`. Expected: no matches.
