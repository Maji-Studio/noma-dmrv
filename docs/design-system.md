# Maji Noema Design System

Visual language for the app: the token model, the canonical page shell, and the
shared UI primitives in `src/components/ui/`. Read it before building or
changing any UI surface. It carries **intent, invariants, and gotchas only** —
token values live in `src/app/globals.css` (`:root`), and component props live
in the components' own TSDoc. Neither is duplicated here.

Related: [forms.md](./forms.md) (form/schema work) ·
[code-style.md](./code-style.md) (naming, React Compiler rules, a11y) ·
[ux-writing.md](./ux-writing.md) (all user-facing copy) ·
[architecture.md](./architecture.md) (layers, ActionResult, facility context) ·
[traceability.md](./traceability.md) (Flow / Map / Sankey surfaces) ·
[troubleshooting.md](./troubleshooting.md) ·
[open-questions.md](./open-questions.md) (deferred work).

---

## The invariants that break code silently

Read these first. Each one fails quietly rather than loudly.

- **The spacing scale is 1px per unit.** `p-4` is **4px**, not 16px. `gap-24`
  is 24px. Never carry a default-Tailwind mental model into this repo.
- **`@theme inline` sets `--spacing-*: initial` and `--radius-*: initial`**
  (`src/app/globals.css`). Default Tailwind spacing and radius classes are
  **deleted, not remapped** — `rounded-md` resolves to nothing at all and is
  dropped without any visible error. The spacing scale is an **allow-list**:
  only the `--spacing-<n>` values declared in that block generate utilities, so
  `gap-3` or `w-120` produces no rule and the element simply has no size.
  `pnpm check:spacing-scale` (CI, `scripts/check-spacing-scale.ts`) is what
  catches this — nothing else does, not Tailwind, not `tsc`, not ESLint. Write
  an arbitrary value (`w-[120px]`) when a real off-scale number is intended.
  **44px is on the scale** because it is the minimum touch target; six controls
  had written `size-44` / `min-h-44` / `h-44` and were rendering at icon size.
  Sanctioned exceptions keep a 24px hit area (the WCAG 2.5.8 floor): the
  inline `InfoHint` and `ExplanationInfo` glyphs, and the icon-only
  `IsometricLink` beside the ID it opens. A 44px box on any of them would break
  label-row alignment wherever it appears. The same silence hits a `var(--x)` whose property was renamed or never
  defined; `pnpm check:css-vars` (CI) fails on it.
- **Row action buttons reach 44px without growing.** `OrganizationRosterRow`
  applies `ROW_ACTION_HIT_AREA` (`src/components/ui/touch-target.ts`) to its
  actions slot: each button gets an invisible `::after` of at least 44px in both
  axes, so the 32px and 40px look is unchanged. Every surface using the slot
  gets it: members, pending invitations, vehicles, drivers and operators,
  connected apps, API keys and the platform-admin organization rows. Text
  buttons need nothing extra; two 32px icon buttons side by side need a 12px
  gap or their hit areas overlap.
- **Other controls use the shared recipes in `touch-target.ts`.**
  `ICON_BUTTON_TOUCH_PROPS` for a standalone icon-only `Button` (spread it:
  `size="icon"` is a 32px square by default; the bundle adds the 44px hit area and
  `shrink-0`; row menus, location rows; keep 12px between neighbours). `CENTRED_HIT_AREA` (`::before`) for chips and badges.
  `LABEL_HIT_AREA` for a `<label>` that wraps a checkbox or radio (it lifts the input above the pseudo-element so direct clicks still reach it; plain `CENTRED_HIT_AREA` on such a label makes the input unclickable).
  `INLINE_HIT_AREA` (`::after`, `_FROM_SM` variant) for inline links.
  `PHONE_TOUCH_TARGET` for a footer button or a select that must be 44px tall
  on a phone, and for every full-width action on the auth pages (form submits
  such as Sign in and Set password, outcome actions, Accept invitation). A `<select>` cannot take a pseudo-element, so it grows instead.
- **Explicit small control heights are checked.** `pnpm check:touch-targets`
  flags only unprefixed (phone-level) height/size classes below 44px on JSX
  controls, ignoring min-width breakpoint (`sm:` to `2xl:`, `min-`) and state variants;
  `max-*` variants count as phone-level.
  Use a shared
  hit-area recipe on the control or its action/label slot; native selects use
  `PHONE_TOUCH_TARGET`. Button size props are outside this static check.
  `scripts/touch-target-allowlist.ts` records narrow exceptions with reasons,
  including the sanctioned 24px glyphs. Runtime layout and spacing still need
  visual review. The check deliberately does not accept `INLINE_HIT_AREA_FROM_SM`
  (no pseudo area on phones) or `ROW_ACTION_HIT_AREA` on the element itself (only
  on its slot or row), and `aria-hidden` controls are not exempt.
- **Radius: default to `rounded-none`** — the aesthetic is brutalist, and it is
  the majority (30 of 54 call sites). Sanctioned exceptions, all generated from
  the `--radius-*` tokens: `rounded-full` (dots, pills, avatars — 11),
  `rounded-4` (skeletons, micro-tags — 6), `rounded-8` (skeleton cards — 3).
  Four legacy surfaces hardcode arbitrary radii: `rounded-[8px]` on Accordion
  root, `Card.Root` with the opt-in `radius="default"`, and bordered `Card.Icon`;
  `rounded-[2px]` on the durability tier select. Don't copy these into new code.
  Never wrap the wildcard `--radius-*` token in Tailwind's arbitrary-value
  radius syntax; use the generated utility.
- **Two-greys rule:** every grey in the light theme is an **alpha of plum over
  white**, never a neutral grey — cool neutrals read dirty on the warm field.
  `--color-border-*`, `--color-text-*`, `--color-icon-*`,
  `--color-background-*`, `--color-surface-*` are all plum alphas. Never
  reintroduce `--color-gray-*` in component code.
- **Never re-apply a page background.** The body sits on the warm `--bg`;
  panels and cards are pure `--paper`.
- **On desktop, `main` is the scrollport — not the window.** The `(app)` shell
  wrapper is `md:h-screen md:overflow-hidden` and `main` carries `overflow-auto`
  (`src/app/(app)/layout.tsx`), so at `md`+ the scrollbar lives inside `main`.
  Two things follow. **Sticky works**: `position: sticky` resolves against the
  nearest scrolling ancestor, so a `lg:sticky lg:top-24` in-page rail now pins —
  before the wrapper had a bounded height, `main` grew with its content, never
  scrolled, and every sticky descendant failed with no error. And **`window`
  scroll APIs do not**: `window.scrollY` / `window.scrollTo` read and move a
  document that no longer scrolls. Use `scrollIntoView` (it walks every scroll
  ancestor) or address `main` directly. Below `md` the window scrolls as before,
  so anything you write has to hold in both frames.

---

## Fonts

