---
name: "F2M, The Harvest Journal (light and dark)"
description: "A warm cream page with warm white cards, Newsreader serif headlines, Hanken Grotesk for everything else, deep forest green as the tint and gold as the accent. Dark mode is the same journal at night. Decision D-061, which brings back the D-048 look and supersedes D-060 (Apple-style)."
decision: D-061
supersedes: D-060
---

# Design System: F2M, The Harvest Journal (D-061)

The owner judged the D-060 Apple-style restyle (system font, grey grouped page, glass bars) worse than what it replaced. D-061 restores the Harvest Journal look and keeps what D-060 built underneath: the token names, the component set, the screens, dark mode and the contrast test. Token values live in `src/index.css`; `src/lib/tokens.test.ts` measures every pair.

## The look

- **Ground and cards:** cream page, warm white cards with a hairline edge, 20px corners and a soft warm shadow. Dark: forest black with raised green cards and no shadows.
- **Type:** Newsreader (serif, weight 500) for page titles, section titles and the headline sizes (`.headline`, `text-large-title`, `text-title1`, `text-title2`). Hanken Grotesk for everything else. Both are self-hosted in `public/fonts` with metric-matched fallbacks, and cover the Ghanaian letters. The xLarge step for farmers and drivers is unchanged.
- **Accent:** one gold italic phrase in a hero headline (`<em>` inside `.headline`), the gold rosette seal, and gold ordinals. Gold is never a button.
- **Bars:** solid, with a hairline once content passes under them. No blur or translucency anywhere.
- **Wordmark:** the rosette seal and "FARM TO MARKET" in spaced bold capitals.

## Colour

| Token | Light | Dark |
|---|---|---|
| `--bg-grouped` | `#efe9df` | `#0f1712` |
| `--bg-cell` | `#fbf8f3` | `#17221b` |
| `--bg-cell-nested` | `#f3eee5` | `#1f2c23` |
| `--label` | `#14231b` | `#f2eee4` |
| `--label-secondary` | `#56625a` | `#a9b4a9` |
| `--label-secondary-strong` | `#3d4a41` | `#c5cec4` |
| `--separator` | `#d9d3c6` | `#2c3a31` |
| `--border-control` | `#7b8076` | `#7f8d83` |
| `--tint` | `#0f6d3a` | `#6ccf96` |
| `--tint-fill` | `#147f44` | `#157f45` |
| `--tint-strong` | `#0c5a2f` | `#7bd9a3` |
| `--tint-wash` | `#dcebd9` | `#1d3627` |
| `--accent` | `#d97a1f` | `#e8953f` |
| `--accent-large` | `#a85b0d` | `#eda153` |
| `--accent-text` | `#85480a` | `#f0a65a` |
| `--red` | `#962c21` | `#ff9285` |
| `--red-fill` | `#b53527` | `#c9402f` |
| `--orange` | `#85480a` | `#f0a65a` |
| `--blue` | `#1a4fb5` | `#93b8ff` |
| `--indigo` | `#5f34b0` | `#c1a9f7` |
| `--green` | `#0f6d3a` | `#7bd9a3` |

Use `--tint` for links and green text, `--tint-fill` under white button text, and `--tint-strong` on washes, fills and bars.

## Light, dark, automatic

- Automatic follows the phone. "Light" or "Dark" sets `html[data-theme]` (`lib/theme.ts`), saved on the device and applied by the inline script in `index.html` before the first paint.
- The choice is in the account sheet (Appearance) and as a sun or moon button on the landing, sign-in and public pages.
- The two dark blocks in `index.css` are identical; the test keeps them so.
- Outdoor contrast still works in both modes. QR codes, photos, the handset and the USSD card are never inverted.

## App chrome

- **Desk (1024px up):** a top header with the seal and wordmark, the sections in a pill in the middle, search (buyers), notifications and the account button. A detail page shows its back link above the title.
- **Phones and tablets:** a header with back or the seal, and a bottom tab bar docked to the edge, the current tab marked by a green wash behind its icon.

## Sections kept from D-060

Everything below still describes the components, page patterns, words and accessibility floors. Where it names Apple colours, the system font, glass, a sidebar or a floating tab bar, this top section wins.

## Space and layout

- **Grid.** A 4px base: 4, 8, 12, 16, 20, 24, 32, 40, 48. Tailwind's `--spacing: 0.25rem` already matches it.
- **Gutters.**
  - 16px under 640px, 20px from 640px to 1023px, and 32px in the desk content column.
  - Always `max(var(--gutter), env(safe-area-inset-left))`, and the same on the right.
  - `viewport-fit=cover` and `interactive-widget=resizes-content` stay.
- **Rhythm.**
  - 12px between a row's leading icon and its text, and between stacked buttons.
  - 32px between grouped sections.
  - 8px from a section header to its group, and from a group to its footer.
  - Around the large title: 8px above and 16px below.
  - At least 12px between filled or bordered controls.
- **Widths.**
  - `--measure: 672px` for the deal page, forms, contract and demand detail, and the QR record.
  - The market grid goes up to 1400px.
  - The public text column is 980px.
- **Breakpoints.**
  - Phone: below 640px.
  - Tablet: 640–1023px. Phone chrome, with wider gutters and 2-column grids.
  - Desk: 1024px and up. Sidebar, toolbar, multi-column grids.
- **Phones first.** 360×780 is the baseline. The D-048 audit rules stay:
  - lead with the task;
  - no tables below 640px (they become grouped rows);
  - no scroll boxes inside the page;
  - `navigator.share` to hand links to the phone;
  - the right keyboards;
  - each page's own code under about 20 KB gzip.

## Icons

