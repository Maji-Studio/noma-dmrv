# Production emissions front-load once per credit batch

Status: accepted (2026-07-03) · Issue #349 · Partially supersedes
[ADR 0003](./0003-removal-as-submission-unit.md) (narrows its
"applied-biochar scoping" clause)

> **Amended 2026-12-07 ([#1779](https://github.com/Maji-Studio/noma-dmrv/issues/1779), Kenji's picks q1 and q3 on the
> [answer page](https://claude.ai/artifact/XpZe2Q5twQs2Y8L5eLfgwA)): a credit batch's
> figures count what its Removals send.** The net CO₂e preview takes CO₂e stored of
> the applications a Removal holds (drafts included), the same set the safety margin
> and delivery transport count (decision 4, as amended for #1749). "CO₂e stored" in the
> key numbers stays the whole batch, and one line names the rest ("1 application
> (182.2 kg CO₂e stored) is not in a Removal yet."). The side sheet's production inputs claimed by the
> batch are its complete member runs plus the Failed runs that count in it (amendment
> 2026-11-25 below), never Running runs; one line names Running runs until they are
> complete. All display only; [ADR 0031](./0031-operator-energy-estimates.md) carries the net.

> **Amended 2026-11-25: failed production runs contribute operating emissions.**
> A Failed run contributes its recorded production inputs in full to the credit
> batch whose inclusive window contains its facility-local end day, matching
> organization, facility and single feedstock type. This emissions-only attachment
> creates no material membership, biochar, application slice or stored mass and
> does not change yield, sampling or the material-member production span.
>
> The first Removal claiming the batch's production emissions includes these
> inputs. Counted failed contributors extend the Removal's reporting start date
> (`startedOn`) to include their start times. A failed run ending after the last
> application still counts, with no warning (Kenji, 2026-11-26, answer page
> `7d3JwsgrBD4sQ7NNSEEVdy`, round 4 q8). The protocol basis is operating emissions
> in the reporting period under Biochar protocol 1.1, pinned in
> [`versions.json`](../isometric/versions.json).
> Later Removals do not repeat them. An unmatched failed run can be saved;
> its live note and facility to-do resolve when a matching batch exists.
>
> Attached failed contributors may own feedstock transport alongside complete
> material members, ordered by start time then run ID across the organization.
> Running, Cancelled and unattached failed runs cannot own legs. Whole-record
> ownership counts once and retains full-lineage frozen-owner protection,
> including holders that counted transport as zero and archived-inclusive checks.
>
> Writes that add, remove or change a failed contributor to a Sent production
> claim are refused with `certification_locked`. Reservations and source freshness
> checks cover failed contributors and transport provenance. Submitted snapshots
> remain immutable. Registry returns follow ADR 0035. Emission dependencies stay
> separate from material lineage and material membership locks.

> **Amended 2026-10-29: feedstock transport counts once.** A feedstock
> record's transport legs belong to its earliest complete, non-archived linked
> run in a non-archived credit batch (start time, then run ID, across the
> organization). Only credit batches containing that run count those legs; a
> production-claiming batch whose linked records are all owned elsewhere
> reports 0 t·km. Pro-rata stock allocations still link the record to later
> runs for traceability and dry mass. Running, cancelled and unattached failed runs cannot
> own legs, and a record linked only to such runs has no owner.
> Each Removal's submission snapshot lists the feedstock records whose
> transport it counted. Its lock on a record's transport (legs, transport
> evidence, vehicle and distance) follows that list, so a Removal that did not
> count them leaves them editable for the owner batch; snapshots without the
> list, and records with no owner, keep the full lock. The record's other
> fields stay locked through every linked run.
>
> Once any linked Removal holds the feedstock record's full lineage at Sent,
> ownership is frozen (#1490), including when that Removal sent its transport
> as zero because another batch owned it. Run dates, status, draws, batch
> membership, deletion, feedstock intake edits and facility timezone edits refuse
> any owner change, including to or from no owner. Freeze comparisons count
> archived runs and batches, so facility archive/restore does not move an owner,
> while deleting or emptying an archived owning batch does.
> Standalone scopes take transaction-scoped blocking advisory locks for candidate
> feedstocks in sorted ID order, keyed by
> `feedstock-transport-owner:{organizationId}:{feedstockId}`. Joined scopes reuse
> the outer scope. Writers capture owners and lineage targets before the write, compare owners
> afterwards in the same transaction, then try-lock all full-lineage artifacts
> of changed records and read Sent facts under those locks. They roll back with
> `certification_locked` when a Sent record moves. Edits that keep the owner,
> and ownership changes without Sent lineage, remain allowed subject to the
> existing validation and dependency guards. Transport-leg locks and Removal
> submission are unchanged; counted-ID snapshot freshness when a write wins
> before the claim remains an [open question](../open-questions.md#counted-transport-ids-when-an-ownership-write-precedes-a-claim-1490).

> **Amended 2026-12-09: archived facility views (#1813).** Live reads keep the
> rule above. An archived batch's Emissions lines and the Allocation let an
> archived feedstock record keep its earliest complete run as owner, including
> archived runs and batches. This lets an archived facility's batches show the
> transport they had before the archive. A sent archived batch still follows
> its Removal's snapshot (#1787), including the failed runs that snapshot
> recorded. Otherwise archived failed runs still count on neither side, and a
> "counted on" link never names a batch whose sent snapshot left the trip out.

> **Amended 2026-10-19** (proposed 2026-10-15): [ADR 0032](./0032-per-batch-emissions-entries-bound-to-template-lines.md)
> keeps the production claim and the follow-up omission, and adds a claim per
> emissions entry: a follow-up Removal keeps a production component when it has
> unsent entries for it, and sends only those. ADR 0032 was accepted on
> 2026-10-19. The text below stays in force until it is fully implemented.

> **Amended 2026-07-24 — version-citation correction.** The v1.3 labels in the
> historical Context below do not match noma's Biochar Protocol v1.2
> interpretation pin. The Certify project was separately observed on v1.1 on
> this date. The §8.6.2 allocation decision remains in force, but its
> applicability to the configured project version must be confirmed when the
> operator resolves the project discrepancy with Isometric.

> **Amended 2026-08-15: application-slice follow-up Removals.** A credit
> batch may now contribute newly applied mass to more than one Removal. The
> first successful Removal still claims production emissions in full; later
> Removals omit production components and retain delivery and stored inputs.

> **Amended 2026-08-16: pre-POST reservation.** A Removal submission now
> reserves every production-contributing credit batch atomically before its
> first registry mutation. Mutation-free failures release the reservation;
> possible or confirmed external mutations retain it for reconciliation.

## Context

ADR 0003 scoped **every** run-derived quantity in a Removal submission by the
per-run applied-biochar fraction (`appliedDryKg / runTotalBiocharOutput`).
That is correct for the stored quantity — the registry credits biochar that
reached soil — but it prorates **production-side emission inputs** (feedstock
mass, startup + genset diesel, grid electricity, feedstock/sample transport)
by the same fraction. Under proration, a batch whose output is applied across
several removals would submit each production emission only partially per
entry, and the un-applied remainder's emissions would never be claimed at
all — an under-count of project emissions, which is over-crediting.

Biochar Protocol v1.3 **§8.6.2** requires project emissions to be accounted
in the reporting period in which the emitting activity occurs. Production
emissions occur when the batch is produced — not when its biochar is later
applied — so they belong, in full, on the first GHG entry that reports the
batch, regardless of how much of the batch's output that entry's
applications cover.

**Authority.** The basis for this decision is Biochar Protocol v1.3 §8.6.2
**only**. GHGAM §7 is **not** the authority here — it covers Establishment
and End-of-Life phases only; GHGAM §4.1 keeps operational emissions
per-period, and the front-load is §8.6.2-clean because all of a credit
batch's production operations occur within the batch's reporting period
(the batch is less than one month by ADR 0016, and the entry's window spans production
start → latest application).

## Decision

1. **Three emission-input buckets** classify every submitted quantity
   (`SOURCE_BUCKETS` in `src/lib/isometric/utils/aggregation.ts`, mirrored
   as a required `bucket` attribute on every `INPUT_MAPPING` entry in
   `src/lib/isometric/transformers/datapoint.ts`; a weld test keeps the two
   classifications from drifting):
   - **production** — feedstock dry mass, startup + genset diesel, grid
     electricity, feedstock transport, sample transport. Submit **full run
     totals**, no applied-mass weighting.
   - **delivery** — biochar transport. The mass-distance input
     (`biocharTransportMassDistanceTonneKm`) uses the whole wet load of each
     counted delivery. The mass-based `biochar-transport` binding uses the
     held slices' exact dry mass (`heldSliceDryMassKg`, Decision 4, #1749).
   - **stored** — sequestered product mass and carbon content. Ex-post
     applied-scoped, unchanged from ADR 0003.
2. **Front-load on the claiming entry.** The removal that first submits a
   credit batch successfully claims the batch's production-bucket emissions
   in full. The claim is a nullable FK on the batch —
   `credit_batches.production_emissions_claimed_by_removal_id` — written
   transactionally with the submission ledger's `submitted` flip
   (`markSubmissionSubmitted`), with an unclaimed-or-self guard so
   resubmit/supersede by the same removal is idempotent. An FK (not a
   boolean) because the predicate is identity — "claimed by ME vs ANOTHER" —
   which enables the guarded UPDATE, answers the audit question directly,
   and stays forward-compatible with issue #353's earliest-entry semantics.
3. **Foreign claims produce delivery-only follow-up entries.** Removal
   membership is frozen at the application-slice grain on
   `credit_batch_applications`. When a member batch was claimed by a different
   Removal, compilation excludes its production runs from production-bucket
   totals and omits production-only template components when the whole Removal
   is delivery-only. Stored inputs follow the application slices. Each delivery has its own transport claim.
   Immediately after the submission draft is claimed, a fresh database read
   verifies that membership, run lineage, and claim ownership still match the
   reviewed snapshot. Contenders are ordered by their effective reporting
   quarter (the quarter containing the latest member Application date), then
   draft creation and ID. The winner atomically reserves every unclaimed member
   batch before any registry POST. The exact submission may resume; another
   draft may take over only when the owner is safely reclaimable under the
   shared lock TTL and has no possible external mutation. Successful submission
   converts the reservation to the permanent Removal claim in the ledger
   transaction.
4. **Whole delivery transport (amended 2026-12-02, #1724, replacing #1021).**
   The whole-delivery rule applies to `biocharTransportMassDistanceTonneKm`.
   The mass-based `biochar-transport` binding in
   `src/lib/isometric/semantic-binding-catalog.ts` uses the held slices' dry mass
   (`heldSliceDryMassKg`, #1749). Its treatment is a [follow-up](../open-questions.md#mass-based-biochar-transport-binding-1735).
   Application slices identify the deliveries a Removal uses. The first Removal
   to send transport for a delivery counts its whole delivered wet mass times
   its recorded one-way distance. A later Removal counts zero.
   Resubmission by the owner counts the same whole load. Missing mass or
   distance blocks a counted delivery. A delivery with no application is never sent.
   *Amended 2026-12-04 ([#1767](https://github.com/Maji-Studio/noma-dmrv/issues/1767), agreed with Isometric): this decision previously multiplied the recorded distance by two for the round trip. It now counts the one-way distance once.*
   [Biochar Protocol 1.1](https://registry.isometric.com/protocol/biochar/1.1) requires that operational emissions “must be attributed
   to the Reporting Period in which they occur. Allocation may be permitted in
   certain instances, on a case by case basis, in agreement with Isometric.”
   Noma has no agreement to allocate a trip by applied mass.

   The submission reserves its counted deliveries before registry writes. As with
   production, finalization stamps the sending Removal on each counted delivery
   with an unclaimed-or-self guard. Only deletion of that Removal releases its
   claims. A Removal that already sent zero for the trip keeps that result when
   the owner is later deleted, just as it does for production inputs.
   Fresh attempts must match current claims, while an attempt with a possible or confirmed registry write reserves only its frozen counted deliveries on resume.
   A replacement must include every delivery already claimed by its Removal or it is refused before any registry write.
   The evidence ledger and Removal review use the same delivery legs.

   **Amended 2026-12-03 (#1749): the credit batch Emissions tab shows what its
   Removals send.** Kenji: "in general it should always be aligned". A batch
   carries a source in full, or shows 0 and links the batch that carries it.
   - Delivery transport: the delivery's owner Removal (its claim, else a live
     reservation, else the sole eligible draft;
     `src/data-access/delivery-removal-ownership.ts`) decides. Among that
     Removal's credit batches with biochar on the load, the earliest start date
     carries the whole trip (then code, then ID). A delivery no Removal holds
     counts 0 on every batch, and so does one that several eligible drafts use
     until one of them reserves or sends it. This replaces the per-batch load
     share #1724 kept on the tab.
   - Safety margin and `biochar-dry-mass`: the tab sums the dry mass of the
     batch's Application slices that a Removal holds, drafts included. The
     Removal sends the exact sum of its slices for both inputs
     (`heldSliceDryMassKg`). Stored carbon (`product_mass`), chemistry
     weighting and durability keep run mass times the clamped applied share.
   - A late manual entry that no Removal holds after its batch's production
     claim was sent counts 0 until a Removal takes it.
   - A late manual entry carried to another credit batch's Removal counts on that
     Removal's earliest batch. Its own batch shows 0 and links to it.
   - Archived failed runs count on neither side, matching the live Removal
     manifest.
5. **`bucket` lives on `INPUT_MAPPING`, not the blueprint.** A deliberate
   deviation from "attribute on the blueprint": the remote OpenAPI blueprint
   types have no attribute mechanism, so the classification rides noma's
   mapping table. Ties into the template-mirroring work tracked in
   issue #291.

Chemistry weighting (weighted means, `weightedBatchChemistry` overlays) and
durability `productMassKg` are stored-bucket concerns and stay
applied-scoped, untouched.

## Consequences

- A partial application can trigger the whole production batch and delivery trip.
  The safety margin uses the dry biochar mass actually applied.
- The semantic payload hash changes for partially-applied removals, so a
  resubmit supersedes the prior version — correct, and inert while nothing
  is live in production.
- A second Removal can submit newly applied mass from an already-claimed batch
  without repeating that batch's production emissions.
- Removal membership and wet/dry applied mass are immutable application slices,
  so later Applications can join later Removals without changing prior ones.
- The Removal review and credit-batch detail expose the estimate, submitted
  inputs, source links, and prior production claim.
- Noma submits the frozen production, delivery, and stored inputs. Isometric
  remains authoritative for project emissions and the resulting net removal.
- Deferred: reporting-quarter grain and the blueprint-attribute alternative
  (#291).
- Migrations `0068` and `0111` are additive — the permanent claim FK and the
  pre-POST reservation pointer, each with an index.