GT Flexa is commercially licensed. Never commit its font files in this public app repo.
`scripts/fetch-fonts.mjs` downloads them from private DigitalOcean Spaces objects
at `https://fra1.digitaloceanspaces.com`, region `fra1`, bucket `noma-fonts`, prefix
`assets/fonts`, with a read-only key in `FONTS_S3_ACCESS_KEY_ID` and
`FONTS_S3_SECRET_ACCESS_KEY`. The fonts have a Space of their own, so the key
reads nothing else ([storage.md](./storage.md#bucket-and-prefix-convention)).
Like every secret, the key and `FONTS_S3_BUCKET` live in the three 1Password
items (`.env.tpl`, `.env.local.tpl`); `pnpm env:vercel` carries them to the
noma-dmrv project. Optional overrides are `FONTS_S3_ENDPOINT`,
`FONTS_S3_REGION` and `FONTS_S3_PREFIX`.
The script reads the process environment; `pnpm fonts:fetch` also loads `.env.local`.

App builds fetch into a gitignored `fonts/` directory inside `public/`. The marketing site commits
its own font copy in its separate private repo. Without credentials, app builds
succeed using the existing system font fallbacks. Download failures with credentials fail the build.
Run `pnpm fonts:fetch` to populate the app directory for local development;
complete, nonempty copies are reused unless the script receives `--force`.
The files keep fixed names under `/fonts/`, so the root `vercel.json` gives them a
one week `Cache-Control` for the app.

## Color System

`src/app/globals.css` `:root` is the source of truth for every token value.
What the CSS can't tell you:

**Theme foundation (warm light).** `--bg` (warm field) → `--paper` (panels) →
`--ink` (near-black text). Light mode only, structured so a `html[data-theme]`
flip stays possible.

**Accent triad — always use the `-ink` variant for text on light.** The base
tokens (`--acc-prod` / `--acc-infra` / `--acc-dist`) are display fills; only
`--acc-prod-ink` / `--acc-infra-ink` / `--acc-dist-ink` pass 4.5:1. There is
**no `--acc-verif-ink` and no `--acc-cert-ink`** — Verification and
Certification deliberately share `--acc-dist-ink` (both read pink in the
sidebar). Don't invent the missing tokens.

**Status ramp** — `--st-ok` / `--st-run` / `--st-wait` / `--st-off` /
`--st-bad` is the canonical palette for status badges, dots, and state text.
Each has a solid (icon, text, rule, bar fill), a `-bg` 10% tint fill and a
`-border` 40% tint fill. `/styleguide` renders all five × three.

`--color-signal-green` / `--color-signal-green-light` are **retired** and
resolve to nothing. Translate them as follows:

| retired | use |
| --- | --- |
| `--color-signal-green` | `--st-ok` |
| `--color-signal-green-light` | `--st-ok-bg` |

`--color-signal-orange` / `-strong` / `-light` remain supported. Don't convert
them to `--st-wait` component by component; any migration must be app-wide.
One sanctioned exception: `env-banner` uses `--st-wait` for its text because
`--color-signal-orange` measures ~2.1:1 on the banner's orange tint — that is
a contrast repair, not the start of a migration.

**Hairlines & the panel recipe.** Structure is drawn with borders, never drop
shadows — elevation is border + paper. Three steps: `--hair` (structural /
floating chrome) → `--hair-2` (secondary structure) → `--hair-3` (row dividers
in dense lists). Every surface on the warm field uses the `--panel-*` recipe,
applied **through shared components** (StatCard, DataTable frame, Card, entity
cards), never as per-page classes. Falls out of this:

- **Tables never sit flush on the field** — DataTable renders as a framed panel
  (toolbar inside, pagination as the footer row); headers are sentence case
  `body-small font-medium` in secondary ink on the `--sea` wash; rows separate with `--row-divider`,
  **no zebra striping**.
- **Elevated surfaces (side sheets, menus, dialogs) are pure `--paper` with a
  full-ink `--hair` border and no shadow** — scrim + border do the elevation.
  Alpha background tokens are translucent washes for fills *inside* panels;
  never an overlay's surface.

### Entity status

Five canonical state classes resolve every semantic entity status:

| State class | Statuses | Ramp token |
| --- | --- | --- |
| Neutral | Draft, superseded, cancelled, missing data | `--st-off` |
| In progress | Running, submitted, partial, ordered | `--st-run` |
| Success | Complete, delivered, applied, verified, issued, ready | `--st-ok` |
| Warning | Pending, upcoming, testing, scheduled, conditional | `--st-wait` |
| Error | Failed, rejected, void, ineligible | `--st-bad` |

The exhaustive mapping lives in `src/lib/status-state.ts`; its entry points are
`getStatusState(status)`, `getStatusStateColor(status)`, and
`STATUS_STATE_BADGE_CLASSES`. Entity status badges must use `StatusBadge`;
specialized renderers (map pills, graph pills) must use that shared mapping.
**Never pick an `--st-*` token in a feature component off an entity status.**
The ramp stays available for non-status uses (charts, feedback, accents).

### Notice

`Notice` (`@/components/ui/notice`) is the one style for in-flow information,
warnings and blockers. Never hand-roll a tinted box, a left-rule callout or a
red bordered panel. It is a Phosphor icon, an optional `title`, one line of text
and an optional `action` (a link or button); no eyebrow, no uppercase.

| Tone | Use | Look | Role |
| --- | --- | --- | --- |
| `info` | Context the user may want, nothing to fix | grey icon, no tint | `status` |
| `warning` | The user can continue, something needs review | orange icon, no tint | `status` |
| `success` | An action completed and the page stays | green icon, no tint | `status` |
| `error` | The task is blocked or a save failed | red icon, **tinted** | `alert` |

The role column is the default. `live={false}` drops the role and has exactly
two sanctioned uses; every other Notice keeps its role:

1. `FormErrorSummary` (`@/components/forms`), the error Notice above Save that
   holds the links to refused fields. Its list changes as the user fixes fields,
   so it is not a live region. It announces each refused save through its own
   sr-only `role="alert"` line, except a lock-only refusal, where the box takes
   focus and is read from there.
2. `TopRefusal` (`FormActions`), the refusal above the lock line once a lock
   hides Save. It takes focus, so it is a focusable `role="group"` named by its
   own text (`aria-labelledby`), and it says what happened to the edit; the lock
   line keeps the reason.

A box that takes focus needs that role and name, or a screen reader may not read
it. `ServerError` has no `live` prop; use `Notice` directly for a new case and
add it to this list.

Only `error` is tinted red, so one blocker stands out on a page of advisories.
`boxed` is an opt-in quiet neutral card (`--color-surface-light`, 8px/12px
padding, 8px radius) for a lock or state that explains why a record cannot
change; the record lock notices use it. Keep
`alert` for blocking errors; do not upgrade a warning to it. Field-level
feedback stays in `FormField` (`error`, `warning`), not a Notice. `ServerError`
renders through `Notice`. For loading failures with a retry, pass the button as
`action`. `FormFooterPreview` (`@/components/forms`), the association line
above Save ([forms.md](./forms.md#formactions)), is a Notice that passes
`infoIcon`: its info tone leads with the subject's icon, because its own ⓘ sits
in the line.

### Flat controls

Inputs, native selects, textareas, the entity select trigger and the date and
time inputs share one look: a 1px `--color-border-secondary` border, a white
fill, 40px height (textarea grows), the interaction-colour border and ring on
focus, a red border on error and 50% opacity when disabled. There is no inset
shadow. Do not add one to a control; elevation is border and paper (above).

Trailing icons sit 12px from the field's right edge: the native select chevron,
the entity select chevron, the date and time picker glyph and the search clear
button. The entity select Clear X sits 8px left of the chevron inside a 44px hit
area. Date and time inputs get this from `TEMPORAL_INPUT_CLASSES` in the shared
`Input`; `tests/visual/trailing-icons.spec.ts` checks it (opt-in, `FORM_CAPTURE=1`).

The entity select popover separates options with spacing, a hover fill and a
selected fill, not per-row rules, and uses Phosphor icons. The search box and
the "Edit <name>" and "Add new" footer rows are part of the same menu, not boxed apart.
When the entity is created on its own page rather than in a quick-add dialog
(reactors), "Add new" opens that page's create sheet in a new tab (`createHref`,
open-in-new-tab icon) so the form keeps its entries, and the options reload when
the operator comes back. An empty list's `emptyHint` link reloads the same way.
All menu rows have a minimum 44px touch target. The portalled menu flips to fit
the available viewport; touch opens it without focusing search. Give the trigger
the `FormField` id (`FormEntitySelect` does) so the field label names it.

---

## Typography

Size tokens live in `src/app/globals.css`; the classes live in
`src/styles/typography.css`. Size → class ladder:

- **12px:** `.body-caption` (captions) · `.label-micro` (mono uppercase): page-level eyebrows only, never labels, table headers or controls
- **14px:** `.body-small`, `.label-button` (secondary text, buttons). `.label-button` is mono uppercase everywhere it is used, including link buttons and choice option titles; keep it that way (Kenji, 2026-10-01). The sidebar group labels stay mono caps for the same reason. One exception: an inline text action on a field's hint line beside a value (first use: "Refresh from location" on the one-way distance) is `body-caption`, sentence case, underlined, with a 14px icon before it, so it fits the hint line. Pick the label by hierarchy, not by habit (Kenji, 2026-11-09): an action that follows the content it belongs to and must not outrank it can be a quiet link, `body-small font-medium`, sentence case, no outline, with a trailing 14px arrow (first use: the dashboard's stage actions under each stage's figures). An action that is what the surface is for stays a mono caps button. Every other link button keeps mono uppercase.
- **16px:** `.body-medium` (default body)
- **18px:** `.body-large`, `.label-input`
- **20px:** `.body-lead`; with `font-medium` it is the title of every read sheet and form section (`SectionLabel`, shared by `DetailSection` and `FormSection`; #1554)
- **24px:** `.title-heading-3` (subsection titles, and the `SlideOverPanel` sheet title so it still leads the 20px section titles)
- **32px:** `.title-heading-2` (page-level headings)

Use the design-system classes, never inline `text-4xl`. In-page section
headings on rollup/detail pages are `title-heading-3`, sentence case.

**The type classes beat utilities, except `font-medium`.** `typography.css`
is unlayered, and Tailwind utilities live in a cascade layer, so a type class
and the bare `p` and `h1`..`h4` element rules win over `font-mono`, `text-*`,
`tracking-*`, `leading-*`, margin utilities and every weight except one.
`typography.css` ends with an unlayered `.font-medium` rule, so `body-small
font-medium` renders medium. Write that rather than reaching for a `-bold`
variant. For any other override on a type class or a bare `<p>`, drop the type
class and use utilities alone.

### Form type, lines and spacing

Forms and the derived blocks inside them ([forms.md](./forms.md#derived-blocks))
use at most four text styles:

| Style | Classes | Used for |
|---|---|---|
| Caption | `body-caption` | derived block captions, key lines, `DerivedHeadline` labels and sub lines, `FormField` cues, calculation rows' labels |
| Label | `body-small font-medium` | field labels (secondary ink) |
| Section title | `body-lead font-medium` | `FormSection` / `DetailSection` titles (primary ink); the sheet title above them is `title-heading-3` (24px) |
| Value | `body-small` | figures in a derived block's rows (`StockRows`) |
| Headline figure | `body-large font-medium` | the one `DerivedHeadline` figure per block |

Control text (inputs, selects, the entity select trigger) is the primitives'
own 16px `--text-s`, and read-sheet `DetailField` values are `body-medium`, the
same 16px, so a field reads at one size in its form and its read view. Neither
is restyled inside a form. Hierarchy runs sheet title (24px), section title (20px), field label, value,
caption.

- **No eyebrows.** `SectionLabel` (the `FormSection` title) is a sentence case
  `body-lead font-medium` (20px) title in primary ink on a `min-h-24` row, not an
  uppercase tracked micro label. The sheet title and the spine's numbered
  marker already carry the hierarchy. No mono uppercase micro labels inside
  forms, sheets, dialogs or read views either (accordion triggers, side
  panels, settings panes). Table headers everywhere (DataTable and hand-rolled
  tables) are one style: sentence case `body-small font-medium` in secondary ink. The `PageHeader` area eyebrow is the one exception.
- **Lines only where they separate things of a different kind.** Kept: the
  `FormSpine` rail, the hairline between plain `FormSection`s, and the
  `CompositionCard` action row's top rule. Not drawn: rules between a caption
  and its content, rules under headlines, doubled dividers, and borders or
  tints around a derived value.
- **Explanations go in the ⓘ `InfoHint`**, not in always-visible prose. A
  `FormField` keeps one visible `cue` line only for a unit, a limit or a
  consequence (plus three named exceptions listed in forms.md), and a `unit`
  suffix inside the control replaces "(kg)" in the label
  ([forms.md](./forms.md#components)).
- **The ⓘ is a toggletip.** `InfoHint` opens on a tap or click, on hover and
  on keyboard focus; a press keeps it open until a second press, Escape or an
  outside press. Its 24px trigger sits beside the label, never inside the
  `<label>`, and its text is the trigger's description: `aria-describedby` to
  FormField's screen-reader copy, or `aria-description` elsewhere. It adds no
  hidden copy to the DOM, so a heading holding an ⓘ keeps its own text. Its
  name is "More about <label>", so in specs locate the control by role
  (`getByRole("textbox", { name })`), not `getByLabel`, which also matches the
  ⓘ. Use
  the plain `Tooltip` only for hover extras that are also available another
  way (the CERT chip's own explanation, a disabled button's reason).
- **Tables and arithmetic go in `ExplanationInfo`,** the same ⓘ glyph on a
  `Popover` that opens on hover and on tap. One ⓘ per block: its panel leads
  with the definition, then the tables. Two short lines may stay inline (the dry
  mass formula under a moisture split, the dry biochar before → after line on a
  stock movement); see
  [forms.md](./forms.md#explanations-behind-an-i).
- **Certification is a CERT chip, explained once.** A field required for
  certification carries a "CERT" chip on its label row
  (`CertificationFieldTag`): neutral when no record is saved, orange with a
  warning mark when the saved record lacks it, green with a check when it has
  it. There is no sheet legend: the
  chip explains itself through its tooltip and screen-reader text.
- **Spacing, one rhythm per level:** the form `space-y-20` between sections,
  `FormSection` `space-y-16` inside one ([forms.md](./forms.md#vertical-rhythm)),
  derived blocks `gap-12` between their parts, key lines and captions
  `gap-6`/`gap-8`, a label to its control `mb-6`.

### Label casing

**Sentence case** — capitalise the first word only — for field labels, table
column headers, `FormSection` / `DetailSection` titles, `DetailPanelField`
labels, and filter control option text (the `<option>`s inside a
`DataTable.FilterSelect` and any equivalent dropdown or listbox), which sits
beside a sentence-case search placeholder and sentence-case column headers and
has to read as part of the same row.

| ❌ | ✅ |
| --- | --- |
| `Contact Phone` | `Contact phone` |
| `All Credit Batches` | `All credit batches` |
| `Ash Content (%)` | `Ash content (%)` |
| `Field Size (Ha)` | `Field size (ha)` |
| `Startup / Plant Diesel (L)` | `Startup / plant diesel (L)` |
| `1000-Year Durability · R₀ Reflectance` | `1000-year durability · R₀ reflectance` |

Four things keep their capitals: proper nouns and product/registry names
(Isometric, Certify), acronyms (GPS, CSV, UTC, GHG, TGA), unit and element
symbols (`mL`, `ha`, `kg/m³`, `H:C`, `R₀`), and any term whose canonical form in
[GLOSSARY.md](../GLOSSARY.md) is capitalised — check the glossary before you
rename a domain term.

Button text, submit labels, dialog and side-sheet titles, delete-confirm titles
and `StatCard` titles follow the same rule ("Create storage bin", "Save changes",
"Total customers"). Page titles (`PageHeader`) and sidebar navigation labels follow it too
(sentence case since 2026-10-28; the sidebar and each list title match). Entity nouns are lowercase mid-label;
glossary terms that are capitalised in GLOSSARY.md (Sample, Removal, GHG Statement)
keep their capital ("Create Sample"). Where a dialog title or button **names an
entity the operator just saw on a select**, the noun follows the select's label
rather than the chrome's casing — "Feedstock type" on the select, "New feedstock type" as the quick-add
title, "Create feedstock type" on its submit button. One action, one name,
through the whole flow. Those nouns live in `ENTITY_TYPE_LABELS`
(`components/forms/entity-select/entity-labels.ts`) — the single source shared by
the select and the quick-add dialog — stored lowercase because they are always
read mid-sentence. Follow the glossary: a bin is a **storage bin**, never a
"storage location", on every operator-facing surface.

**A label and its mirror must match.** An edit form's `FormField` label and the
same field's `DetailPanelField` in the read sheet are one label — rename both
together or neither. Someone who fills a field and then reads it back must see
the same words.

A `DataTable` column header is held to a weaker rule, because the table's own
subject already supplies the context a form field has to state: the Applications
table may head a column `Date` where the form says `Application date`, and drop
a unit the cell carries (`Wet mass` / `1,000 kg`) where the form label must keep
it, since an empty input has nowhere else to put it. What a header may **not**
do is pick a *different* word — `Share (%)` on the form against `Biochar ratio`
in the table is two names for one field, and that is a mirror break.

**Renaming a label is a test change.** Playwright specs in `tests/e2e/` locate
elements by these exact strings, and the matchers split two ways:

| case-**insensitive** substring (a pure case flip survives) | case-**sensitive** (a pure case flip breaks) |
| --- | --- |
| `getByText/getByRole/getByLabel(name)` with the default `exact: false` · `filter({ hasText: "…" })` · CSS `:has-text("…")` · `/…/i` regex | the same locators with `{ exact: true }` · a regex without `/i` · `toHaveText` / `toContainText` |

Changing a label's *words* (not just its case) breaks **both** columns. Before
committing a rename, `grep -rF "<old string>" tests/e2e/` and fix the hits —
and check that the new string does not now collide with a second control on the
same screen, which turns a passing locator into a strict-mode violation.

---

## Date and time display

Interactive read surfaces use the shared formatters from `@/lib/format-utils` —
`formatDate` (`Jun 13, 2026`), `formatDateTime` (24-hour), `formatDateRange`
(same-year and cross-year) — so dates have one timezone-safe vocabulary. Pass
bare `YYYY-MM-DD` calendar values straight in; `formatDate` and
`formatDateRange` protect them from UTC day drift. Never call
`toLocaleDateString`, `Intl.DateTimeFormat`, or a custom date-fns pattern in a
component, and never assemble a range by hand. Native date inputs and
machine-facing API/export/PDF contracts keep their ISO formats.

**Facility clock.** A physical event at a plant (a production run, and every
output stock event: product placed, delivery, loss, count) reads on the
facility's wall clock, never the viewer's, so everyone sees one time. Take the
zone from `useFacilityClock(facilityId)` or `resolveFacilityTimezone`, then use
`formatFacilityDateTime(value, timeZone)` (`Sep 15, 2026, 14:30`) or, for a
day-only list column, `formatFacilityDay(value, timeZone)`. A server-computed
facility day string (`YYYY-MM-DD`) goes through `formatDayString`. These read
the zone through `Intl`, so a viewer inside their own daylight-saving change
still sees the facility time; do not swap in `formatInTimeZone`. Input side:
[forms.md](./forms.md#dates).

**Wherever a facility exists, use its clock.** Every time and business date a
record shows, and every new-record default date, reads the record's facility
(or the active facility when the record has none) through the same helpers. A
time of day alone is `formatFacilityClockTime(value, timeZone)` (`14:30`); a
new-record default day is `facilityToday(timeZone)`, never the browser's day.
The browser zone is never used. When the facility cannot be resolved, pass
`UNKNOWN_FACILITY_TIMEZONE` (UTC) explicitly; `timeZone` parameters have no
default, so the fallback is always visible at the call site.

**Exception.** Account security metadata that belongs to
no facility (API keys, connected apps: created, last used, expires) keeps the
viewer's clock via `formatDateTime`.

---

## Missing values

**Never hand-write a missing-value token in a component.** Every formatter
for a recorded value in `@/lib/format-utils` and `@/lib/mass-moisture` absorbs
null itself and returns one of the shared tokens in `MISSING_VALUE`
(`@/lib/copy-utils`), so a component's job is to pass the nullable value
straight through. Formatters for derived figures (`formatCo2e`, `formatTonnes`,
`formatFileSize`) take a number only: when there is no figure the caller leaves
it out or says why. The situations, the reasons and the rule for picking
between them are in [ux-writing.md](./ux-writing.md).

Three seams carry it:

- **Formatters** — `formatMass(kg)`, not `formatMass(kg ?? 0)`. A `?? 0` before
  a display turns absence into a measurement; the only quantities that may
  coalesce are counts. Aggregate with `sumNullable` / `sumNullableBy`
  (`@/lib/nullable-sum`), which returns null when nothing was reported. When a
  readout carries its own unit, suppress the unit with the value
  (`hero-kpi-band.tsx` is the reference) so nothing reads "Not recorded tph".
- **`DetailField` / `DetailPanelField`** (`@/components/ui/detail-panel`) — pass
  the raw nullable `value` plus `emptySituation` when the field means something
  other than "not recorded". The field renders the token in the one placeholder
  treatment (tertiary ink at regular weight, same size and slot as data, plus a
  `data-empty` hook) and reports the field as absent to certification. Passing a
  placeholder string as `value` instead is what makes a missing CERT field show
  a green "satisfied" chip; where the value is a node the field cannot read but
  has already settled (a composed element, a resolved lookup), say so with
  `valuePresent`.
- **Loading is not absence.** A value whose query has not settled passes
  `pending` instead. The field renders the shared skeleton in the value slot,
  keeps its CERT chip neutral, and counts as neither empty nor provided, so a
  field waiting on a second query never reads as an operator omission.
  `valuePresent` covers unreadable values that have settled, never in-flight
  ones. A surface with its own markup (the supplier detail header) resolves
  through `resolveDetailFieldValue` so it inherits the same treatment.
- **`EmptyState`** is for a whole surface with nothing in it, never for one
  field.

`MoistureSplit`'s unresolved state and `MassPair`'s "Not recorded" are the two
worked examples: an absent input stays visible, because dry mass drives
certification readiness. A missing `MassPair` figure renders `body-small`, tertiary
ink, regular weight, with `data-empty` (no mono, no semibold): two full-size
placeholders collide in a stat card. Both labels stay visible.

---

## Component library

**Base UI** ([base-ui.com](https://base-ui.com)) is the headless primitive
library — unstyled, accessible, styled with our tokens. Check it first for any
new primitive (dialog, select, menu). The package is **`@base-ui/react`** (it
was renamed; `@base-ui-components/react` will not resolve):

```tsx
import { Dialog } from "@base-ui/react/dialog";
```

Do not use shadcn or its theming system.

**Phosphor icons** — always the `*Icon`-suffixed export names (`TrashIcon`,
`PlusIcon`); the bare names are deprecated and appear nowhere in this codebase.
Sizes: 16 (small) · 20 (in buttons) · 24 (standalone / StatCard) · 32 (large).
Prefer `weight="bold"`. Icon-only controls always need an `aria-label`.

**The two Phosphor entry points are not interchangeable.** One rule, and ESLint
enforces it (`no-restricted-imports` in `eslint.config.mjs`):

```ts
// Components: always /dist/ssr.
import { CubeIcon, LeafIcon } from "@phosphor-icons/react/dist/ssr";
// Types: only the root exports them, and only as a type-only import.
import type { Icon } from "@phosphor-icons/react";
```

Why each half is load-bearing:

- The root entry's icons are built on `IconBase`, which calls
  `useContext(IconContext)`, and the module it pulls in calls `createContext` at
  module scope. That makes the whole entry client-only, and it fails at **import**
  time, not at render — under the `react-server` condition it throws
  `SyntaxError: The requested module 'react' does not provide an export named
  'createContext'`, which names React rather than the icon you imported. The
  `/dist/ssr` icons use `SSRBase`, which takes no hooks and imports cleanly in
  both environments (verified 2026-07-28 with `node --conditions=react-server`).
  Their prop defaults are identical (`currentColor`, `1em`, `regular`), so the
  only thing given up is an `IconContext` provider — which this codebase has
  never used. The root entry also re-exports the *entire* `/dist/ssr` barrel on
  top of its own, so it is strictly the more expensive import.
- The `Icon` type (and `IconProps` / `IconWeight`) is **not** exported from
  `/dist/ssr`. Asking for it there fails with `TS2724: has no exported member
  named 'Icon'. Did you mean 'XIcon'?`. Take it from the root under
  `import type`, which erases at compile time and so pulls in no runtime module.

Use `Icon` — never a loose `ElementType` — for a prop or lookup table that
holds an icon component (`Record<Kind, Icon>`, `{ icon: Icon }`). `ElementType`
accepts `"div"` and any unrelated component, so it silently permits values that
will not take `size` / `weight`. `src/components/storage-locations/bin-display.ts`
is the reference.

---

## Base components

All live in `src/components/ui/<name>` (lowercase paths — capitalised paths
only resolve on macOS and break CI). Most re-export from the barrel:

```tsx
import { Button, EmptyState, MassPair, Modal, PageHeader, StatCard } from "@/components/ui";
```

The barrel is **incomplete** — `Accordion`, `CertificationFieldTag`,
`DetailPanel`, `LoadingSkeleton`, `Toast` and `DeleteConfirmDialog` are not
exported. Import those from their own path. A
failed barrel import means the component exists elsewhere, not that it's
missing — don't rebuild it.

`@/` already maps to `src/` — `@/src/...` is always wrong.

### Button — `src/components/ui/button`

Always use `Button`; never a raw `<button>` with manual styling.

- **Variants:** `default` · `weak` · `primary` · `accent` · `noOutline` ·
  `destructive` (`--st-bad` outline, for inline and row delete actions) · `danger`
  (`--color-signal-red` filled, 4.8:1 against white text, the confirm button of a destructive dialog).
- **Sizes:** `default` (40px) · `small` (32px) · `large` (48px, 60px at xl) ·
  `icon` (32×32, `p-0`).
- **`busy` is the one sanctioned in-flight convention.** It disables the button
  and renders a leading spinner. Do not hand-roll `disabled={isPending}` plus a
  text swap or your own spinner — `busy` exists to replace exactly that mix.
- **Busy lasts until the result is visible.** When the action ends in a
  navigation, the button stays busy through it: a `window.location` navigation
  holds until the page unloads (`useBusyUntilUnload`, which also drops the hold
  when Back restores the page from the back-forward cache), an in-app
  `router.push` is wrapped in `startTransition` and holds until the route
  renders. Only a failure clears it. The clicked button carries the spinner and
  its siblings are disabled.
- **Exception: listbox rows.** The sidebar organization switcher's options are
  `role="option"` rows (left-aligned text, a trailing icon, 40px, sentence
  case). `Button` imposes `label-button` type, fixed heights and
  `disabled:pointer-events-none`, so these keep a raw `<button>` with the same
  spinner glyph and `aria-busy` as `busy`.
- **Exception: chart segments.** A segment of the credit batch's Biochar in
  Removals bar (`credit-batch-removal-bar.tsx`) that is in no Removal is a raw
  `<button>`: it is a proportional sliver of fill with no label, and `Button`'s
  type, heights and padding would change its width. It keeps the focus ring
  and a 44px tall hit area (`INLINE_HIT_AREA`); segments in a Removal are links.
  The Allocation share bars (`allocation-share-bars.tsx`) are the same case: one
  raw `<button>` per quantity row (caret, bar, figure) with the focus ring and at
  least a 44px tall hit area, because the whole row is the click target.
- **Exception: Used by Show all.** In the read sheets' Used by section
  (`record-used-by-next-step.tsx`) a kind with more than three records ends in
  "and 45 more, Apr 8 to Jun 28" with an inline "Show all" / "Show less". It is
  a raw `<button>` styled as small underlined secondary text, because
  `TextAction`'s mono uppercase label competed with the section's "Open in
  Traceability" link (Kenji, 2026-11-16). It keeps the focus ring,
  `aria-expanded`, `aria-controls` and a 44px tall hit area.
- **Exception: Removal sheet Records.** The credit batch row in `removal-records.tsx` is a
  full-width disclosure row (date range, dry mass, caret, 44px tall). `Button` has no row
  layout (fixed heights, `whitespace-nowrap`, `label-button` type), so it stays a raw
  `<button>` with the focus ring and a 44px row (`min-h-44`). "Show all N"
  is not an exception: it is `TextAction` (`ui/text-action.tsx`), a `noOutline` Button with
  a 44px hit area and its label flush with the text above, mono uppercase like every text
  button ("Show the top N" in the energy record list too).
- **Exception: record sheet Came from / Went to rows.** Each neighbour row in the
  Traceability record sheet (`chain-record-sheet-parts.tsx` `LinkRows`) is a full-width
  row (kind mark, code, figure, caret, at least 44px tall) that moves the focus and the
  sheet. `Button` has no row layout, so it stays a raw `<button>` with the trace tile's
  focus ring (`ROW_FOCUS_CLASS`, `map/trace-tile.tsx`).
- **Exception: delivery Orders rows.** Every order on the delivery form
  (`delivery-line-row.tsx`) starts with a full-width disclosure header (code and
  product, plus bin and wet mass while closed, at least 56px tall) that opens or closes
  it. `Button` has no row layout, so it stays a raw `<button>`. The keyboard opens and
  closes the order through the chevron in the header's action column, which keeps the
  focus ring, so the header itself is `tabIndex={-1}` with no ring.
- **A confirm dialog keeps its label.** `DeleteConfirmDialog` and
  `ConfirmActionDialog` show the spinner through `busy` and never swap the text
  ("Deleting...", "Submitting…"); Cancel is disabled and Escape, the backdrop
  and the X are held while it runs. A delete that returns to a list stays open
  and busy until that list has rendered, and its success toast arrives with the
  list: call `useNavigateWithToast().navigate(href, message)` and pass
  `isPending={mutation.isPending || navigation.isPending}`. Never toast, close
  the dialog and then push. Deletes that stay on the page toast as the request
  returns.
- **Quiet icon button:** spread `ICON_BUTTON_TOUCH_PROPS`
  (`src/components/ui/touch-target.ts`; see the touch-target bullet under
  "The invariants that break code silently") with `variant="noOutline"` (or `variant="destructive"` for a
  delete row action) and an `aria-label`. `size="icon"` is a 32px
  square by default; `ICON_BUTTON_TOUCH_PROPS` adds the 44px hit area.
- There is **no `asChild` / Slot polymorphism** — `Button` is a plain
  `forwardRef` over `<button>`. To style a link, style the `<Link>` directly.
- Disabled is `disabled:opacity-40`, handled by the component.

### Modal — `src/components/ui/modal`

Built on Base UI `Dialog` (same primitive as `SlideOverPanel`) so the app
speaks one dialog library. Compose it for every centered dialog — you get the
built-in close button, ESC dismissal, focus trap, scroll lock, and focus
restore for free.

- Centered dialogs sit one overlay tier above side sheets. This lets a dialog
  opened from a sheet dim the sheet as part of its underlying context. Keep
  this ordering in the shared `--z-layer-sheet-*` and `--z-layer-dialog-*`
  tokens; feature components must not set their own competing layers.
- **Titles clear the close button by themselves.** `Modal` pads the heading named by `ariaLabelledBy` at its inline end with the close button's width plus a gap (`--spacing-32` + `--spacing-8`). Give the title an id and pass it; never add `pr-*` to a title. A dialog named by `ariaLabel` passes `titleId` for the same clearance, so its accessible name stays as is.
- Width tokens: `sm` 400px (confirmations) · `md` 560px (default: forms,
  wizards) · `lg` 720px (dense forms) · `xl` 880px (rich content). All are
  full-width below `sm`.
- **`FormDialog`** (`src/components/ui/form-dialog.tsx`) wraps `Modal` for
  dismissible forms. It shares `DiscardChangesDialog` with `EntitySideSheet`.
  Forms pass their RHF `control` and submitting state to `FormActions`; each
  form reports separately, so saving keys cannot clear an unlinked project
  draft in the same registry dialog. Cancel, Escape, backdrop and the close
  button all warn before discarding and hold while a save is pending.
- **Dialog actions sit bottom left, primary first, then secondary** (Delete,
  then Cancel). One style in every dialog: the main action is filled (`primary`,
  or `danger` for Delete, Revoke, Disconnect and Discard) and the secondary
  (Cancel, Back, Keep editing, Close beside an action) is `weak`. Never two
  outlined buttons, and never a custom red class. Where it is easy, records a dialog names link to the record
  through its deep-link helper; reuse `SheetLinkRow` (`@/components/ui/sheet-link-row`).
- A dialog that lists records uses `md` width. Its text has hierarchy (a short
  heading, then grouped lines), never one paragraph. Archived children sit
  behind a collapsed toggle as compact rows, not full cards.
- **`dismissOnClickOutside={false}`** for multi-step workflows where a stray
  backdrop click would discard in-progress work. Close button and ESC stay live.
- **`dismissible={false}`** only while an irreversible request is active. It
  disables the close button, Escape, and backdrop dismissal until the request
  settles. Do not use it to trap operators during ordinary form editing.
- **Accessibility is enforced, not suggested:** Modal dev-warns at runtime when
  neither `ariaLabelledBy` (preferred — id of a visible heading) nor
  `ariaLabel` is passed.
- Pass `contentClassName=""` to opt out of the default `p-24` when children
  render an edge-to-edge header and own their own spacing.
- The certification area's single confirm gate is `ConfirmActionDialog`
  (`src/components/certification/confirm-action-dialog.tsx`) — reuse it there
  instead of hand-rolling.

### Choice controls — `src/components/forms`

Three ways to pick one of a few options. Choose by what the choice does.

| Control | Use when | Examples |
|---|---|---|
| `ChoiceCardGroup` | The choice has a consequence the operator should read before picking: 2 to 6 options, each with a one-line caption and optionally a small drawing | evidence method, GIS boundary entry, stock mode |
| `SegmentedControl` | Short, equal options that read as a mode: 2 to 5, labels only | loss / count, storage type, run status, severity, order packaging |
| `FormSelect` | Hard-coded lists and secondary enum fields | category, units |
| `EntitySelect` / `FormEntitySelect` | Lists of user data, with search from six options | storage bins, customer locations, deliveries, registry projects and templates |

A one-option enum is a fixed value, not a control.

Both controls are native radios in a `fieldset` with an `sr-only` legend, so
the browser gives one tab stop and arrow keys that move and select. Do not add
`role`, `tabIndex` or key handlers. The selected option carries a check glyph
plus a heavier border (not colour alone; both survive forced-colors).
Unselected segments are bordered too, so they read as clickable. Wire them
like `FormSelect` (`{...register("field")}`) or controlled
(`value` + `onValueChange`). Inside a `FormField`, give the control the same
`id` and pass `legend` for the accessible name: the visible label stays
`FormField`'s.

Cards size to their group, not the viewport (CSS container queries): one
column below about 272px, two columns above it (art beside the text from
352px, hidden below), three at about 544px for three or more options with the
art above the text, all rows equal height. Sheets
are 360 to 640px wide, so give a card group the full row (`md:col-span-2` in a
two-column grid) or it stacks. Write the consequence as the card caption, not
as helper text. Art is a drawing from the illustration set at card size
(see [Illustrations](#illustrations--srccomponentsuiillustrations)). Either
every card in a group has one or none does.
Wide art (stock mode, 112x44) uses `stackArt` to sit above the text at every
width. It is the one exception to monoline: filled grains in three fixed batch
tones (`--stock-batch-*` in `globals.css`). It can play a loop on card hover and focus through CSS in
`globals.css` ("Stock mode art"), gated by `prefers-reduced-motion`; the
settled state is the static drawing.
Options with long titles pass `stackNarrow`: two-up options stay in one column
until the group is about 24rem wide (a phone shows one column, a sheet or page
column two).

The old `RadioCardGroup` is gone; `ChoiceCardGroup` replaces it. The sr-only
input is not the touch target: the whole label is, and `SegmentedControl`
segments are at least 44px tall.

### Before and after

A value change (bin moisture reset, stock preview, correction) is two blocks
with an arrow between them: before on the left, arrow, after on the right.
Never write it as a sentence. A short heading may introduce the pair.
Unchanged values ("30% → 30%") are not shown.

### Consistency across sibling surfaces

A style change reaches every sibling surface of the same kind (all table
headers, a whole page's chrome) in the same PR, so no screen is left in two
type systems. Put risky surfaces, such as the dashboard, in a last commit that
can be dropped on its own.

### Illustrations — `src/components/ui/illustrations`

A small set of monoline drawings, one per thing an operator picks or has none
of yet: evidence methods, GIS entry, sampling, and the core records (storage
bin, reactor, facility, delivery, customer, supplier, feedstock, order, biochar
product, credit batch, sample, members, invitations). They are decoration
(`aria-hidden`); the text next to them carries the meaning.

**Where they go.** Three places, nowhere else, plus the dashboard scene below.

- Choice cards (`ChoiceCardGroup` `art`), at the default card size (56px wide).
  If one card in a group has a drawing, all of them do.
- The top-level "No X yet" empty state of each record the set draws, at
  `ILLUSTRATION_SIZE.empty` (96px) in the `EmptyState` `icon` slot. Lists the
  set doesn't draw yet (removals, formulations, feedstock types and others)
  keep Phosphor until a drawing exists. The filtered branch of the same empty state keeps
  its Phosphor icon, so the `icon` prop switches with the title. Error states,
  filtered states and nested `padding="sm"` empties never get a drawing.
- Onboarding: the setup-in-progress state. The dashboard guide carries welcome copy in its header.

The dashboard stage band has its own drawing, not one from the set: a landscape
from supplier to field (`components/dashboard/scene-landscape*`), drawn in the
same monoline style at band size, `aria-hidden`. Each stage owns a ground lot
(`data-art-lot`) that lights in `--clr-purple-5` with its column; the stations
never move and nothing covers the drawing. Phones get no scene.

Everything else (buttons, table rows, KPI cards, nav) stays on Phosphor.

**Style.** Every drawing sits on a 56x40 view box inside `IllustrationFrame`:
flat front view, `currentColor`, round caps and joins, no fills except the
small solid dots (`Dots`) for grains, corners and hubs. The frame holds the
on-screen stroke at 1.5px up to 80px wide and 2px above that, so a drawing never
turns heavy when scaled. An optional half-opacity ground line (solid, or dotted
for a road) sits at y 37. Keep lines from crossing where you can: the flames
stand on the kiln rim's back edge, the wheels hang below the chassis. Every coordinate is a named constant.
The stock mode art (`stock-mode-art.tsx`) is the one older exception, wider and
with tinted grains.

**Motion.** Hovering the host plays a short loop: the choice card's label, or
any element with the `illo-host` class. `EmptyState` is a host. Keyboard focus inside the host plays it too, and a disabled card
stays still. Wrap the moving part in `<Motion kind="…">`. The kinds are `bob`,
`rise`, `flicker`, `sway`, `pop`, `drop`, `lift`, `draw` (give the path
`pathLength={1}`) and `stamp`. The dotted ground scrolls on its own. `delay`
staggers sibling parts. A card-size drawing plays only its key part, the one
part per drawing without `largeOnly`. Large drawings play every part. The
keyframes live in `globals.css` under "Illustrations", behind
`prefers-reduced-motion: no-preference`, and they are CSS only: no state, no
`useEffect`. Each keyframe starts and ends on the settled drawing, so leaving
the host snaps back to the static picture.

**Adding one.** Draw it in the file for its group (`site-art.tsx`,
`field-art.tsx`, `record-art.tsx`, `entity-art.tsx`), export it from `index.ts`
and bump the count in `illustrations.test.tsx`. The test checks that each
drawing is decorative, keeps its stroke weight at both sizes and has a part
that moves at card size. Check it at 56px and 96px beside its neighbours
before wiring it: at card size a detail under about 3px turns into a blot.

### AuthResult — `src/components/auth`

The one outcome screen for auth pages (check your email, email verified, verification failed, invitation not usable, password reset done). `tone` is `pending`, `info`, `success` or `error` and picks the 32px glyph and tint; one title, one message (the only announced part: `alert` for errors, `status` otherwise). `actions` are full-width buttons or `AuthPrimaryLink`; `footer` is quiet navigation (`AuthLink`) and always last. `framed={false}` drops the page card and renders the title as an h2, for use inside a card that already has an h1.

### Other primitives — intent only, props at source

- **`EmptyState`** — the shared dashed empty/zero-data card. Every empty and
  filtered-empty state uses it; **never a bare `<p>`**. Padding tiers: `lg` and `md` keep a
  `title-heading-3` title; `sm` (nested empties inside a section or card) renders its title as
  `body-lead font-medium` (20px, the section title style) so it never outranks the section
  title above it. Icon sizing is
  caller-owned. The "No X yet" state of a record the illustration set draws
  carries its drawing at `ILLUSTRATION_SIZE.empty` (see Illustrations); every
  other branch keeps a Phosphor icon. Two copy rules, both load-bearing:
  - **The zero-state CTA is `Create your first <entity>`, never a copy of the
    `PageHeader` button.** Both buttons render at once on an empty list, and two
    controls with the same accessible name break `getByRole("button", { name })`
    in Playwright — the header keeps `New <entity>`, the card invites.
  - **`description` is for the filtered-empty branch**, where it says how to get
    back ("Try clearing your search."). On the zero state, pass a line that says
    what the entity *is* or omit it — "Create your first X to get started" only
    repeats the button.
- **`SelectFacilityEmptyState`** (`src/components/navigation`) — the *no
  facility chosen* state. Do not branch `EmptyState` copy on `facilityId`;
  this component exists so every first-run screen speaks with one voice.
  Facility-scoped pages early-return `container-max page-shell` + `PageHeader`
  + this, and gate the query `{ enabled: !!facilityId }` — skipping the gate
  fires an unscoped query.
- **`StepFlow`** — step rail + content slot + pinned footer. Deliberately dumb:
  **StepFlow never validates**; the parent owns the active index and gates
  forward progress by disabling its own Next button. Below `sm` it shows the
  current step only (its number, its label and "Step 2 of 3" under it), in both
  orientations; the full rail returns from `sm` up. The rail's jump back is then a
  desktop affordance, so a flow that relies on it carries a footer Back for
  phones (New Removal's submit step does, `sm:hidden`).
- **`StatCard`** — the one KPI card. **Always carries a 24px Phosphor icon.**
  `value` accepts a `ReactNode`: use the default `valueLayout="headline"` for a
  single scalar or short text value, and `valueLayout="breakdown"` for a
  structured comparison such as `MassPair`. Breakdown layout gives the value
  the full card width and does not apply headline typography to its children.
  Optional `sparkline` slot takes any node. A card fed by a server stats query
  passes `isError`; it then shows "Could not load" and "Reload the page to try
  again" in headline layout instead of a value that was never computed.
- **`MassPair`** — the shared wet/dry comparison for KPI cards and dense table
  cells. It keeps both labels visible, renders a missing value as "Not recorded"
  in the small placeholder style (`body-small`, tertiary ink, regular weight,
  `data-empty`), and keeps both figures in kg with up to one decimal. Use the default summary
  variant in `StatCard valueLayout="breakdown"`; use `variant="compact"` with
  `layout="stacked"` in table cells. Its figures own their mono numeric style;
  do not wrap them in a body typography class.
- **`ListPagination`** — same rows-per-page + first/previous/next/last contract
  as `DataTable.Pagination`. Facilities and Credit Batches are the sanctioned
  KPI-rich card-list hubs; ordinary entity lists stay data tables.
- **`PageHeader`** — mono uppercase area eyebrow → `title-heading-2` title →
  optional one-line subtitle → actions. `area` sets the eyebrow text and ink;
  `eyebrow` overrides the text; omit `area` for pages outside the nav groups
  (Traceability). **A list-page subtitle stays only when it says something the
  title does not**: scope, what is counted, or a constraint the operator must
  know. One line, sentence case. Test: delete it; would anyone miss it? Good:
  "Deliveries of the last 90 days, newest first" under "Deliveries". Filler:
  "Manage your orders" under "Orders".
- **`DropdownMenu` / `RowActionsMenu`** — `RowActionsMenu` is *the* single
  row-action pattern for table and card lists: a quiet ⋮ per row, verbs in the
  menu. A clickable `DataTable` marks its code or name column
  `meta: { recordLink: true }`; that cell is the record link, the only
  keyboard / screen-reader target, and the column cannot be hidden (it is the
  one way in without a pointer). With `getRowHref` (the list's deep link, e.g.
  `?customer=<id>`) it is a real `<a href>`: a plain click opens the sheet in
  place, modifier and middle clicks open the deep link in a new tab. Without
  one (reactors, formulations) it is a link-styled button. Never mark a column
  whose cell renders its own controls; a line that needs its own link (the
  Removal's registry record) goes in `meta.recordLinkDetails`, which renders
  under the record link and outside it. Rows and mobile cards carry no role or
  `tabIndex`; a whole-row click is a pointer-only convenience. It opens
  the detail side sheet everywhere; explicit "View" buttons are retired (detail routes become an "Open details" item).
  `destructive: true` for irreversible actions only — **archive, restore, and
  unlink are reversible and stay neutral.** The wrapper stops propagation so
  menu clicks never fire the row click.
- **`Card`** (compound: `Card.Root` / `.Content` / `.Header` / `.Title` /
  `.Icon` / …) — a general-purpose panel with the shared recipe, used on the
  admin page. `Card.Root` defaults to `padding="none"` and `radius="none"`.
  For entity lists, use the Entity Card pattern below instead.

### Wet mass, moisture, dry mass

One vocabulary and one visual system for unmixed materials, all from `@/lib/mass-moisture`
(`splitWetMass`, `formatMoisturePercent`, `formatSplitMass`, the
`*_FIELD_LABEL` constants), `MoistureSplit`
(`@/components/ui/moisture-split`), and `MassPair`
(`@/components/ui/mass-pair`). **Never retype a moisture label, re-derive the
split inline, or format a percentage by hand.**

Blended biochar products use `ProductCompositionPreview` instead. The product
form and the product read view pass `components` built by
`biochar-products/product-composition-components.ts`: dry biochar, each
ingredient's solids, one pooled water part and water added, so both surfaces
split by one rule (the read view freezes each ingredient at its saved dry
snapshot and reads at save precision). A surface that only knows the tracked
dry biochar (an application) gets that against one `Ingredients + water`
remainder. Show measured finished-product moisture separately as delivery
evidence; never use it to recalculate a composition mass.

Where a surface knows where every part came from, the composition is drawn as
a **`MassFlowSankey`** (`@/components/ui/mass-flow-sankey`) instead of the bar:
the product form and read view pass `sources` (each input with its own parts,
from `productFlowSources`), and the product regroups the bands by kind beside
its node, each part named with its mass and whole-number share ("Dry biochar
270 kg (45%)"). The production run's process flow uses the same component:
source bin, reactor, destination bin, with water driven off and conversion loss
as exits that rise and fade, and water taken up as an inflow in added-water
purple. An inflow mirrors an exit: it runs in from the left just under the band
arriving at a last-column node, fades in as it rises into its segment, and
carries its label under its faded far end; stop labels step clear of both.
The Sankey keeps the moisture split's fills (plum
dry, hatched water, purple added water, entity accents for ingredient solids,
bands at a lighter tint), draws at the measured container width so labels stay
14px and 12px on a phone, and keeps every name and figure as HTML text. It is
drawn only on a complete basis; until then the block shows its unresolved state.

- **Moisture is wet basis everywhere** — `water / wet mass`, 0–100. The
  ambiguity with dry basis is resolved once, in `MOISTURE_BASIS_HINT`, which
  `MoistureField` attaches to every moisture input.
- **`MoistureSplit` variants:** `detail` (bar + key line + (i) + formula
  sentence; forms and read side sheets) · `compact` (figures + bar + one line) ·
  `inline` (text only; table cells, option labels). The `detail` surface carries
  **no card, no frame and no tinted panel**: the bar sits directly under the
  wet-mass and moisture inputs it describes and moves as they change, with one
  key line of swatches under it ("Dry 3,200 kg", "Water 800 kg") and an (i)
  as its last item, so it wraps with the key. The (i) opens the `CompositionLedger` and the provenance `note`;
  the derived wet-basis formula stays inline in one sentence ("Dry = wet × (1 -
  moisture). 4,000 kg × (1 - 20%) = 3,200 kg."); a stored dry mass has no inline
  line, its sentence sits in the (i) after the ledger. `calculation={false}` drops the
  (i) and the sentence where the host surface owns the explanation (the stock
  movement card: its (i) holds the FIFO draw, so the split contributes bar and
  key line only). The bar names **dry solids**, not the tracked quantity: a blended
  product bin holding 84 kg of dry solids holds 70 kg of dry biochar, and both
  masses appear on the same card. Missing moisture renders
  an explicit *unresolved* state (hatched dashed bar, "Moisture not recorded"),
  never nothing — dry mass drives certification readiness, so its absence has
  to be visible.
- **The bar is area-neutral**: solid `--clr-dark-purple-80` for dry matter and
  the `.moisture-water-hatch` void for water already present. When an operator
  records a positive amount of added water, a third segment uses solid
  `--color-moisture-added-water`, and the key line gains that swatch plus the
  final moisture, while the bar still distinguishes the original water from the
  added water. The ledger total is the final wet mass. It does **not** take the records/setup/partners
  accent, so the same moisture concept reads consistently across every area.
- **Split figures are always kg** (`formatSplitMass` and `MassPair`), never the
  auto-tonne `formatMass`: 1,500 kg at 2% moisture is 1,470 kg dry, and in
  tonnes both round to "1.5 t", claiming no water was removed. The rule also
  applies to large KPI pairs: never switch wet and dry independently, because
  mixed units and collapsed precision break direct comparison.
- Read side-sheet sections mirror the form: wet-mass and moisture stay
  `DetailPanelField`s; the split goes in the section's `content` slot and
  carries the dry mass. Do **not** add a separate "Dry Mass (derived)" row.

Mass formatting more broadly: `formatMass` (auto-tonne, for a lone mass in a
table or KPI) · `formatMassKg` (fixed kg, for related figures that must stay
comparable; saved-record read views pass `{ digits: MASS_KG_STORAGE_DECIMALS }`
from `@/config/numeric-storage` so a mass reads at the precision it was saved
at) · `formatPercent` — all in `@/lib/format-utils`. The local `formatMass`/`formatKg`
copies that shadowed them were removed; don't reintroduce one by copying a
neighbouring component. A local helper is only acceptable when it formats a
different quantity and is **named apart** so it cannot shadow the shared one —
`formatSharePercent` in `formulations/formulation-form.tsx` is the one example.

### EntitySideSheet mounting rule

`EntitySideSheet` must be **always mounted with a controlled `open` prop** —
conditional rendering skips the slide animation entirely (it mounts
already-open and unmounts instantly):

```tsx
// ✅ animates in and out
<EntitySideSheet open={!!sideSheet} onOpenChange={(o) => !o && closeSideSheet()}
  mode={sideSheet?.mode ?? "create"} … />

// ❌ no animation
{sideSheet && <EntitySideSheet open … />}
```

Derive title/subtitle/sections/form props with optional chaining + fallbacks
(see `order-list.tsx`), and keep `key={entity?.id ?? "create"}` on the form.
**`size` defaults to `"wide"`**, not `"default"` (`narrow` | `default` | `wide`
| `full`).

---

## Canonical Page Shell

The single anatomy for every routed page — list, rollup, and detail alike.
Reference implementations: `facility-list.tsx`, `reactor-list.tsx`,
`order-list.tsx`. **A main return that deviates from this shell is a bug**
(the early-return exceptions below are not deviations).

Routes themselves are 5–10 line server wrappers — `src/app/(app)/orders/page.tsx`
renders `src/components/orders/order-list.tsx`. The shell and all state live in
that `"use client"` component, **not** in `page.tsx`. Records open in their
list's side sheet; detail routes only redirect there
(`production-runs/[id]/page.tsx`).

**Routed record pages** are the exception, for a record whose work outgrows a
sheet: today only the credit batch (`credit-batches/[id]`, epic #1136). The
route org-scopes the record and answers `notFound()` for another organization
or a `?facility=` naming another facility, then renders one client component
in the same `container-max page-shell`. It opens with a back link to the list,
a `PageHeader` titled with the record code (no subtitle), one state-driven
primary action, Edit (the edit form in an `EntitySideSheet` over the page) and
a ⋯ menu holding delete. Sections are tabs in `?tab=` (the first tab stays out
of the URL); the tab row scrolls inside its bar on phones. The list's sheet
stays as a preview whose lead footer action opens the page
(`viewPrimaryAction`), and every deep link to the record goes to the page.

```tsx
<div className="container-max page-shell">
  {/* 1. Header — area eyebrow → title → optional subtitle (only if it adds information) → actions */}
  <PageHeader area="records" title="Orders" actions={<Button …/>} />

  {/* 2. KPI strip — StatCards, every card carries a 24px Phosphor icon */}
  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-24">
    <StatCard title="…" value={…} icon={<PackageIcon size={24} weight="bold" />} … />
  </div>

  {/* 3. Content — DataTable (framed panel) / card grid / panels */}
  <DataTable … emptyMessage={<EmptyState padding="md" … />} />
</div>
```

- The **main return** is always `container-max page-shell` — **no custom page
  padding.** Two sanctioned exceptions, both early returns before it: the
  no-facility state (above) and the query-error state, which is
  `<div className="container-max py-32"><ServerError … /></div>`
  (`ServerError` lives in `@/components/forms`, not `ui/`).
- `page-shell` (defined in `globals.css`) is the flex-column vertical rhythm
  and scales gap + vertical padding responsively (20px mobile → 24px ≥768px →
  32px ≥1024px), so pages don't carry a fixed 32px gap on phones.
- KPI strips: `gap-24` grid, `md:grid-cols-2` with `lg:grid-cols-3` (3 cards)
  or `lg:grid-cols-4` (4 cards).
- Tables/panels never sit flush on the warm field — use the `--panel-*` recipe.
- Side sheet footer (view mode): the sheet's actions first at natural width,
  bottom left (primary Edit, then a destructive one), then `Close`
  (`variant="default"` in `SlideOverPanel.Close`) last. A sheet with no action
  keeps a footer with Close alone. The header X and Escape stay. The read-only
  edit footer (record turned Sent mid-edit) is `Back to view` alone: full
  width on phones (below `sm`, `max-sm:flex-1`), natural width from `sm` up.
  Never `flex-1` or `justify-stretch` in the view-mode footer. Edit and create
  mode use `FormActions`.
- Side sheets: header title = entity code (or `Create X` in create mode — **no
  filler subtitle in create mode**); view/edit subtitle = the identifying
  secondary. **Storage bins invert this**: the name is the title and the code
  the subtitle, because a bin's code is a lookup key for evidence and exports
  while its name ("North hopper") is what operators say and search for. **Named
  credit batches** are the other exception: the sheet title is the name, and the
  code stays in the page header, the read sheet's Code row and the timeline hover
  card (see [design-decisions.md](./design-decisions.md#credit-batches-and-locks)).
  Follow the code-first default everywhere else. Edit sections use `FormSection`; read sections use `DetailSection`
  through the shared `DetailSpine`, with matching titles, order, and grouping.
  The read rail is numbered only when the paired edit form uses `FormSpine` —
  see [forms.md](./forms.md). The panel is `w-full` below `sm`, then
  locks to its size token. `DetailRow` pairs stack below `sm`, side-by-side at
  `sm`+.

### Content measure inside the page shell

The page shell stays at the canonical container width. Opt in at the content
block that needs a shorter scanning line:

- **`.content-measure-form`** — full-page and direct/admin data-entry forms.
  It is fluid up to the shared form measure (560px) and remains left-aligned in
  page flow. Do not add it redundantly inside `EntitySideSheet`, `Modal`, or
  auth cards; those containers already own their width.
- **`.content-measure-preview`** — form-like summaries and readable previews
  that need more room than inputs, including compact tables that belong to the
  preview. It is fluid up to the shared preview measure (960px) and remains
  left-aligned.

Apply either utility to the complete semantic block, not individual fields or
paragraphs. Data tables, dashboards, routed list content, list/card grids, KPI
bands, traceability, and schema explorer surfaces retain the canonical page
width. Never constrain all `<form>` elements globally.

**The one sanctioned exception is the Dashboard**: it keeps the container/gap
shell but opens with a display headline ("Dashboard" as `title-heading-2`, an
"Updated 18:37" line, no eyebrow) instead of `PageHeader`, with the credit
batch filter (`DataTable.FilterSelect`) top right. Its KPI strip is the 4-cell
**HeroKpiBand** (one ink-bordered strip, not iconed StatCards), then the stage
band (`components/dashboard/stage-band.tsx` over the landscape scene). No other
page gets a display headline. Its To do, Bins and Recent activity rows are one
line each, except that a Bins row carries a second caption line with the bin
kind and what it holds ("Feedstock bin · Forestry waste"), dropped when it
repeats the kind or the name.

### List-page idiom — copy `order-list.tsx:120-349`

Fifteen list components share one shape. Copy it rather than re-deriving:

- **State:** a single `sideSheet: { entity, mode } | null` with
  `openCreate/openView/openEdit/closeSideSheet` — not separate
  `isCreateOpen`/`editingX`/`viewingX` flags, which don't compose with
  `onModeChange`. Plus `searchQuery`, per-column filters, `currentPage`/
  `pageSize`, `hasActiveFilters`, `clearFilters`.
- **Entity-data loading is prop-driven.** Continue to pass `isLoading` to
  `DataTable` and each `StatCard`, and pass `isError` from the stats query so a
  failed load never reads as zero; nested tables use `LoadingSkeleton`. Do not
  add a shared `(app)/loading.tsx`: a parent Suspense fallback can replace a
  detail route's canonical `not-found.tsx` response. If server-render latency
  needs a route fallback, add the narrowest leaf `loading.tsx` and verify that
  malformed, absent, and foreign-organization detail IDs still return the
  designed 404.
- **Mutations:** `toast.success(...)` on success; **failures go to local error
  state rendered as `<ServerError>` inside the sheet**, which stays open.
  `toast.error` is for non-form actions only — a form error in a toast lands
  far from the field that caused it.
- **Destructive confirm** is `DeleteConfirmDialog`
  (`@/components/ui/delete-confirm-dialog`), driven by a `deletingXId` state.
  Never hand-roll a `Modal` for this. Pass `width="md"` when it lists records.
  A delete the server refuses as in use is not an inline notice: the confirm
  dialog gives way to `InUseDeleteDialog` (`@/components/ui/in-use-delete-dialog`)
  with "Archive instead" first and "Cancel" after. Omit `onArchive` where
  archiving would be refused too; it then shows only "Close". Customer saved
  locations archive an in-use location automatically on Delete (see
  design-decisions "Saved locations: Delete only").
- **Toolbar controls are deliberately raw**: a hand-rolled `h-40` search
  `<input>` and plain `<select>`s, both needing `aria-label` — not `Input` or a
  Base UI Select. `<DataTable.Toolbar>` / `<DataTable.Pagination>` go in as
  children; server-paginated lists use `manualPagination` + `pageCount` +
  `pageIndex`.
- **Cells stay quiet.** Show the name the operator knows (the bin name, with
  the code as the fallback), with no decorative icon in a value cell and no
  grey second line that only repeats a code or a category. A second line is
  for a second fact: the dry mass of a `MassPair`, the location under a
  customer, the reporting window under a Removal code. A Sent record shows
  the lock icon right before its code (`recordLockTitleMark` on
  `meta.recordLinkBefore`), with no lock column and no slot kept for unsent
  rows; Open and In use show nothing in a list.
- Call `useOpenCreateIntent(openCreate)` on any list with a create sheet — it
  powers `?create=true` deep links from the sidebar's "New X" actions.

---

## Entity Card pattern

All biochar entity cards (Facility, Credit Batch, Application) are hand-rolled
to this shape. **Storage bins are the one exception**: the storage board draws
each bin as a silo tile (`storage-bin-tile.tsx`) with a fill gauge on its left
edge, so a wall of tiles reads as a bar chart of the facility. It keeps the
`<article>` + `RowActionsMenu` + no-radius contract and drops the rest.

```tsx
<article
  className="flex flex-col border border-[var(--color-border-secondary)] bg-[var(--color-background-white)] transition-colors hover:border-[var(--color-border-primary)] cursor-pointer"
  onClick={() => onView(entity)}
>
  <div className="flex flex-1 flex-col gap-16 p-20">
    {/* code badge in the area accent + secondary info */}
    {/* <h3 className="title-heading-3"> title */}
    {/* <div className="grid grid-cols-3 gap-12"> metrics */}
  </div>
  <div className="flex items-center justify-between gap-12 border-t border-[var(--color-border-tertiary)] px-20 py-12">
    <span className="body-caption text-[var(--color-text-tertiary)]">{footer}</span>
    <RowActionsMenu label={`Actions for ${entity.code}`} actions={[…]} />
  </div>
</article>
```

Rules: no border-radius · `border-secondary` default, `border-primary` on hover
· body `p-20`, footer `px-20 py-12` · 3-column metric grids are
`grid grid-cols-3 gap-12` · metric labels `body-caption`, values
`title-heading-3` · code badges use the area accent · actions go through
`RowActionsMenu`.

Other fixed spacings: auth-page card padding `p-32` · label→input `mb-6` ·
header→content `mb-32`.

---

## Forms

Form behaviour is owned by [forms.md](./forms.md): react-hook-form + Zod
resolver, `FormSection` / `DetailSection`, the section rhythm, explanations
behind an (i) and derived blocks, and the `@/schemas/helpers` numeric
helpers. This doc owns only the form type set, lines and spacing
([above](#form-type-lines-and-spacing)).

Explanation opens from an (i); only the lines forms.md names stay inline: see [forms.md](./forms.md#explanations-behind-an-i).

## Naming, file structure, React rules

Owned by [code-style.md](./code-style.md). Note that `ui/` components are
**named exports over `React.forwardRef`**, not default exports.