- Keep `Glyph` and its API. Add a `strokeWidth` prop and an optional `filled` prop.
- Redraw `GLYPH_PATHS` on a 24px grid with a 1.75px stroke, round caps and round joins. Use 2px beside 600-weight text.
- Size icons in `em`: 1.1em in rows, 1.25em in bars, 24px in the tab bar.
- Add filled variants of the six tab icons (home, basket, list, document, chart, route). Paths may be vendored from Lucide (ISC). Do not add an icon package.
- Selected tabs use the filled variant; everything else is outline.
- Every icon-only control has an `aria-label`. Tabs always show their word.
- Keep `CropMark` and `VehicleMark`. Remove `Rosette` and the engraved ornaments.
- `F2MSeal` becomes `AppIcon`: the mark in white on `--tint-fill`, inside a squircle tile with a radius of 22% of its size.
  - It appears only on the landing nav, Login, the desk sidebar and the QR record footer.
  - **Never in a phone nav bar.**
- No emoji, no icon fonts, no SF Symbols.

## Motion

| Token | Value | Use |
| --- | --- | --- |
| `--dur-fast` | 100ms | Press colour and scale, hover. It is also Tailwind's `--default-transition-duration`. |
| `--dur-base` | 240ms | Menus, popovers, crossfades, tab switches, toast exit, scrim |
| `--dur-highlight` | 300ms | A row highlight fading out after release |
| `--dur-slow` | 450ms | Segmented thumb, switch thumb, tab lens, toast entrance (`--spring-snappy`) |
| `--dur-sheet` | 500ms | Sheet rise, drill-in push (`--ease-sheet`) |
| `--dur-spring-smooth` | 680ms | `--spring-smooth`: the success tick, anything travelling far |

- The springs sit inside `@supports (transition-timing-function: linear(0, 1))`, with `--ease-out` as the fallback. Animate only `transform` and `opacity`. Every transition can be interrupted, and nothing waits on an animation before accepting a tap.
- **Press feedback.**
  - Filled, tinted and gray buttons swap to their pressed colour and `scale(0.97)` under `motion-safe`.
  - Plain buttons and links drop to 50% opacity.
  - Rows show `--highlight` instantly (`active:duration-0`) and fade it out over 300ms. There is no ripple, and `-webkit-tap-highlight-color` is transparent.
- **Navigation.**
  - Switching tabs is a crossfade over `--dur-base`.
  - A drill-in (`viewTransition`) moves the new page from translateX(24px) to 0 and fades it in over `--dur-sheet` with `--ease-sheet`; Back reverses it.
  - The direction comes from `document.documentElement.dataset.nav = 'push' | 'pop'`, set by `lib/nav.ts` before navigating.
  - `vt-header`, `vt-tabbar` and `vt-page` are the only `view-transition-name`s.
- **Sheets.**
  - Phones: rise from the bottom over `--dur-sheet` with `--ease-sheet`, and dismiss downward in 250ms (the panel stays mounted for those 250ms).
  - Desk: form sheets scale from 0.96 and fade in.
  - The scrim fades over `--dur-base`.
- **The large title** gives way to the inline bar title by crossfade (150ms), never by scaling.
- **Live.**
  - The `.ember` pulse dot appears only on states that are moving now, in the state's hue.
  - The current timeline step breathes a halo at 20% of its hue.
  - Skeletons pulse opacity from 0.55 to 1 over 1.6s. There is no gradient shimmer.
- **Kept from D-048:**
  - the drawn tick on success sheets;
  - amounts counting up only when they change while open;
  - lot tiles rising once (6px, at most 6, 35ms apart);
  - photo fade-in;
  - the grade landing, now a 0.9→1 scale plus fade on `--spring-snappy` with no rotation.
- **Reduced motion.** One `prefers-reduced-motion: reduce` block turns every slide, scale, push and spring into a 150ms opacity fade and stops every loop. State changes still show, in words.
- **Haptics.** `lib/haptics.ts` is unchanged: success and error on Android only, and never on taps, scrolling or typing.

## Components (`src/components/ui.tsx`, `list.tsx`, `Sheets.tsx` and friends)

Component APIs stay frozen: the primitive is the skin, and the page is the layout. New primitives are added beside the old ones.

### Buttons

All buttons are capsules. Labels are sentence-case verbs ("Place a bid", "Accept and hold GHS 900").

**One filled button per screen**, and at most two prominent ones.

| Class | Style | Spec |
| --- | --- | --- |
| `btnCls` | Filled | Background `--tint-fill`, text `--on-tint` Headline (17/600; 19 at xl). Min height 44px, padding-inline 20px. Hover `--tint-fill-hover`; pressed `--tint-pressed` + scale .97. No shadow. Remove `lg:min-h-0`. |
| `btnLargeCls` (new) | Filled, large | `btnCls` + `min-h-[50px] w-full px-6`. Full-width actions on phones, in sheets and on status cards. |
| `btnTintedCls` (new) | Tinted | Background `--tint-wash`, text `--tint-strong` (5.48), 17/600, 44px. Pressed `--tint-wash-pressed` (5.02). The secondary emphasis: "Answer", "Message", "Add photo". |
| `btnGhostCls` (restyled) and `btnGrayCls` (new alias) | Gray | Background `--fill`, text `--label`, 17/600, 44px. Pressed `--fill-strong`. For "Not yet", "Cancel", "Retry" and other neutral second actions. |
| `quietBtnCls`, standalone `textLinkCls` | Plain | Text `--tint` (or `--tint-strong` on bars), 17/400 (600 for a trailing "Done"). No background. 44px target. Pressed opacity .5. |
| `destructiveTextCls` (new) | Destructive, plain | Text `--red` on no background or on `--fill` (5.44 / 4.89). Used in menus, action sheets and "Log out". |
| `btnDangerCls` | Destructive, filled | Background `--red`, white text (6.25); pressed `--red-pressed`. Only as the confirm button inside `ConfirmSheet tone="danger"`. |
| `pillCls` / `pillSolidCls` | Small gray / small filled | Subhead 15/600. 44px on touch; 34px visual with `hitAreaCls` under `pointer: fine` at `lg`. |
| `iconBtnCls` | Plain icon | 44×44 target. 22px glyph in `--label` (bars) or `--tint` (content). Pressed: a `--highlight` circle. `aria-label` required. |
| `closeBtnCls` (new; `plateBtnCls` kept as an alias until unused) | Close | A 30px `--fill` circle holding a 12px ✕ in `--label-secondary-strong` (5.90), inside a 44px target, with `aria-label` "Close". |
| `backLinkCls` | Back | A 22px chevron (2px stroke) plus the parent's short name. Colour `--tint` in content and `--tint-strong` in a bar. 17/400. 44px target. `aria-label` "Back to Contracts". No uppercase. |

