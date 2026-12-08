# Traceability

How the Traceability page resolves and renders chain-of-custody: the credit-batch
roll-up, the single-application drill-down, the Flow / Map / Sankey / Trail
readings, and the batch Activities segment. Read this before touching anything under
`src/data-access/chain-of-custody*`, `src/lib/chain-of-custody/`, or
`src/components/chain-of-custody/`. For "why credit-batch anchored" see
[ADR 0011](adr/0011-credit-batch-anchored-chain-of-custody.md).

## Chain and membership

```text
Feedstock(s) + Reactor -> Production Run -> Product layer(s) -> Delivery -> Application
                                                              ^
                                                        Formulation order
                            ^ (× N members)
                        Credit Batch
```

**Credit-batch membership is by production run** (`credit_batch_production_runs`),
never by application — a credit batch is a production cohort
([ADR 0014](adr/0014-credit-batch-as-production-cohort.md),
[ADR 0016](adr/0016-credit-batch-is-production-batch-production-process-scopes-sampling.md)).
Applications are derived *downstream* from the member runs. Querying
application → batch directly gives the wrong set.

If a link is missing the page still renders the available lineage and shows a
warning card explaining where the rollback stops.

**Roll-forwards** fill the other direction: one per member run, walking run →
product layers (`biochar_product_source_allocations`) → deliveries (the run's own
share of each shipped layer from `output_stock_run_allocations`, reversals
netted, so a blended product never credits one run with another's biochar). The
facts load inside the consolidated roll-up loader
(`loadCreditBatchRollups(..., { includeRunForwards: true })`, via
`credit-batch-run-forward-facts.ts`); `chain-of-custody-roll-forward.ts` only
projects them. A batch
with no application yet therefore still renders Flow and Map, ending wherever the
biochar is now. The client merges roll-forwards **after** the rollbacks and only
adds nodes and edges the rollbacks lack, so applied masses are never summed with
drawn or shipped masses. Sankey stays application-scoped and shows a message
until something is applied.

## Invariants

- **Credit-batch roll-up and accounting reads go through
  `src/data-access/credit-batch-accounting.ts`.** Its internal lineage walk is
  the single set-based implementation (three queries regardless of
  batch/application count). `loadCreditBatchRollups()` returns batch identity,
  lineage, and applied-weight facts for shallow consumers such as traceability,
  detail, and certification context; `loadCreditBatchAccounting()` adds sample
  chemistry and CO₂e preview assembly for full accounting consumers.
  `chain-of-custody-batch.ts` projects the traceability payload (rollbacks and
  roll-forwards) from the shallow loader instead of resolving lineage itself. Do not recreate the deleted
  `credit-batch-lineage-facts.ts` or `credit-batch-previews.ts` seams, and do not
  thread preloaded facts through public signatures; either move a projection into
  the consolidated module or call the appropriate loader.
- These data-access modules guard with `requireOrgScope(ctx)` (org-scoped tenancy,
  [ADR 0010](adr/0010-shared-schema-org-column-tenancy.md)) — **not** the route-level
  `requireAuth()` — and **every** join predicate, leftJoins
  included, additionally carries `eq(<table>.organizationId, ctx.organizationId)`.
  Omitting the per-join org predicate is the default mistake here.
- Production-run dates come from `productionRunDateExpr(ctx.organizationId)`
  (`src/data-access/production-runs/date-expr.ts`), the facility-local start day. New lineage
  queries that skip it sort and display inconsistently with the rest of the app.
- `src/lib/chain-of-custody/sankey.ts` and `lineage-facts.ts` must stay pure and
  dependency-light (no data-access, no `"use server"` imports) so they stay
  unit-testable. The narrow structural params in `lineage-facts.ts`
  (`MassBalanceLineage`) exist for that reason; widening them to DA row types
  breaks the contract.
- `extractLineageFacts` walks the lineages once for both `buildBatchSankey` and the
  waterfall. It mirrors `buildMassAccounting`'s walk but keeps **full** run
  masses rather than attribution fractions — the exits, not fractions, account for
  mass that never reached this batch's applications. Not interchangeable.

## Anchors and readings

Header: one **command bar** (`traceability-header.tsx`) — page eyebrow, a
**credit batch dropdown** (`batch-picker.tsx`), a **production-run filter**
(`run-picker.tsx`) whose options derive from the loaded batch's rollbacks and
roll-forwards (so runs with nothing applied are listed), never an unscoped fetch, the back-to-roll-up button, the kg/% and view segments, and
the facility code. The run filter narrows the whole roll-up (Flow, Map, and a
client-side recomputed Sankey — every figure derives from the filtered lineages)
and deep-links as `?run=`.

Batch selection is remembered per facility in localStorage under
`noma:traceability:selected-credit-batch:<facilityId>` (`creditBatchStorageKey`),
with resolution precedence `url → application → remembered → first → none`
(`CreditBatchSelectionSource`, `use-credit-batch-card-selection.ts`). Stale
remembered ids fall through; standalone `?application=` deep links stay
application-only. With both `?batch=` and `?application=` the page is a drill-down
inside batch context, with a "Batch roll-up" button back.

- **Credit batch (roll-up)**: segments `Flow | Map | Sankey | Activities`
  (`?view=flow` is the default; old `dag` links fall back to it):
  - **Flow**: member rollbacks merged into one fan-out, then roll-forwards for
    whatever they lack; nodes/edges dedupe by id so a shared production run
    appears once. An application record's sheet offers "Trace rollback" into
    the drill-down.
  - **Map** — the merged geo payload (nodes/legs deduped the same way), read as
    a stage list and one chain at a time ([Carbon Viewer](#carbon-viewer--geography-carbon-in-transit)).
  - **Sankey** — the batch's honest mass balance in kg, drawn as a waterfall
    (`src/components/chain-of-custody/sankey/`): a big figure (dry biochar
    applied) with one sentence and an (i) for how it is made; the first column is
    the feedstock that went in (wet when every member run's draws carry a wet
    mass, then "Water driven off" is the first step, otherwise dry); each step
    down is an explicit labeled exit the lib computes (conversion loss, outside
    these applications, in storage) drawn as a plain stepped box, with only water
    driven off hatched, as in the moisture split; the last lit column is what was applied.
    Under the chart, the records behind the selected column (the lit one by
    default), one line each, the whole row a link to the record. An "In
    storage" row names the product's bin as a place after its blend
    ("Compost blend · In BCF"; on a phone after the code, `binPlace`), from `productBinNames`
    (`sankey/product-bins.ts`); a name only, no figure changes. When the step
    and its rows appear: a lineage whose source carries its saved application
    allocation (every posted application: the batch read takes
    `application_output_allocations`) counts its product as the applied share,
    so its product column equals what was applied and it adds no In storage
    step. Only a lineage with no saved source allocation
    (`sourceLineageFromRunFact(run, null)`, `allocatedDryMassKg` null) counts
    the product's own dry mass (`massKg` and its moisture), and what it holds
    beyond the applied share is In storage. The bin name shows on that row
    when the product's placement bin record loaded. The run filter
    narrows every figure; with nothing applied the view is an `EmptyState`. A
    Mass | CO₂e switch (`?measure=co2e`, `sankey/co2e-sankey.tsx`) redraws the
    stepped view in CO₂e: CO₂e stored, one step per Removal template group, the
    net preview lit, and under it the components behind the selected column,
    each a link to its line on the credit batch's Emissions tab. It always reads
    the whole credit batch, so the run filter is hidden. The figures are a
    display-only preview from the template's fixed factors
    ([ADR 0031](adr/0031-operator-energy-estimates.md)); project emissions and
    the counterfactual stay registry-owned
    ([ADR 0018](adr/0018-isometric-owns-project-emissions.md)). Exit taxonomy and
    residual clamping: the header of `src/lib/chain-of-custody/sankey.ts`; the
    waterfall model is `sankey/waterfall-model.ts`, pure, and adds no figure the
    lib or the loaded lineages do not already hold.
  - **Activities** (`?view=activity`) — the batch's recorded changes, newest
    first, as a timeline on a panel: one rail per day, each change a circle node
    with its record-type icon, a title line and a who-and-when line, from `useCreditBatchActivity` (membership and cardinality:
    [database.md](database.md#activity-events)). Not a lineage reading: it
    renders before the roll-up loads, for batches with no runs, and hides the
    run filter. Filters by kind and record type run server side; the summary
    counts behind the filter options always cover the whole history. Rows link
    to the record's side sheet where one exists (a document opens its owner),
    on the facility the record lives at now, which `resolveActivityRecords`
    reads with the label; deleted records are tombstones with no link. Field names only, never
    values. Consecutive identical events (same actor, source, record, action and
    shown lines) fold into one row with a count, and updates that touch only
    hidden system fields (checksums, upload status, send reservations) are left
    out (`activity-day-groups.ts`). Empty and complete lists name `ACTIVITY_RECORDING_STARTED_AT`
    (`src/config/activity.ts`). The credit batch page's Activities tab mounts
    the same view in page flow (`inline`). Components:
    `src/components/activity/`.
- **Application (drill-down)**: segments `Flow | Map | Split | Trail` (the
  same chart and name as the roll-up; old `lineage` links fall back to Flow):
  - **Trail** — each custody step with its date, mass figure, and what attests it:
    linked documents (polymorphic `documents` — weigh tickets, COAs, lab reports,
    photos), production-run samples, and transport-leg `distanceSource` provenance
    (leg-attached documents nested).

## Architecture

| Layer | File | Purpose |
|-------|------|---------|
| Data Access | `src/data-access/credit-batch-accounting.ts` | Consolidated `loadCreditBatchRollups` (shallow lineage) and `loadCreditBatchAccounting` (full preview) |
| Data Access | `src/data-access/chain-of-custody.ts` | Upstream lineage for one application |
| Data Access | `src/data-access/chain-of-custody-batch.ts` | Batch roll-up — loads shallow accounting once and projects via `projectChainOfCustodyFromBatchFacts` |
| Data Access | `src/data-access/credit-batch-run-forward-facts.ts` | Run-forward facts, loaded only inside `loadCreditBatchRollups` |
| Data Access | `src/data-access/chain-of-custody-roll-forward.ts` | Projects member runs' roll-forwards (run → products → deliveries) |
| Data Access | `src/data-access/chain-of-custody-geo.ts` | Geo payload (node coordinates + transport legs) |
| Data Access | `src/data-access/chain-of-custody-trail.ts` | Trail evidence joins keyed by graph node id |
| Pure lib | `src/lib/chain-of-custody/lineage-facts.ts` | `extractLineageFacts`: deduped raw lineage facts shared by the Sankey and the waterfall |
| Pure lib | `src/lib/chain-of-custody/sankey.ts` | `buildBatchSankey`: mass-balance aggregation over those facts |
| Pure lib | `src/lib/chain-of-custody/lineage-mass-totals.ts` | Wet/dry totals per graph node and edge, rollback and roll-forward |
| Server Action | `src/fn/chain-of-custody.ts` | Validates ids; application, batch, batch-geo, trail actions |
| React Query Hook | `src/hooks/use-chain-of-custody.ts` | Caches by application / batch id |
| Batch List | `src/hooks/use-credit-batches.ts` | Facility-scoped, newest-first cards query |
| Components | `src/components/chain-of-custody/` | Page, command-bar header, batch/run pickers, Flow chart (`chain-flow-graph.tsx`, `flow-layout.ts`, `flow-waypoint-layout.ts`), record sheet (`chain-record-sheet.tsx`), `sankey/`, `trail/`, `map/` |
| Route | `src/app/(app)/traceability/page.tsx` | Canonical entry with query-based deep links |

## Graph behavior (Flow chart)

`use-chain-graph.ts` builds the records and edges (unpositioned);
`flow-layout.ts` lays them out, purely and unit tested; `chain-flow-graph.tsx`
renders them on a React Flow canvas for pan, pinch, wheel zoom and the + / − /
fit controls. Geometry, columns and the group threshold live in
`chain-constants.ts`; token and contrast rules are owned by
[docs/design-system.md](design-system.md). The graph uses the app's light theme.

- **Columns by kind, in chain order** (`FLOW_COLUMNS`): feedstock, reactor,
  production run, biochar product, order, delivery, application. Empty kinds
  drop out. Each column has a header with its kind and record count. Rows are
  deterministic: the first column in code order, every later node at the mean
  height of its already placed neighbours, pushed one row apart. The reactor is
  equipment, so it sits one row above the runs it served, out of the flow.
- **Records are small squares** in their kind's accent with its icon and the
  record's own code underneath (`shortCode`: run, product, order and delivery
  codes; an application's field identifier). The sheet keeps the longer
  heading (`code`). The reactor is the exception: its node shows the reactor's
  name (`identifier`), as every list does, with its code in the details.
- **Storage bins** are records between the records that fill and draw them
  (`chain-graph-bins.ts`; routes and masses in
  `lib/chain-of-custody/bin-routes.ts`). Each link is a recorded column:
  `feedstocks.storage_location_id`, `production_run_feedstock_draws`,
  `production_runs.biochar_storage_location_id`,
  `biochar_product_source_allocations.source_storage_location_id`,
  `biochar_products.storage_location_id` and `delivery_lines.storage_location_id`. The outbound map leg reports the whole trip in `loadMassKg` and the wet mass applied from its product in `appliedWetMassKg`. Graph shares use the applied amounts. Each line connects its order to the trip and records its own withdrawal, including when several lines draw from the same bin.
  One bin record type, three kinds (feedstock, biochar, product bin), because
  the bin type fixes where material passes. A hop goes through its bin only when the bin
  record loaded and the upstream record names the same bin as its own (a
  run's output bin, a product's placement: `throughBin`); otherwise the
  bin's link to the downstream record is drawn alone (a draw-only key) and
  the direct edge stays, so a delivery drawing from bin B never puts a
  product placed in A into B. An intake's recorded bin always links to the
  intake (a terminal key: a walk stops in the bin). The intake reaches its
  run through the bin only when the run recorded a draw from it
  (`intakeDrawBin`); with no draw row only the bin to run hop is missing and
  the inferred, dashed intake to run link stays. A delivery's recorded bin
  is drawn even when the application names no product; only the leg into
  the bin then waits for the product. Edges
  into a bin carry what was put in (run output, product placement, or the
  intake's derived share of the draws, dashed); edges out carry the hop's own
  basis (a run's draw, the applied share in a rollback, the recorded draw or
  shipped share in a roll-forward). A batch totals every bin edge over its
  rollbacks and roll-forwards together (`totalBinRoutes`): recorded facts
  share dedupe keys, so a draw both carry counts once and a draw only a
  roll-forward carries still counts. Where one link carries an applied share
  and a recorded draw or shipment (a product applied in part), the edge shows
  the applied share and keeps the recorded figure beside it
  (`recordedWetKg` / `recordedDryKg`); the two never sum and neither is lost.
  An application's trace carries the same recorded facts as a roll-forward:
  the bin read loads each product's recorded draw per run
  (`biochar_product_source_allocations`) and each run's net share of the
  delivery (saved delivery provenance, `getDeliveryAllocationProvenance`)
  under the roll-forward's dedupe keys, so a partly applied product reads the
  same from the application and from the batch. A delivery whose saved
  allocations do not balance leaves its recorded share out; the applied
  share still shows. Sums are strict: an edge whose contributions include an
  unknown figure reads unknown on that side, never the known part as a total.
  Bins add records and edges only: record totals, the Sankey and Removal
  figures are unchanged. The Traceability chain endpoint reads bins for the
  Flow, the Map's record rows and the sheet through `getChainOfCustodyData`
  for applications and `getCreditBatchChainData` with `includeStorageBins: true`
  for batches. Removal records and batch geography use the default batch read.
  The Map's application geography and the Trail's evidence take the record-only
  read (`getChainOfCustodyRecords`), so they neither pay for nor fail on the bin
  and stock read. Archiving or restoring a bin, and every stock write
  (`invalidateStockEntityQueries`), drops cached traces
  (`chainOfCustodyKeys.all`), so the Archived tag (the shared `archived`
  status badge) and Stock now are current. A feedstock-lane edge is wet only and an
  applied share out of a biochar bin dry only (`wetOnly` / `dryOnly` on the
  edge), and a merged edge keeps the rule when every member has it, so a
  grouped intakes link reads "6,000 kg", never a missing dry figure.
- **Bins are waypoints, not columns** (Kenji's pick B, 2026-12-02;
  `flow-waypoint-layout.ts`): the record columns keep the pitch, positions and
  fitted scale of the same lineage without bins (`layoutFlow` over
  `collapseStorageBins`); bins never widen the chart. Each bin is a small open
  circle in its type's accent and icon (the Storage bins board's
  `BIN_TYPE_META`) with its name under it, in the middle of the gap after the
  records that filled it, at the mean height of its neighbours. Waypoints
  sharing a gap stay `FLOW_WAYPOINT_PITCH` apart. Every hop through a bin is
  drawn record to waypoint to record. A link between a waypoint and a record
  that skips a column (a product bin's link to a delivery, past the orders)
  runs level on the waypoint's lane, which is moved clear of the skipped
  column's records and labels, and bends in the gap next to the record
  (`bend` on the edge), so it never runs through a record. An Uncarbonized bin
  carries the word "Uncarbonized" under its name, so the chart needs no legend
  for it. The waypoint's node box (the 96px gap between two record boxes, 48
  tall) is its 44px touch target at the phone's zoom of 1. A lineage with no
  bin is laid out and labelled exactly as before (`layoutFlow`,
  `placeEdgeLabels`).
- **Groups**: a column with more than `FLOW_GROUP_THRESHOLD` records collapses
  into one stacked node ("34 feedstocks"); parallel edges into it merge. Wet
  and dry kg sum independently, each only when every member has it; the share
  mass sums only when every member is in the same unit, basis and footing
  (allocation edges carry dry kg, or wet kg when dry is unknown). A merge
  that cannot sum is `mixedMass`, and no fan holding it shows a %. Clicking
  the group expands the column; its header then offers "Collapse". Every
  record stays reachable.
- **Edges** are cubic beziers between column edges. Feedstock → run links are
  dashed: a run records what it drew from a bin, and how much of it each
  intake gave follows from the bin's draw method, in order or mass weighted
  (legend bottom right, "Worked out from the feedstock bin's draw method",
  and the sheet's (i) say so). A bin's "Draw method" or "Stock mode" row
  uses the Storage bins sheet's own labels, and a feedstock bin's flow rows
  name their wet basis. The reactor's
  equipment link is a quieter solid line.
- **Focus** is cross-surface (bar ⇄ map ⇄ Flow selection *and* Flow hover).
  `reachableNodeIds` walks the focused record's ancestors and descendants
  along the edge direction (not its siblings), always on the record edges.
  A bin is shared, so the walk crosses it only along the record hops it
  entered with (each bin edge's `flowKeys`, `from>to`); focusing the bin
  itself lights everything that passed through it;
  `flowLighting` then maps the result onto groups, so a group never joins two
  lineages that only meet inside it, and hovering a group lights the union of
  its members' lineages. That lineage stays lit, lit edges draw on top,
  everything else dims. A click lights the record and opens
  its sheet; a click on the empty canvas clears the focus. Split view moves the
  map's walk instead of opening the sheet.
- **Mass labels only on lit edges**: the kg / % toggle labels the edges of the
  current hover or selection, nothing at rest. A merged edge only partly on
  the lineage draws lit but carries no chip, since its mass would include
  records off the lineage. A bin edge counts as partly off the lineage when
  any record hop it carries (`flowKeys`) is: an intake's link into a shared
  bin lights for one focused run but shows no chip, since it moves every
  run's draw. A wet and dry pair stacks on two
  lines. Chips always sit in a column gap, never on a column, so an edge that
  skips a column never covers its records: a fan out of one record labels each
  branch in the gap before its target, any other edge in the gap after its
  source, and chips left sharing a gap are pushed apart
  (`placeEdgeLabels`, `flow-edge-geometry.ts`). With waypoints,
  `placeWaypointChips` puts a bent link's chip in the middle of its bend,
  keeps the same column rule for any other edge that crosses a column, puts a
  chip on an edge within one gap in the middle of the run between its two
  marks, then moves each chip, top to bottom, to the nearest height where it
  covers no record, waypoint, label or other chip. Links into a waypoint go
  last: where the gap cannot hold a waypoint, its name and a chip each side
  near their lines (`MAX_CHIP_SHIFT`), the link in drops its chip and the hop
  keeps one, on the waypoint's way out. Per-step CO₂e is never shown
  (ADR 0018).
- Product-to-delivery edges show the selected applications' allocated shares.
  An edge only a roll-forward reaches shows the member runs' net shipped share
  instead. Branch % is computed within one mass basis (applied vs recorded); a
  fan that mixes both shows no %.
  Orders describe requested wet mass; they do not reserve stock or identify a
  product layer. Stock balances come from the output ledger, never from
  subtracting order quantity from product creation mass.
- **Movement figures**: every mass Traceability shows for a movement (a
  record's own mass, an applied share, a recorded draw or shipment) in the
  sheet's rows and key figures, its In this lineage rows, its Came from /
  Went to captions, the Flow chips, the Map's record rows and the Trail goes
  through `chain-edge-mass.ts` (`formatKg`, `formatMovedMass`, `wetLabel`,
  `dryLabel`, `laneKg`), all on `formatVisibleMassKg`: the first precision
  that keeps a positive movement visible, so 0.04 kg wet and 0.03 kg dry
  never read "0 kg"; a dry-tonne chip below its hundredths reads "<0.01 t
  dry". A bin's Stock now is a balance and keeps the Storage
  bins sheet's precision; the Sankey keeps its displayed-difference rounding
  so its steps add up.
- **Framing**: every Flow node carries its own width and height, so the chart
  frames itself from known bounds (no wait on DOM measurement). Bin waypoints
  are left out of the bounds (`framedNodes`), on the first framing and on the
  Fit control alike, so a lineage frames at the same zoom with or without
  bins. Below
  `FLOW_NARROW_CANVAS_PX` (a phone) it opens at zoom 1 from the top-left
  (first column and its header, below the Missing links box when there is
  one) instead of fitting every column, so every
  node's 48px hit box and the 44px "Collapse" button stay touch-sized.
- **Keyboard**: Enter or Space on a focused record or waypoint opens it like
  a click; on a group it expands the column (`elementsSelectable` is off, so
  React Flow would otherwise ignore the keys).
- **Record sheet** (`chain-record-sheet.tsx`, content in the pure
  `chain-record-links.ts`; Kenji's pick 1, 2026-12-02): a click on a record or
  a waypoint lights its lineage and opens one sheet for every kind. Header:
  the kind, the status (and "Uncarbonized" for such a bin), the record's code
  (a bin's name, its code under it), the date. Body: the key figure first,
  wet then dry (the first wet and dry pair in the record's rows; an intake's
  wet drawn into runs, summed over every run on the graph that drew it
  (`intakeWetDrawnKg`), never one run's share, its label naming the wet
  basis so the figure has no second "Wet" over it; an order's wet quantity); for
  a bin "Stock now": a feedstock bin's wet kg; an output bin's "Wet,
  estimated" in whole kg and its dry biochar ("Dry mass" in an Uncarbonized
  bin, whose material is never biochar), in the Storage bins sheet's words,
  with an (i) saying it is today's stock (and, for an output bin, how the wet
  figure is estimated). A known dry figure with no wet estimate (a layer
  never measured) stands alone, as on the Storage bins sheet; "Could not be
  read", said once, is only for a stock the planner could not resolve, and
  only that bin:
  the trace reads every output bin's stock in one set-based pass and a bin
  whose own ledger cannot be projected reads as unavailable alone
  (`getOutputBinStocks(..., { isolateUnreadable: true })`). Then "In this lineage" with put in / applied / drawn /
  shipped as separate rows, never summed: "Drawn into products" (or "Shipped
  from this bin") covers every link out when each carries a recorded figure,
  otherwise "Drawn, not applied yet" holds only the links with no applied
  share. A row whose side one member lacks shows the known side alone,
  named. Then "Came from" and "Went to", one row per neighbour on the graph
  with the mass its link moved (a link out of a bin names its basis:
  "Applied 90 kg dry", "Drawn 100 kg wet · 90 kg dry", "Shipped"; a product
  applied in part reads "Applied 90 kg dry, drawn 300 kg wet · 270 kg dry",
  each part built apart, so an unknown applied share leaves "Drawn 300 kg
  wet · 270 kg dry";
  the feedstock lane is wet only; the reactor reads "Reactor used"; when a
  list mixes worked-out intake links with recorded ones, each worked-out row
  reads "Worked out" and the (i) names them; figures
  use the first precision that keeps a movement visible, never "0 kg"); a
  row moves the focus and the sheet to that record, first three then "Show
  all N". When a side has one link and it moves exactly the key figure or
  that side's "In this lineage" row, the row stays as a link without the
  repeated figure (Kenji's pick 1 keeps both sections). A partly applied
  link drops its figure only when both parts are stated above (the applied
  share and the recorded draw or shipment). An intake's direct, dashed link
  to its run carries the recorded basis of its "Wet drawn into runs" figure. Then the rows left as
  Details, each fact once: a row repeating the title, or a mass that "Came
  from" or "Went to" already moves on the same basis (compared as numbers,
  `RowMass`, never as text), is left out. A biochar bin has no Holds row: its
  kind and Uncarbonized tag are in the header. Masses state their basis, wet first: a
  run's "Feedstock in" is its recorded wet draws (or its intakes' wet
  allocations) and its derived dry feedstock, a side that cannot be worked
  out left out (the row too when neither can), never "Not recorded"; "Applied from this run" and
  "Applied from this product" are the lineage's applied shares.
  Footer: actions, then Close: "Trace rollback" (primary) for an application
  in the batch roll-up only, "View full record" for every record with a
  routed page, in batch and application context alike: the record itself on
  its list, on the lineage's facility (`recordSheetHref`, through
  `recordHref` as the Map does), never the bare list; a bin opens its own
  link. A click never navigates. Split opens the same sheet for a record on
  no walk step (the reactor, a bin); a "Came from" / "Went to" row there that
  names a walk step moves the walk, as a Flow click does, and closes the
  sheet. The sheet renders beside Split's Flow, so a row asks the walk as it
  is at the click: a sheet opened before the map loaded still moves the walk
  once it has. While a sheet is open on a record the walk did not take (a
  bin, the reactor, or any record while the map is loading or failed), the
  Flow lights that record's lineage; the walk's step lights again when the
  sheet closes or a row moves the walk.
- **Column headers**: sentence case title and a "n records" count, shown only
  when the count adds something (not for one record, not over a collapsed
  group, which states its own count).

## Carbon Viewer — "Geography: carbon in transit"

The Flow chart is the *logical lineage* tool; the MapLibre map is the *geography*
tool. One view, `TraceMapView`, serves the batch Map and the application's Map
and Split; its walk is controlled (`walk`, `onWalkChange`, pure `walkTo` /
`resolveWalk` in `trace-chains.ts`), and the geo payload's helpers live in
`viewer-utils.ts`:

- **Bins on the maps**: no bin stage, step or marker. The maps read
  `mapGraphOf` (`chain-graph-bins.ts`): the records-only graph of
  `collapseStorageBins`, where each record next to a bin gains one value row
  naming it ("Feedstock bin: Forestry waste" on an intake and a run, "Biochar
  bin" on a run and a product, "Product bin" on a product and a delivery).
- **Batch Map** (`TraceMap`, `trace-map*.tsx`): the map takes the full width and
  one panel on the right (below the map on a phone) holds two states. At rest it
  is the **stage list**: stages in chain order (feedstock intake, production run,
  biochar product, order, delivery, application) with the kind's Flow accent,
  icon and count; a stage opens in place with its records one line each, the map
  frames it and lights its legs. Picking a record or a marker starts a **chain
  walk**: one chain from the supplier to one end (a field, or the delivery or
  product nothing is applied from yet), walked one step per stage ("01 / 06 · To
  Coffee block A"). The chain holds every record upstream of its end; a stage with
  one record is a plain step with its values open in place, and a stage where
  several converge (intakes, runs, products) is one step titled with the count
  ("2 production runs") that lists its records, each opening in place, one at a
  time ([#1485](https://github.com/Maji-Studio/noma-dmrv/issues/1485), decided
  2026-10-29). Values: wet first, a Dry figure of "Not recorded" when the kind
  carries one and it is missing, a "Not recorded: a, b" Notice for the other plain
  gaps, "Trace rollback", "View full record" through `recordHref`. Back / Next
  step stage to stage, the camera frames every record of the step, only that
  chain's legs are lit. A record picked from the list or a marker starts the first
  chain through it (fields first) on its stage's step with the record open.
  "Whole batch" returns to the stage list.
  Only lit legs carry a km label (one per road, even when several product layers
  share it); each road is drawn once. FIT, + / − and SAT stay. A batch with no
  location at all shows an empty state instead of the map and keeps the list.
  The model is pure and tested: `trace-model.ts` (stages, lighting, one drawn
  leg per road), `trace-chains.ts` (chains, walk lighting).
- **Application Map and Split** (`ApplicationTraceMap`,
  `application-trace-map.tsx`, [#1486](https://github.com/Maji-Studio/noma-dmrv/issues/1486)):
  the same view on the application's own lineage (`useChainOfCustodyGeo`, the
  model from its own graph and `lineageIdsByApplication([chainData])`). An
  application is one chain, so it opens on that chain's walk at its first step
  (`singleChain`): no stage list, no "Whole batch", no "Trace rollback"; "View
  full record" stays. Map is the batch layout (panel right, below the map under
  1024px). Split is the Flow chart beside a column of map over walk
  (`layout="column"`); below 1280px, phones included, the Flow stacks over the
  walk panel alone (`layout="panel"`, the map's warnings at its top) at a fixed
  share of the viewport height, and the page scrolls.
- **Geo payload** — `chain-of-custody-geo.ts` reuses the same lineage resolution;
  node position source falls back `own` GPS → inbound-leg origin (feedstocks) →
  facility-inherited → none.
- **Route lines** — road polylines from OpenRouteService, cached read-through in
  `geo_route_cache` (`src/data-access/geo-route-cache.ts`, keyed by rounded
  endpoints + profile); see
  [ADR 0009](adr/0009-provider-agnostic-server-proxied-geo.md). Legs without
  geometry draw a dashed bowed arc. **The polyline is illustrative — distance chips
  always show the leg's stored `distanceKm`, never the polyline length.**
- **Cross-linking** (application Split): a Flow record click moves the walk to that
  record's step with the record open, and the camera frames it (links disabled
  there); the Flow lights the records of the walk's current step and dims the
  rest. A record on no step (the reactor) leaves the walk where it is.
- **Degradation:** the basemap is OpenFreeMap and needs no key
  (`BASEMAP_STYLE_URL` in `src/config/geo.ts`). No `OPENROUTESERVICE_API_KEY`
  (declared in `src/config/env.ts`, see [docs/security.md](security.md)) → all
  legs draw as dashed arcs and address search is disabled. If the basemap style
  fails to load, the Carbon Viewer uses a blank style over the dotted field,
  still draws markers and legs, and shows the "Basemap unavailable" note. No WebGL context → an
  explicit "map unavailable" notice with the stage list or walk still rendered.

Map components live in `src/components/chain-of-custody/map/`; the shared
brand-recolored basemap treatment is `src/components/map/` (also used by
`PositionPicker`).

## Testing

See [docs/testing.md](testing.md) for fixtures and E2E conventions. Suites:

- `tests/e2e/traceability.spec.ts`, `tests/e2e/carbon-viewer.spec.ts`
- `tests/credit-batch-accounting-contract.test.ts`,
  `tests/credit-batch-context-set.test.ts`
- `src/lib/chain-of-custody/sankey.test.ts`, `lineage-facts.test.ts`
- `src/lib/chain-of-custody/lineage-mass-totals.test.ts` (shares `lineage-mass-totals-test-fixtures.ts` with the graph suite)
- `src/components/chain-of-custody/use-chain-graph.test.ts`, `flow-layout.test.ts`, `flow-edge-geometry.test.ts`,
  `chain-graph-bins.test.ts` (bin records, walk, map rows), `flow-waypoint-layout.test.ts`
  (waypoints, chips clear of marks and labels with several bins in one gap),
  `chain-record-links.test.ts` (the sheet's Came from / Went to and key figure),
  `chain-record-sheet.test.tsx` (the rendered sheet: small draws, stock now),
  `chain-flow-controls.test.tsx` (Fit frames records only),
  `traceability-page-split.test.tsx` (a Split sheet row moves the walk),
  `sankey/product-bins.test.ts` (In storage rows name the product bin)
- `src/components/chain-of-custody/use-credit-batch-card-selection.test.ts`
- `src/components/chain-of-custody/map/viewer-utils.test.ts`,
  `trace-model.test.ts`, `trace-chains.test.ts` (chains, steps, `walkTo`),
  `trace-map-view.test.tsx`, `trace-map-canvas.test.tsx` (the camera flies to a
  new selection, refits without a flight when framed places move),
  `application-trace-map.test.tsx` (opens on its own chain, a Flow pick moves
  the walk), `trace-record-values.test.tsx`

## Saved delivery and application provenance

`delivery-allocation-provenance.ts` aggregates signed output-stock effects by
truck and product before joining source runs. Original, reversal and replacement
rows net to the saved shipment. Wet transport shares use the ledger's measured
shipment shares; dry proportions must not replace composition-based wet shares.
Missing or unbalanced allocations fail closed, without an order/product fallback.

Applications persist their homogeneous remaining-truck shares in
`application_output_allocations`, at application × product × production-run grain.
Cumulative integer-gram quotas against the original truck prevent repeated
small applications from favoring the largest layer and close each layer/run on
final depletion. Reallocation
changes only the edited application's shares; it never reruns bin FIFO. All
application capacity/share writes serialize on the delivery. Removal-owned
credit-batch slices and their application allocations cannot be rewritten.

Credit-batch accounting joins these saved run shares to membership, retaining
product identity when two products share a run. Batch-scoped reconciliation
leaves other batch slices and Removal-owned rows intact. The application
traceability payload carries every product branch; singular fields are populated
only for a single product or source. Flow nodes retain physical entity IDs while
allocated edges sum their contributing source shares. The Sankey retains full
run quantities as context, labels selected product quantities as allocated
biochar, and does not present the rest of a run as a current stock balance.

Application slices identify the deliveries used by a Removal. Its submission,
review and evidence ledger count each eligible delivery's entire wet load times
its recorded one-way distance ([#1767](./archive/2026-12-04-transport-one-way.md)). The first Removal that sends the trip
claims it. Later Removals can use other slices from that delivery and count zero
transport for it. The submitted payload snapshot retains each counted delivery and its component ID. Each transport component with counted trips has a separate evidence ledger. Its rows follow the same ownership as the submitted figure, including trips retained by their original component after a vehicle mapping changes.
