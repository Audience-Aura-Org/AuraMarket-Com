# Plain, ChatGPT-like look for the delivery screens

## Intent

The owner wants the delivery screens to feel simple, the way ChatGPT does: calm, mostly empty
space, nothing decorative. Today the screens mix several styles (glass cards, coloured boxes,
ALL-CAPS labels, gradients, shadows). Success is a delivery customer or agency staff member
seeing at a glance what matters and what to tap, and the four screens looking like one app.

## Scope

Four screens. Only how they look changes.

1. **Send a package** (customer booking): `web/app/delivery/page.js`
2. **New package** (agency booking for a walk-in customer): `web/app/logistics/packages/page.js`
3. **Deliveries dashboard** (logistics partner home): `web/app/logistics/dashboard/page.js`
4. **Track a delivery**: `web/app/delivery/track/page.js`, plus the parts it shows:
   `components/delivery/ArrivalCard.js` and `components/delivery/LiveRiderCard.js`

These screens appear in both the partner's own account and the manager workspace. Both get the new look.

## Goals

- One look across all four screens, built from shared parts.
- ChatGPT style:
  - plain page background in light and dark mode
  - one centred column, at most about 640 px wide (the dashboard can be wider, about 768 px)
  - no cards, shadows, gradients, glass blur or ALL-CAPS labels
  - thin lines separate the parts of a page
  - small grey labels in sentence case
  - one strong main button per screen
- Looks right on a phone first. Large tap targets, at least 44 px.

## Non-goals

- No change to behaviour, data, API calls or wording that carries meaning. Untouched:
  - prices, quotes and Mobile Money payment
  - address search
  - live rider and arrival time
  - polling and links
- Other logistics pages (manifests, pricing, riders, wallet and so on), rider pages and
  delivery history are not part of this round. They can adopt the shared parts later.
- No new global theme switch, and no change to `globals.css` beyond what the shared parts need.

## Anti-goals (failure even if it "works")

- Any booking, payment or tracking step that stops working, or a test that has to be loosened to pass.
- A screen that looks emptier but hides something people need: the price, the status, the
  tracking code, the PIN, or "Not paid yet".
- A half-done mix, with some old glass boxes left next to the new rows.

## Approaches considered

- **A. Shared plain parts, then restyle each screen with them.** Chosen by the owner.
  It is the only option that keeps the screens matching over time.
- B. Restyle each screen on its own. Faster to start, but the screens drift apart again.
- C. One global CSS switch that flattens everything. It would also restyle vendor, admin and
  chat pages, and the result looks half-done.

## The shared parts

A new file, `web/components/plain/` (one module, `index.js`), exports:

| Part | Look |
|---|---|
| `PlainPage` | Plain background, one centred column, comfortable side padding, room at the bottom for the phone nav. Prop `wide` for the dashboard. |
| `PlainHeader` | Optional back arrow (a plain icon, no box), title (about 20 px, semibold), optional grey subtitle, optional actions on the right. |
| `PlainSection` | Small grey label in sentence case above its content. Sections are separated by a thin line or space, never by a card. |
| `PlainRow` | A full-width row: optional leading dot or icon, main text, grey secondary text, optional value on the right, optional chevron. It is a link or a button when it has `href` or `onClick`. Rows in a list have thin lines between them. |
| `PrimaryButton` | Full width, 48 px tall, fully rounded. Inverted colours: black with white text in light mode, white with black text in dark mode. One per screen. It has loading and disabled states. |
| `QuietButton` | Text or light grey pill for secondary actions. |
| `Chip` | Rounded pill for choices (size, now or later, tabs). Selected chips use the inverted colours, the rest are light grey. |
| `StatusDot` / `StatusText` | Status is shown as a small coloured dot with plain words. Colour appears only in these dots and in errors. |
| `Notice` | A one-line message. A red tint for errors, a light grey tint for info. No borders. |

The parts use the existing CSS variables (`--bg-primary`, `--bg-secondary`, `--text-primary`,
`--text-secondary`, `--glass-border` for lines) and the existing type scale (`text-fs-*`).
Dark mode works through those variables.

## Screen by screen

**Send a package**
- The map preview stays at the top.
- Below it, in order:
  1. a From/To block (two rows with a dotted line between them and the swap button)
  2. a Contacts section
  3. a Package section with size chips and now/later chips
  4. More options, which stays collapsed
  5. a Courier section: one row per courier with time and price, and a radio dot on the selected one
  6. Pay with Mobile Money
- A sticky main button at the bottom reads "Book · {price}".
- The success, approve-on-phone and timed-out views become centred text with a main button and a quiet button.

**New package**
- The 4-step flow stays.
- Each step is a section, no longer a card. A finished step collapses into one row with its summary and "Edit". A step not reached yet is a grey row.
- The step numbers become small grey numbers, not filled circles.
- "Continue" and the final action use the main button.
- The share link, WhatsApp share and rider assignment after creation keep the same actions, restyled as rows and quiet buttons.

**Deliveries dashboard**
- Header: greeting as the subtitle, "Deliveries" as the title, refresh as an icon, and "New package" as a small inverted pill.
- Numbers: To pick up, On the road and Delivered become one row of plain numbers with grey labels. Tapping one still filters the list. Wallet is a row underneath showing the balance and the amount earned.
- Quick links: plain text links with icons in one scrolling line.
- List: tabs as chips, then search, then the shipments as `PlainRow`s:
  - status dot
  - destination
  - "From X · what"
  - price on the right
  - status words, plus "Needs a rider" or "Not paid yet" as grey text, coloured only where it is a warning
- Loading skeletons, the empty state and paging keep their behaviour with the plain look.

**Track a delivery**
- Header with back arrow and title. The code input and the Track button sit on one line under it.
- With no shipment yet: centred text and the codes tracked on this device as chips.
- With a shipment, from top to bottom:
  1. arrival time: `ArrivalCard` restyled as large text with no box, and a small "Live" or "Estimate" word
  2. status line: the status in words with a dot, "updated …", the tracking code with copy, and share
  3. the steps progress as a thin line of dots
  4. the Pickup PIN in a light tinted block, kept because it must stand out
  5. extra stops as rows
  6. live rider (`LiveRiderCard` restyled the same way)
  7. Price, Carrier and Payment as three rows, no longer three boxes
  8. addresses, history and proof of delivery as sections with rows

## Constraints

- Next.js and Tailwind, as used today. No new dependencies.
- Accessible names and roles that the tests use stay the same: tabs, `aria-pressed`, labels
  such as "Tracking code", "Swap pickup and delivery", "Refresh", "Back to deliveries" and so on.
- The existing tests must keep passing unchanged, except for assertions that test a CSS class name only.

## Builder's calls (stated, not decided by the owner)

- The main button is black on white (white on black in dark mode), like ChatGPT, not the
  brand green. Green stays only for "live" and success dots. The owner can flip this to brand green.
- The column widths of about 640 px and about 768 px, and the exact sizes and spacing, are tuned while building.
- The parts live in `components/plain/` and get a small test file of their own.