- **Busy.** `BusyLabel` keeps the button's width, shows `Spinner` and swaps to a present-progressive label ("Sending offer…"), with `aria-busy`. A busy button never fades.
- **Disabled.** 40% opacity (exempt from contrast). When something is missing, prefer an enabled button that explains what is missing after the tap.
- **Inline links** in running text keep an underline: `decoration-current/35`, 1px, offset .2em, solid on hover and focus (WCAG 1.4.1). A standalone link row uses a trailing chevron instead.

### Inset grouped lists (new, in `components/list.tsx`)

`ListSection`, `ListRow`, `ListLinkRow`, `ListValueRow`, `SectionHeader` and `SectionFooter`. This is the Settings / Wallet / Health pattern, and the main building block of almost every page.

- **Section.**
  - `--bg-cell`, `--radius-group`, inside the page gutters.
  - The header is Footnote 13/18 in `--label-secondary`, sentence case, 16px in from the group edge and 8px above it.
  - The optional footer is the same style, 8px below. Sections sit 32px apart.
- **Row.**
  - Minimum height 52px on touch (56px at xl) and 44px under `pointer: fine` at `lg`. Padding 12px vertical, 16px horizontal.
  - Optional leading 30×30 icon tile: `--radius-tile`, crop wash or `--fill`, 18px glyph, 12px gap.
  - Title: Body (17/400) in `--label`, or Headline (17/600) when the row is a record such as a lot or a sale.
  - Subtitle: Subhead (15/20) in `--label-secondary`.
  - Trailing value: Body in `--label-secondary`, or 17/600 `.serial` `--label` for money.
  - Trailing accessory, one of:
    - a chevron (14px, 2px stroke, `--label-tertiary`) to drill in;
    - a `--tint` checkmark when picked;
    - a `Switch`;
    - a `StateBadge`.
- **Separators.** 1px `--separator`, starting at the text's leading edge (16px, or 58px when there is an icon tile) and running to the trailing edge. The last row has none. Never use 0.5px: half-pixel lines vanish on 1.5x budget screens in sun.
- **Press.** `transition-colors duration-[var(--dur-highlight)] active:duration-0 active:bg-[var(--highlight)]`. The whole row is one link or button.
- **Large text.** A label–value row wraps (`flex-wrap`, value under the label, left-aligned). Long references may be truncated in the middle; prices and names never are.
- **No swipe actions.** What a swipe would carry stays in a visible button or the row's ⋯ menu.
- `rowLinkCls` becomes the press highlight above. `choiceCls`, `rowOnCls` and `rowOffCls` become plain rows with a trailing `--tint` check when on. There is no wash and no size change.

### Card

- `Card` keeps its API. Its `title` renders as a **prominent section header outside the group** (the Health "Highlights" pattern): Title 2 in `--label`, aligned with the group edge, 8px above it.
- `actions` sit on the header's trailing edge as plain tint buttons ("See all").
- Text after " — " in the title becomes a Footnote line in `--label-secondary` under the header.
- The body is `.certificate` (redefined): `--bg-cell`, `--radius-group`, padding 16px (20px from 640px), with no border, no shadow and no `rule-double`.
- Media cards add `.tile` for `--shadow-card`.

### Lot tile

- `--bg-cell`, `--radius-group`, `.tile`, `overflow: hidden`.
- A 4:3 photo at the top, `object-fit: cover`, on a `--fill-strong` placeholder, with `srcset` (AVIF/WebP) and `loading="lazy"` below the fold.
- Labels over the photo ("Ready now", the channel) are 12/600 white capsules on rgba(0,0,0,.6) (5.74), 8px in from the bottom-left.
- Body with 16px padding:
  - Headline: "500 kg maize".
  - Subhead `--label-secondary`: place and distance.
  - Title 3 `.serial` `--label`: the price, with the unit in Subhead secondary ("GHS 410 / 50 kg bag").
  - `GradeBadge` trailing the title line.
- Actions: one `btnCls` "Place a bid", full width, plus a 44px tinted circular call button. The history is a plain link.
- USSD/IVR lots have no photo: a `.hatch` panel (the crop wash plus a 40px crop icon) and the call affordance.

### StateBadge, MoneyState, GradeBadge, Bar, Stat

- **`StateBadge`.** A capsule at least 24px tall, padding 2px 8px, Footnote 600. The text is the tone's colour on the tone's wash (see the status table); the faded tone is `#545458` on `--fill`. Live states keep a 6px `.ember` dot in `currentColor`. The words come from `stateLabel`. Allow the cell to wrap; never the chip.
- **`MoneyState`.**
  - The amount is 17/600 `.serial` in `--label`. A cancelled amount is `--label-secondary` with a strikethrough.
  - The chip uses `StateBadge` geometry with a 14px glyph:

    | State | Hue | Glyph |
    | --- | --- | --- |
    | held | orange | lock ("Held for you") |
    | moving | blue | clock |
    | paid | green | check |
    | refunded | gray | return arrow |
    | not paid | gray | cross |

  - The note is Footnote in `--label-secondary`. Held money is never shown as paid.
- **`GradeBadge`.** A 28px circle with white 13/700 text:

  | Grade | Fill | White text |
  | --- | --- | --- |
  | A | `#0F6D3A` | 6.42 |
  | B | `#A84700` | 5.89 |
  | C | `#6C6C70` (neutral, so a fair grade never reads as a rejection) | 5.23 |
  | REJECT ("R") | `#C4001A` | 6.25 |

  `gradeWord()` gives screen readers the word.
- **`Bar`.** A Footnote label in `--label-secondary`, a 6px capsule track in `--fill-strong` with a `--tint-fill` fill, and the value in Footnote 600 tabular.
- **`Stat`.** Left-aligned. The value is Title 2 `.serial` `--label`; the caption is Footnote `--label-secondary`, sentence case. The `accent` prop no longer changes colour.

### Forms

- **`FormField` / `Field` / `FieldSet`.**
  - The label sits **above** the control and is always visible: Subhead 600 in `--label`.
  - "Optional" trails it in Subhead `--label-secondary`.
  - The hint is Footnote `--label-secondary` under the control.
  - `FieldError` is Footnote 500 in `--red` with `AlertMark`, shown on blur and on submit, in a polite live region.
- **`inputCls` / `fieldCls`.**
  - 48px tall (44px under `pointer: fine` at `lg`), `--radius-field`, `--bg-cell`, a 1px `--border-control` border (3.44 on white, 3.08 on grey).
  - Body text (17px, never below 16px, so iOS does not zoom). 12px horizontal padding.
  - Placeholder `--label-secondary` (5.23). Hover border `--label-secondary`.
  - Focus: a `--tint` border plus the global ring.
  - Invalid: a `--red` border.
  - Remove the gold ring and the `sm:text-sm` shrink.
- **Grouped forms** (account, filters) may use Apple's label–value rows instead: a 52px `ListRow` with the label leading and the control trailing.
- **`affixWrapCls`.** "GHS" or "per 50 kg bag" in Body `--label-secondary`, inside the same 48px field.
  - Money fields use `inputMode="decimal"`.
  - Phone fields use `type="tel" autoComplete="tel"` with a fixed "+233" prefix.
- **`QuantityField`** (new). The numeric field is the main control. It is flanked by 44px gray capsule − and + buttons, with an `aria-live` echo of the value.
- **`RadioCard` / `choiceCls`.** Rows in a `ListSection`; the picked row shows a trailing `--tint` checkmark.
- **`Switch`** (new). `<input type="checkbox" role="switch">` inside a full-row `<label>`.
  - The track is 51×31: `--tint-fill` when on; `--fill` plus a 1.5px inset `--border-control` ring (3.44) when off.
  - The thumb is 27px white with `--shadow-thumb`. It moves on `--spring-snappy` over `--dur-slow`.
  - Position carries the state, as well as colour.
- **`searchInputCls`.**
  - A 44px `--fill` capsule with 17px text and 16px padding.
  - The leading 18px magnifier and the placeholder are `--label-secondary-strong` (5.90 on a fill over grey).
  - The trailing clear ✕ has a 44px target.
  - No border except in more-contrast mode.
  - Placeholder copy: "Search crops or towns".
- **`PasswordInput`.** Behaviour unchanged. The eye toggle is a 44px `iconBtnCls` in `--label-secondary-strong`.

### Segmented control (`SlidingPillGroup`, also exported as `SegmentedControl`)

- **Use it only for related views on one screen**: Browse/Pool, Day/Week/Month, Login's Sign in / Create account, Active/Completed, the phone persona switch. Never for app navigation.
- At most five equal-width text segments.
- The track is a `--fill` capsule with 2px padding, 44px on touch and 32px under `pointer: fine` at `lg`.
- The thumb is `--bg-cell` with `--shadow-thumb` (`#636366` in dark mode). It slides on `--spring-snappy` over `--dur-slow`, and not on first paint.
- Labels are 15px `--label` (16.43 on the track over grey): 600 when selected, 500 otherwise. Position, weight and the white thumb carry the state.
- `pillItemCls(active)` returns `--label` text for both states.

### Sheets (`Modal.tsx`, `Sheets.tsx`)

- **Phones (below 640px).**
  - A floating bottom sheet, inset 8px from the left, right and bottom (`max(8px, env(safe-area-inset-bottom))`), with all corners `--radius-sheet` and `--shadow-sheet`.
  - Maximum height `calc(100dvh - 48px - env(safe-area-inset-top))`, with internal scroll (`overscroll-contain`).
  - Background `--bg-grouped` when the sheet holds groups, `--bg-elevated` otherwise.
  - The scrim is `--scrim`, with no blur and no green tint.
- **Grabber.** 36×5px, `--label-quaternary`, centred 6px from the top. It is shown only when swipe-down is enabled, and it is `aria-hidden`.
- **Swipe down** (opt-in).
  - Pointer events on the grabber and header only, never inside scrolling content, and ignoring `pointerType === 'mouse'`.
  - The sheet follows the finger with `translateY`. It dismisses past 30% of its height or on a fling faster than 0.5px/ms; otherwise it springs back on `--spring-snappy`.
  - With a `dirty` prop, it opens an `ActionSheet` first ("Discard changes" in red, then "Keep editing").
- **Desk (640px and up).** A centred form sheet, `max-width: 540px`, `--radius-sheet`, scaled and faded in.
- **`useDialog` is untouched.** That covers the focus trap, Escape closing the topmost dialog, focus returning to the opener, the `inert` root, the scroll lock, and the rule that a click must start on the scrim to close.
- **`SheetFrame` header.**
  - The plate is gone. There is the grabber, then a 52px row: the title in Headline, centred and truncating, with `closeBtnCls` trailing.
  - Body padding is 16px (20px from 640px).
  - **A form's primary action is pinned at the bottom of the sheet** as `btnLargeCls`, inside the safe area. This is a deliberate deviation from Apple's top-right Done, for one-handed reach. There is never a Close and a Done in the header together.
- **`ConfirmSheet`.**
  - The title is Title 2, left-aligned, in the content. The body is Body in `--label` at 1.47 leading.
  - `SummaryRows` becomes a `ListSection`: the label leading in `--label-secondary`, the value trailing in `--label` `.serial`, and an optional `total` row in Title 3 with a hairline above it.
  - Errors appear above the buttons as an `ErrorStamp`.
  - Phones: the confirm action (`btnLargeCls`, or `btnDangerCls` at 50px for `tone="danger"`) is on top, with a gray "Not yet" (`btnGhostCls` at 50px) under it. Desk: side by side, right-aligned.
  - Keep `aria-disabled` and `aria-busy` exactly as they are.
- **`SuccessSheet`.**
  - `--bg-elevated`, centred.
  - The drawn tick at 64px in `--green` on `--spring-smooth`, the title in Title 1, the body in Body `--label`, then the next step.
  - The reference in Footnote `.serial` `--label-secondary`, then a `btnLargeCls` "Done".
  - Money moments always end here, never in a toast.
- **`ActionSheet`** (new, in `Sheets.tsx`).
  - Up to three 50px choices in one group, destructive ones first in `--red`.
  - "Cancel" in a separate group underneath, at 600.
  - It never scrolls.
- **Alerts** are never used to inform or to report being offline. Error copy names what happened: "Couldn't send your offer. You're offline."

### Feedback

- **`Toaster`.**
  - A `--hud` capsule above the tab bar (`bottom: calc(var(--tabbar-h) + 8px + env(safe-area-inset-bottom))`), or 24px from the bottom on desk.
  - White 15/500 text (17.01). Minimum height 52px. `--shadow-raised`.
  - A leading 28px circle in the journal's filled colours, mid-tone in light and dark so they show on the HUD in both: success `--tint-fill` with a white check, error `--red-fill` with a white "!", info white with a dark bell.
  - A trailing 44px Close.
  - The timing rules stay: 4s plus 1s per 20 characters, paused on hover or focus, with the sr-only live region.
  - Toasts confirm only small, undoable things.
- **`OfflineBar`.**
  - The same HUD capsule, centred and sticky under the nav bar: `top: calc(var(--navbar-h) + env(safe-area-inset-top) + 8px)`, or 60px on desk.
  - An 8px `#FF9230` dot (7.62) and the text "Offline. Showing what you saw at 10:42."
  - `role="status"`.
- **`ErrorStamp`.**
  - An inline notice: `--red-wash`, `--radius-notice`, padding 12px 16px, `role="alert"`.
  - A leading 20px `AlertMark` in `--red`; the message in Subhead **`--label`** (16.77). Red paragraphs are hard to read in sun.
  - A trailing 44px ✕.
- **`LoadGate`.** Logic unchanged. Loading shows a `Skeleton`; a failure shows a Footnote line plus a gray "Retry"; a 403/404 shows an `EmptyState`.
- **`Skeleton`.** Row-shaped capsule bars of `--fill-strong` (title 60%, subtitle 40%) that appear after 150ms and pulse in opacity. The label says what is loading ("Loading your sales").
- **`EmptyState`** (ContentUnavailableView).
  - No box and no dashed frame; centred in the content area.
  - A 48px outline glyph in `--label-secondary`, the title in Title 2 `--label`, and the body in Subhead `--label-secondary` with a 320px maximum width.
  - At most one `btnTintedCls` action.
  - The compact variant uses a 32px glyph and a Headline title.
  - The search variant reads 'No results for "yam"' / "Check the spelling or try another town."
- **`Spinner`.** A 16–20px ring in `currentColor` turning at 0.8s, static under reduced motion.

### Timeline (deal and trace)

- **Done step.** A 22px `--tint-fill` circle with a white 12px check.
- **Current step.** A 22px ring (2.5px stroke) in the state's hue, with a 20% halo (static under reduced motion).
- **Future step.** A 22px `--label-tertiary` ring. It is decorative; the words carry the meaning.
- **Rail.** 2px: `--tint-fill` between done steps, `--fill-strong` ahead.
- **Text.** The step in Headline, the time in Footnote `--label-secondary` tabular, the detail in Subhead.
- Arrivals are animated and announced, as today.

### Charts (`PriceChart`)

- The answer comes first: Title 2 above the plot ("Maize: GHS 410 a bag, up GHS 20 this week"), with the range in Subhead `--label-secondary` and the trend shown with an arrow as well as colour.
- A Day/Week/Month segmented control.
- The line is 2px `--tint`, with a 12% area fill. Gridlines are 1px `--fill-strong`.
- Axis labels are Caption 1 in `--label-secondary` (5.23). Dates read "1 Dec".
- The whole plot is the scrub target. The tooltip is `--bg-elevated`, `--radius-tile`, `--shadow-raised`, with the value at 17/600 `.serial`.

## Page patterns

### Shared: the deal page (`/deals/:id`), after Wallet order tracking

1. `PageHeader` "Sale" with the back link.
2. **Status card** (it replaces the three `.plate on-dark` sections): a `--bg-cell` group containing
   - a 44px icon tile in the state's wash;
   - the status in Title 2 ("Your maize has arrived");
   - one Body sentence saying whose turn it is and what happens otherwise. Deadlines read time first, then how long, then the default;
   - the ETA in Subhead 600;
   - one `btnLargeCls`, plus a gray or plain second action;
   - calling the other party as a tinted circular phone button.
3. **Money.** A `ListSection` of line items ("Maize, 20 bags", "Transport", "Amount pending: final weight") with right-aligned tabular amounts, each with its `MoneyState`, then a total row. Never render a platform fee; none exists.
4. **Timeline** of every step so far, including texts and calls sent to the farmer, then the steps ahead.
5. **Contact.** A gray button that opens a menu (Call, SMS, WhatsApp where known).
6. **The pickup QR** at full width on a white tile.

The status words come through `stateLabel`: Offer accepted, Money held, Ready for pickup, Picked up, On the road, Delivered, Paid and closed, Problem reported, Cancelled.

### Buyer (Large type)

- **Marketplace.**
  - `PageHeader` "Marketplace", then the search capsule.
  - A row of filter chips: `--fill` with `--label` 15/500; active chips are `--tint-wash` with `--tint-strong` text and a ✕. "Filters" opens a `SheetFrame` of grouped rows.
  - The Browse/Pool segmented control.
  - The lot tile grid: 1 column, 2 from 640px, 3 from 1024px, 4 from 1536px; gaps 12px, then 16px from 640px.
  - Advice that applies to every lot is said once, as a group footer above the grid.
- **Orders / Contracts.** `ListSection`s "Active" and "Completed". Rows show the crop tile, a title like "500 kg maize from Ama", place and date as the subtitle, a trailing `StateBadge` and a chevron. A new order is a full-screen route on phones and a form sheet on desk.
- **Contract and demand detail.** The `--measure` column: summary group, money, timeline, documents. Print styles are unchanged.
- **Consolidate (Pool).** "Your load" becomes a status card, then grouped rows of the farmers in the load, and a capacity `Bar`.
- **Prices.** A `PriceChart` per crop in groups, plus a `ListSection` of today's prices (crop tile; price 17/600 tabular; change with an arrow).

### Farmer (xLarge type, phone, often low literacy, in sun)

- **Seller desk.**
  - `PageHeader`: the kicker "Good afternoon, Ama", the title "Seller desk", and a summary that leads with what is waiting ("2 offers waiting for you").
  - The **offers group** comes first. Each offer row shows the buyer, the amount (17/600) and an "Answer" `btnTintedCls`, which opens the `ConfirmSheet` or the offer thread.
  - Then the live status card if a sale is moving, the `Stat`s in a group, "List a harvest", sales, payouts, and settings last.
- **Listing a harvest.**
  - One decision per step: crop, quantity (`QuantityField`), price (with `PriceHint`), photos (a determinate "Uploading 2 of 3 photos" bar with Cancel), then review.
  - A 50px "Next" is pinned in a bottom bar above the keyboard, inside the safe area.
  - The camera permission is asked only on "Add photo".
- **Offer thread.** Bubbles in Callout: theirs on `--bg-cell-nested` with `--label`; yours on `--tint-wash` with `--label` text and **`--label-secondary-strong` timestamps** (6.43; `#6C6C70` fails here at 4.46). Amounts are 17/600 tabular. The machine-translation flag stays visible.
- Every irreversible step goes through a `ConfirmSheet` or an `ActionSheet`.

### Driver (xLarge type, one hand, short glances, no tab bar)

- `PageHeader` "Dispatch board".
- The **live status card** is pinned first while a job is active:
  - the status word and ETA in Title 3;
  - the place in Body;
  - one 50px optimistic action with `BusyLabel`;
  - a tinted "Call farmer" circle.

  It collapses to "Delivered 10:42" and leaves after about 30 minutes.
- Then "Coming up" as rows (route, payout 17/600 tabular, `StateBadge`), then vehicle and routes as groups (two columns from 640px, never a scroll box).
- Each milestone gets a toast plus the Android haptic. Money steps still end on a success sheet.

### Public

- **Landing** (apple.com grammar).
  - A sticky local nav (48px on phones, 52px on desk; `.bar-material` after scroll) with the 28px `AppIcon` plus "Farm to Market", section links, and one small filled "Sign in" pill.
  - **Hero** on `--bg`: the public hero size, 600 weight, no italic word and no colour. One intro sentence in `--label-secondary`, a filled 50px CTA, and "Try the phone menu ›". Then one real produce photo (16:9, `srcset`) or the handset with the real USSD menu.
  - **Sections** alternate `#FFFFFF` and `#F5F5F7` (`--label-secondary` 4.80 and `--tint` 4.65 on it), one idea each. They sit 80–120px apart on desk and 48–64px on phones, in a 980px column.
  - "How a sale works" is one numbered example (Ama near Garu, labelled as an example). "Who it is for" is grouped rows.
  - The "why" section becomes `#000` with `#F5F5F7` text (19.29), `#A1A1A6` secondary text (8.16) and `#34C77B` links (9.60).
  - The language list comes from the live registry.
  - **Footer** on `#F5F5F7`: 12px `#6E6E73` text (4.66) and `#1D1D1F` links (15.46).
  - Sections reveal once on scroll (24px over 600ms). This is off under reduced motion and in `.lite`.
- **Login** (Apple Account style).
  - Centred and single-column on `--bg-grouped`, with a 400px maximum width.
  - A 64px `AppIcon`, "Sign in" in Title 1, and one Subhead line ("Get paid safely and track your sales").
  - The Sign in / Create account segmented control; fields in a group; a 50px "Continue".
  - The split-screen story panel goes. `?mode=signup` is unchanged.
- **QR record** (`PublicTrace`), Wallet-pass style, at xLarge.
  - A white card with the photo or `.hatch` panel, the crop and quantity in Title 2, the grade badge, and the append-only chain as a `Timeline`.
  - No personal or money details, and no login.
  - "Share" uses `navigator.share`.
- **NotFound / RouteError.** An `EmptyState` with one way back.
- **Phone simulator.** The Nokia handset and LCD (`handset.tsx`) are **not restyled**. Only the page chrome around them follows this system.

## Words

Unchanged from D-048:

- Write for a farmer reading in their second language.
- Say what happens, not the system's name for it.
- No raw codes or decision numbers on screen.
- Count words agree with their number.
- Every string goes through `t('web.<page>.<name>', 'English')`.
- Labels are sentence-case verbs.
- No em dashes, "not X but Y", or lists of three by habit in visible copy.

Apple's copy rules add:

- Titles and errors say what happened, never just "Error".
- Confirm buttons name the action ("Withdraw lot", "Accept and hold GHS 900"), never "OK", "Yes" or "No".
- Progress labels say what is loading.
- Refresh captions give facts ("Updated 9:42").

## Accessibility and interaction floors (WCAG 2.2 AA, measured)

- **Text contrast.**
  - At least 4.5:1 for all functional text on its real surface: body, labels, prices, units, dates, states, placeholders, tab labels, badges.
  - 3:1 only for text of 24px or more, or 18.66px bold or more.
  - Every pair in this file is listed in `tokens.test.ts`.
- **Never on text:**
  - `--label-tertiary`, `--label-quaternary`, `--separator`, `#8E8E93`, `#86868B`, `#34C759`;
  - `--label-secondary` on a fill, the wash or glass;
  - `#147F44` on a wash, a fill or glass.
- **Non-text contrast (1.4.11).**
  - Field borders 3.44 / 3.08; switch-off ring 3.44; focus ring 5.06 / 4.54.
  - Filled button against the page: 4.54 (light), 3.36 (dark).
  - Group edges and separators are decorative.
- **Colour is never the only signal (1.4.1).** Every state has a word and a glyph; inline links are underlined; trends have arrows; switches and segments show position.
- **Text size.**
  - The 11px floor is used only for badge counts and legal footers; tab labels are 12px.
  - Inputs are at least 16px.
  - Everything is in rem, works at 200% zoom and Android font scale 1.3, and reflows at 320px (1.4.10).
  - No truncation of prices, quantities or names.
- **Weights.** 400 minimum.
- **Targets (2.5.8 and HIG).**
  - At least 44×44 on touch: rows 52/56, primary buttons 50.
  - 24px absolute minimum under `pointer: fine`.
  - 12px between filled or bordered controls.
  - `hitAreaCls` pseudo-elements never overlap a neighbour's target.
- **Focus (2.4.7, 2.4.11).** The global ring, never removed. `scroll-padding-top` keeps focus clear of the bars.
- **Dialogs.** The `useDialog` contract is unchanged. Swipe-down is only a shortcut: Close or Cancel is always visible.
- **Live regions.** One polite region (the Toaster). `FieldError`s are polite, timeline arrivals are announced, and the offline bar is `role="status"`.
- **Time.** Toasts wait while hovered or focused. Money and consent never live in a toast. Deadlines are written in words.
- **User settings honoured.**
  - `prefers-reduced-motion`, `prefers-contrast: more` and the Outdoor contrast switch, `prefers-reduced-transparency`, `.lite`.
  - `forced-colors`: groups, capsules and fields keep a 1px `CanvasText` border, and focus uses `Highlight`.
  - Text scaling; `prefers-color-scheme` (dark mode, S6).
- **Touch.** `touch-action: manipulation`, a transparent tap highlight, and `env(safe-area-inset-*)` on every bar, sheet, toast and gutter.
- **Sunlight.**
  - Body text is `#000` on white (21:1).
  - No functional grey lighter than `#6C6C70`.
  - Nothing translucent sits behind small text unless the worst case still passes.
  - The Outdoor contrast switch is one tap away.
- **Data.**
  - 0 KB of fonts everywhere: the system stack (owner override; down from about 165 KB for Hanken plus Newsreader).
  - No UI kit, icon package or animation library.
  - Photos are lazy-loaded with `srcset` in AVIF/WebP.
- **Print.** Unchanged: no chrome, groups get a 1px #999 border, and links show their URLs.

## Don't

- Don't bring back cream, serif type, gold, deep-green plates, engraved ornament, uppercase tracked labels, the italic accent word or dashed empty-state frames.
- Don't colour anything green that cannot be pressed or is not selected, and don't put two filled buttons on a screen.
- Don't use Apple's light greys (`#8A8A8E`, `#8E8E93`, `#86868B`) or `#34C759` as text.
- Don't put `#147F44` text on a wash, a fill or a bar, or `#6C6C70` text on a fill, the wash or glass.
- Don't blur cards, sheets, the scrim or anything in the content layer.
- Don't show the app name or seal in a phone nav bar, or use "Farm to Market" as a page title.
- Don't hide actions behind swipes or long-presses only. Don't put actions in the tab bar or use a segmented control for navigation.
- Don't use alerts to inform or to report being offline, and never with "OK", "Yes" or "No".
- Don't ship SF Pro or SF Symbols, a UI kit (Ionic, Framework7, Konsta), vaul or Radix.
- Don't add a web font, a font download or a font preload (owner override: the system stack only).
- Don't drop functional text below 11px or lighter than `--label-secondary`.
- Don't use emoji or icon fonts.

## Sources

Apple design guidance:

- Apple Newsroom, new software design (June 2025): https://www.apple.com/newsroom/2025/06/apple-introduces-a-delightful-and-elegant-new-software-design/
- WWDC25 "Get to know the new design system": https://developer.apple.com/videos/play/wwdc2025/356/
- HIG Typography, including the Large and xLarge Dynamic Type tables and the SF tracking table (checked 2026-12-01): https://developer.apple.com/design/human-interface-guidelines/typography (markdown: https://developer.apple.com/design/human-interface-guidelines/typography.md)

HIG pages:

- Color: https://developer.apple.com/design/human-interface-guidelines/color
- Materials: https://developer.apple.com/design/human-interface-guidelines/materials
- Layout: https://developer.apple.com/design/human-interface-guidelines/layout
- Accessibility: https://developer.apple.com/design/human-interface-guidelines/accessibility
- Buttons: https://developer.apple.com/design/human-interface-guidelines/buttons
- Toolbars: https://developer.apple.com/design/human-interface-guidelines/toolbars
- Tab bars: https://developer.apple.com/design/human-interface-guidelines/tab-bars
- Sheets: https://developer.apple.com/design/human-interface-guidelines/sheets
- Action sheets: https://developer.apple.com/design/human-interface-guidelines/action-sheets
- Alerts: https://developer.apple.com/design/human-interface-guidelines/alerts
- Lists and tables: https://developer.apple.com/design/human-interface-guidelines/lists-and-tables
- Segmented controls: https://developer.apple.com/design/human-interface-guidelines/segmented-controls
- Toggles: https://developer.apple.com/design/human-interface-guidelines/toggles
- Steppers: https://developer.apple.com/design/human-interface-guidelines/steppers
- Text fields: https://developer.apple.com/design/human-interface-guidelines/text-fields
- Search fields: https://developer.apple.com/design/human-interface-guidelines/search-fields
- Menus: https://developer.apple.com/design/human-interface-guidelines/menus
- Loading: https://developer.apple.com/design/human-interface-guidelines/loading
- Progress indicators: https://developer.apple.com/design/human-interface-guidelines/progress-indicators
- Motion: https://developer.apple.com/design/human-interface-guidelines/motion
- Playing haptics: https://developer.apple.com/design/human-interface-guidelines/playing-haptics
- Settings: https://developer.apple.com/design/human-interface-guidelines/settings
- Managing accounts: https://developer.apple.com/design/human-interface-guidelines/managing-accounts
- Apple Pay: https://developer.apple.com/design/human-interface-guidelines/apple-pay
- Wallet: https://developer.apple.com/design/human-interface-guidelines/wallet
- Live Activities: https://developer.apple.com/design/human-interface-guidelines/live-activities
- Charts: https://developer.apple.com/design/human-interface-guidelines/charts
- SF Symbols: https://developer.apple.com/design/human-interface-guidelines/sf-symbols

Apple developer references:

- ContentUnavailableView: https://developer.apple.com/documentation/swiftui/contentunavailableview
- Springs: https://developer.apple.com/documentation/swiftui/animation/spring(duration:bounce:blendduration:) and https://developer.apple.com/videos/play/wwdc2023/10158/
- Fonts and licence: https://developer.apple.com/fonts/ and https://developer.apple.com/forums/thread/733267

apple.com CSS:

- https://www.apple.com/v/macbook-air/m/built/styles/overview.built.css
- https://www.apple.com/ac/localnav/9/styles/ac-localnav.built.css
- https://www.apple.com/v/homepage/a/styles/homepage.built.css

Fonts (researched, then dropped by the owner's system-stack override; kept for the record):

- Inter: https://github.com/rsms/inter/releases and https://rsms.me/inter/
- Inter dynamic metrics: https://d.rsms.me/inter-website/v3/dynmetrics/
- `size-adjust`: https://developer.mozilla.org/en-US/docs/Web/CSS/@font-face/size-adjust

Dark mode colour values:

- https://sarunw.com/posts/dark-color-cheat-sheet/

CSS features:

- `linear()` easing: https://developer.chrome.com/docs/css-ui/css-linear-easing-function
- corner-shape: https://developer.chrome.com/blog/implementing-corner-shape ; https://caniuse.com/mdn-css_properties_corner-shape_squircle ; https://frontendmasters.com/blog/understanding-css-corner-shape-and-the-power-of-the-superellipse/
- Reduced transparency: https://developer.chrome.com/blog/css-prefers-reduced-transparency
- `env()`: https://developer.mozilla.org/en-US/docs/Web/CSS/env

Performance and bundle size:

- backdrop-filter cost on mobile GPUs: https://bugzilla.mozilla.org/show_bug.cgi?id=1732817 and https://bugzilla.mozilla.org/show_bug.cgi?id=1828248
- Bundle sizes: https://bundlephobia.com/package/framework7 ; https://bundlephobia.com/package/@ionic/react ; https://bundlephobia.com/package/vaul

Contrast:

- Every ratio was computed with the WCAG 2.x relative-luminance formula: https://www.w3.org/TR/WCAG22/#dfn-relative-luminance
