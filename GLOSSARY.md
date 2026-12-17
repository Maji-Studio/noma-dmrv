# noma-dmrv

Use Isometric's term for a concept before inventing one; add our own word only where the registry has none.

Open-source MRV software for biochar plants. MRV means monitoring, reporting
and verification.
It traces biomass through pyrolysis to biochar application, aggregates the
result, and submits it to the Isometric carbon registry for verification.

## Language

### Production & energy

**Process stage**:
One of the three phases of the biochar workflow — *pre-processing*
(biomass preparation), *pyrolysis*, and *post-processing* (biochar
processing). Operators do not meter energy separately per stage — all
energy is recorded once per production run, with no per-stage split.
_Avoid_: phase, step.

**Production run**:
One pyrolysis batch at a reactor, the unit operators log energy and
diesel against. Production runs are the membership primitive for a
**credit batch** and roll up (applied-biochar scoped) into an Isometric
**Removal** through their derived application lineage — a run is *not*
1:1 with a Removal.
A completed run joins the credit batch whose window contains the day the
run ended on the facility's calendar, in its time zone. Lists and dashboards
date runs by the day they started on the facility's calendar.

**Production run status**:
New runs default to *Running*. Operators may create an already-finished run
as *Complete* with its end time, feedstock and biochar output recorded, or as
*Failed* with its end time, feedstock, feedstock moisture and output recorded.
Both outcomes require wet output above zero, output moisture and a biochar bin.
Complete uses an untagged bin; Failed uses an Uncarbonized bin. Missing fields
prevent saving. *Cancelled* is an action on a saved run; it is not available on create.
*Complete*: the batch finished and its core quantities (feedstock
consumed, biochar output) are recorded. *Failed*: the run physically
happened and consumed feedstock but did not produce usable biochar.
Its output posts as stock in an **Uncarbonized bin**, where lost mass and
counts apply. That material never counts as biochar and never reaches products,
credit batches, removals, certification or Sankey, and it does not change yield.
Its recorded operating emissions and feedstock inputs count in the matching credit batch
for the day it ended on the facility's calendar. If no batch matches, the run can be saved and
a note shows what remains to be assigned. *Cancelled*: the record was created
in error; the event never happened and counts nowhere. Failed marks a
real event with a bad outcome; cancelled marks a record that should
not exist.
_Avoid_: void (old name for cancelled), aborted.

**Genset energy**:
Electricity produced by an on-site diesel generator. Operators measure
the diesel consumed in **litres**, submitted to the registry by volume.
_Avoid_: generator power, backup power.

**Readings file**:
The original telemetry CSV attached to a production run. noma keeps it
unchanged as sensor-data evidence; the readings importer can also load its
rows into structured readings within the run window.
_Avoid_: sensor dump, log file, reactor-day file, channel mapping.

**Emissions entry**:
An operating-emissions measurement recorded on one credit batch and bound to a
Removal-template **component**. Its typed values and evidence supplement the component's
**automatic datapoints** where the component allows it.
_On screen_: manual entry; the screen calls the part that comes from forms and
routes "From records".
_Avoid_: activity (reserved for the history log).

**Recorded zero**:
A confirmation that one component had no emissions for a specific Removal.
It is an emissions entry owned by that Removal, contributes 0, and needs no file.
It is never pooled into another Removal. On screen it is a component recorded as zero.
_Avoid_: zero stub.

**Proof setting**:
What a Removal-template **component** needs as files before a Removal can go out
(`filePolicy` in code): one set of files per credit batch and component for the From records amount
(production-run diesel and electricity only), a file on each manual entry, evidence
noma generates, or no file. Manual entries keep their own files under every setting
but "no file", and an entry whose amount is 0 needs no file. For paired inputs,
the amount is the readout difference or the product of the factors. The credit
batch file covers only the From records amount. An exact From records total of 0
needs no file. Only the Removal claiming the batch's production emissions sends
these files. While that Removal is returned, replace the files by starting a new set.
Replaced files stay in history and are no longer sent. The set belongs to the credit batch and component, not each run.
It is separate from **Proof of delivery** and from a component's **Evidence method**.
_Avoid_: proof type, file policy (in prose).

**Component file**: A file on the credit batch for a component's From records amount.

**Component comment**:
One editable comment on a credit batch's Removal-template component, identified by
component ID. It stays in noma and never changes the component's state or blocks a Removal.
Earlier wording stays in the activity log. Each emissions entry keeps its own note.

**Emission estimate**:
A per-facility configured value (reference soil temperature) used to derive
submission data noma does not measure directly. Distinct from a measured value.

**Emission factor**:
kg CO₂e per unit of recorded activity (litre of diesel, kWh of grid
electricity, tonne-km of road freight). Isometric applies its own **fixed
constants** on the template to what is submitted; noma shows recorded
activity, and next to it a display-only **CO₂e preview** wherever the
**Removal template** gives the component exactly one monitored input and one
fixed factor ([#1722](https://github.com/Maji-Studio/noma-dmrv/issues/1722),
ADR 0031). noma has no factors of its own. A credit batch's **net preview**
is its CO₂e stored less the previewed emissions; Isometric calculates the
official figures.
_Avoid_: carbon intensity (the registry's word for its template factor),
emission estimate (a submission input, above).

**Missing reading**:
An energy or transport value the operator did not record: a null run
reading, a feedstock without a loaded transport leg, a delivery without a
distance or delivered mass. Counted and shown, never read as zero, so
totals over records with missing readings are a floor.

### Materials & formulation

**Feedstock type**:
The single catalog of input materials — covering both pyrolysis biomass
(wood chips, hardwood) and blend ingredients (compost, mineral, lime).
**Usage** is declared first when creating one: *pyrolysis* or *blend*.
Pyrolysis-usage entries are selected from the certifier's registry
catalogue when Isometric is the organization's certifier
(certifier-validated); blend-usage entries are general, internal-only,
and are **never submitted** to a registry.
_Avoid_: ingredient, material (the catalog is one thing; usage
disambiguates).

**Feedstock record**:
Material received into one feedstock bin, with its feedstock type, supplier,
wet mass, moisture and delivery date.
_On screen_: the list of feedstock records is called Feedstock intake.
On feedstock bin screens, a "delivery" is one Feedstock record as received,
not a customer **Delivery**, which has its own transport and proof of delivery.

**Feedstock bin**:
A storage bin holding one **feedstock type**, set when the bin is created.
A bin without a type gets one on its first intake.
What a bin may feed follows from that type's declared usage:
pyrolysis-usage stock may enter a production run and blend-usage stock may
enter a formulation. An input bin has no kind of its own. Distinct from
output bins, which hold biochar lots and products.
_Avoid_: ingredient bin as a bin *kind*.

**Feedstock wet stock**:
The wet/as-received kilograms used for feedstock logistics, bin stock,
withdrawals, losses, and reconciliations. A production run derives its dry
feedstock mass from that run's wet withdrawal and measured moisture for process
and certification calculations; that derived dry mass is not bin stock and
never limits a withdrawal.
_Avoid_: feedstock dry stock, dry allocation, converting a physical count to
dry mass before updating bin stock.

**Uncarbonized bin**:
A biochar bin tagged to hold output of **Failed** production runs. Its material
is never drawn into **biochar products**. A bin is tagged or untagged and never
mixes the two kinds of material. The tag is fixed once the bin has stock or history.

**Ingredient bin**:
Descriptive shorthand for a **feedstock bin** currently holding a
blend-usage feedstock type, drawn on when a biochar product is mixed
per a formulation; the biochar product form proposes only bins whose
held type matches the selected formulation's lines. Not a distinct
kind of bin.

**Bin movement**:
A single recorded change to a storage bin's stock — an intake, draw,
transfer, write-off, or adjustment — carrying its mass, actor, time,
and reason. Bin stock is the consequence of its movements; nothing
changes stock except a movement.
_Avoid_: stock change, log entry, audit record.

**Draw**:
Biochar or feedstock taken out of a storage bin by a **bin movement**
(a production run's feedstock withdrawal, a product's biochar draw, a
delivery). Always a bin-stock term; a draw is not a **Removal**, which is
the carbon-removal registry record.
_Avoid_: removal (for bin stock), pull, take-out.

**Biochar product**:
The finished material offered, delivered, and applied after source biochar is
optionally mixed with blend ingredients and water. Its wet mass and moisture
describe the whole mixture, not the biochar component alone.
_Avoid_: calling the whole mixture biochar when discussing mass or moisture.

**Dry biochar mass**:
The water-free mass established from the source biochar's wet mass and
biochar-only moisture before mixing, excluding blend ingredients. It is
conserved through mixing, moisture changes, delivery, and application unless
a recorded physical loss removes biochar; a blend's dry solids require its
biochar share of solids to distinguish biochar from ingredients.
_Avoid_: equating blended-product dry solids with dry biochar; dry product mass.

**Output-bin layer**:
One production run's or product batch's remaining dry biochar in a storage bin,
with its source identity and physical placement date.
_Avoid_: treating an accounting layer as proof of a physically separate pile;
only a **split bin**'s sub-bins are physically separate.

**Draw method (feedstock bin)**:
How a draw takes wet mass from remaining deliveries. **Mass weighted** takes
from every delivery in proportion to its remaining wet mass. **In order** empties
one delivery before the next, using **Oldest first** or **Newest first**.
Feedstock bins have no sub-bins.

**Split bin**:
An output bin whose layers sit physically apart as **sub-bins**. The operator
records which sub-bins a draw came from and the order they were emptied;
otherwise the bin's **default draw order** applies. Feedstock bins use the same
stock mode as **In order**, drawing across deliveries without sub-bins.

**Default draw order**:
The order a **split bin** draws from its **sub-bins**: *Oldest first* unless
set to *Newest first*. The operator can override it per draw by choosing
sub-bins in order.

**Sub-bin**:
One layer of a split bin in its own bay, bag or heap, with its own moisture.
_Avoid_: using it for a layer in a mix bin.

**Mix bin**:
An output bin holding one well-mixed pile. Every draw takes each layer in
proportion to its remaining solids. Feedstock bins use the same stock mode as
**Mass weighted**, proportional to remaining wet mass without sub-bins.

**Departure moisture**:
The water fraction measured in material leaving a storage bin. It sets that
draw's dry mass. It changes the **estimated moisture** of what stays only if
subtracting the draw would leave less **wet stock** than dry solids: what stays
is then re-estimated at that draw's moisture until the next count.

**Wet stock** (output bin):
The wet mass a sub-bin or mix pile holds by the records: wet mass added less
wet mass taken out, from the latest count on. Dry biochar, not wet stock,
limits a draw, so wet stock can still show when biochar that dried in storage
has none left. A layer with no dry biochar left holds no wet stock.

**Estimated moisture**:
A sub-bin's or mix pile's water fraction by the records: what it was added
with, or the latest count. Draws leave it unchanged unless wet stock would fall
below dry solids, in which case the draw's measured moisture re-estimates what stays. A hint beside moisture
fields, never a prefilled value.

**Biochar share of solids**:
The fraction of a product batch's dry solids that is biochar, established from
its dry biochar and dry blend ingredients when the product is created.

**Stock reconciliation**:
A comparison of physically counted remaining stock with tracked stock on a
common mass basis, with any resulting stock adjustment recorded explicitly.

**Stock correction**:
A linked correction of an identified mistaken stock record that retains the
original entry and the explanation of its changed quantities or attribution.
_Avoid_: treating found material of unknown origin as a correction.

### Sampling, characterization & durability

**Sample**:
One lab-analysed **replicate** characterising a **credit batch** (the
protocol production batch), analysed by an ISO 17025 lab — a record
carrying *both* the sampling event (code, time, mass) *and* the lab
chemistry (organic carbon, hydrogen, H/C_org, ash, …). A sampled credit
batch carries **≥3 Samples**; their mean and standard deviation
characterise that batch's biochar. Each Sample belongs to **exactly one
credit batch**, recorded against it directly — the batch's biochar is
**commingled across its production runs**, so no single run is
attributable (a run link survives only on legacy rows as provenance).
The Sample inherits the **durability tier** (200- vs 1000-year) its
**facility** declares, carried through its credit batch, and the ≥3 must
be **representative of the full range of physical characteristics**
(particle size, colour) present in the batch — protocol §8.3.1. They need
**not** come from distinct production runs or distinct days; §8.3.1's
distinct-days language governs Method B's random-sampling cadence *across*
batches, not within one. The lab's certificate of analysis is attached
as a `lab_report` **document**, not a separate record. Distinct from the
in-process spot-checks logged against a **production run** (the
~2-hourly field measurements) — those are internal-only and never
submitted. _Avoid_: anchoring or characterising at the production-run
grain (characterisation, the ≥3 count, and the record itself are per
credit batch); treating the certificate as its own record; conflating
with reactor **readings** (telemetry).

**Replicate**:
The role a **Sample** plays within its **credit batch**'s set — each
lab-analysed Sample is one replicate, and a sampled credit batch carries
≥3 so a mean, standard deviation and outliers can be derived. Per
protocol §8.3.1 the ≥3 must be **representative of the full range of
physical characteristics available in the batch** and analysed
individually; they are **not** required to span distinct production runs
or days. The count is judged **per credit batch**, never per production
run. _Avoid_: replicate as a lab aliquot; counting the ≥3 at the
production-run grain; reading a within-batch distinct-runs/days
requirement into §8.3.1.

**Production process**:
A campaign of biochar production sharing **one feedstock under
consistent pyrolysis conditions** — the population a sampling regime
characterises over time, scoped to a facility. Many monthly **credit
batches** belong to one production process; it **spans reactors**
(physical reactor identity is *not* part of its boundary). A feedstock
change, a pyrolysis-condition change, or a flagged carbon-content
deviation starts a **new** production process — a deliberate operator
decision that resets sample counting to zero. In the system it is a
lightweight marker per facility and **feedstock type**: when the current
process started, plus the recorded **Method-B prerequisites**; it stores
no sampling regime — a batch's sampled/unsampled status is chosen per
**credit batch**. It only matters when Isometric is the certifier. Its
start date is the operator-entered date on which the process actually
began operating, not the date its database row was created; samples
before that date never count. _Avoid_: keying it to a reactor or to a
single credit batch; using record-creation time as the process start;
"campaign", "production line" as separate terms.

**Method A / Method B**:
The two biochar **sampling-frequency** regimes (Isometric Biochar
Protocol §8.3.1). The sampling unit is the **credit batch** (the
protocol production batch) — *not* the production run. *Method A*
characterises **every** credit batch; *Method B* is a reduced cadence
(≥1 sampled batch per 10) under which the registry estimates each
unsampled batch conservatively from the process's samples in the prior
6 months. The regime is not stored anywhere: each credit batch is
simply **sampled or unsampled**, chosen at batch creation, and
*unsampled* is selectable only once the process's **Method-B baseline**
is met and its **Method-B prerequisites** are recorded. A batch's
choice is fixed when its production period begins: becoming
Method-B-eligible later never reclassifies an in-progress or historical
batch. These name a *sampling* cadence only — they do **not** name any
durability or persistence model. _Avoid_: declaring the method per
reactor or per process as stored state; the production run as the
sampling unit; treating Method A/B as durability methods;
"representative method"; retroactively applying Method B.

**Method-B baseline**:
The agreed number (floor: 30, set in consultation with Isometric) of
qualifying Method-A **Samples** from one **production process** that makes
*unsampled* credit batches selectable. Counted live from samples dated on
or after the process's start date — not stored as an unlocked state; if
the count falls back below the threshold, new unsampled batches become
unavailable while existing batches keep their choice. This is an
eligibility threshold, not the rolling 6-month population used to
estimate a particular unsampled batch. _Avoid_: calling the rolling
eligible pool the baseline; counting samples from before the process
began; treating eligibility as a stored unlock.

**Method-B prerequisites**:
The three off-system agreements with Isometric that must be recorded on
a **production process** before its first *unsampled* credit batch: the
agreed baseline size (floor 30), the random-sampling-plan/PDD reference,
and the declared moisture pathway. Recording them is an admin
action and is what enables Method B for that process — there is no
separate unlock flag. A sample count can never infer them. _Avoid_:
"unlock" as a distinct stored state; capturing these per credit batch.

**Eligible sample**:
A **Sample** counted toward a **production process**'s Method-B
conservative estimate: one taken within the **6 months before** the
production batch being estimated, from that same process while it is
demonstrably stable. The registry's unsampled-batch estimate
(mean − standard error) and its 3σ winsorisation run over the **eligible**
population only; samples older than 6 months drop out. _Avoid_: conflating
the rolling 6-month eligible window with the lifetime ≥30-sample baseline
that unlocks Method B (a process can be unlocked yet hold few *eligible*
samples); scoping eligibility to a reactor or facility rather than the
production process.

**Method-B evidence snapshot**:
The immutable representations of the **eligible samples** used by a submitted unsampled
Method-B **Removal** (the registry's GHG Entry). Subject to the Method-B
baseline floor and normal validation, ordinary sample corrections remain
editable while no submitted Removal depends on them. Submission
dependency-locks every contributing sample version, even when the sample's
own credit batch or Removal remains draft; later changes require a
correction/supersession path rather than an in-place edit. This lock is a
decided target contract — its enforcement is not yet built (ADR 0017
amendment, 2026-07-12). _Avoid_: locking
every baseline sample merely because Method B was unlocked; checking only
whether the sample's own batch has been submitted; treating a mutable sample
ID alone as the evidence version (the snapshot needs an audit revision or a
canonical content snapshot/hash).

**Durability tier**:
The crediting time horizon a **facility** certifies its biochar against.
Isometric's soil module offers exactly two: *200-year* (modelled from
the H/C_org ratio and soil temperature) and *1000-year* (from random
reflectance R₀ and non-reactive carbon). A facility declares **one**
tier; its **credit batches**, their **Samples**, and its Isometric
**removal template** all inherit it — there is no per-batch or
per-production-process override. There is **no 100-year option** under
the Isometric biochar module — 100-year permanence belongs to other
standards (e.g. Puro / EBC) and to GWP-100, neither of which this system
credits against. _Avoid_: 100-year durability; a per-batch or
per-production-process tier; permanence period as a free-typed value.

**Carbon-rich-substance sequestration**:
The Isometric removal-template **component** (group `co2-stored`) that
turns applied biochar into the registry's stored-CO₂e figure. noma feeds
it from aggregated **Sample** chemistry and applied biochar mass; the
durable fraction (**durability tier**) scales the result. _Avoid_:
equating it with a CO₂e figure noma computes locally; "carbon component".

### External parties

**Supplier**:
An external organization feedstock is sourced from. A supplier has one
or more locations. Each location stores a separate distance and provenance
for each facility in supplier location facility distance rows. Feedstock
deliveries inherit the default location's pair for their facility. Saving a pair
fills missing distances on unlocked feedstock transport without changing a
recorded distance. Deliberately distinct from
**Customer** — the same real-world company in both roles is two records;
a unified party registry was considered and rejected.
_Avoid_: vendor, party, external organization.

**Customer**:
An external organization biochar is delivered to. A customer has one or
more locations; a customer location is a GPS-pinned application site
carrying per-site defaults. Customer location facility distance rows store
one distance and provenance per facility. Existing delivery transport keeps
its recorded distance when a location or pair changes. Saving a pair fills missing
delivery distances unless certification lineage is locked. Distinct from **Supplier**.
_Avoid_: client (collides with client components / API clients), buyer.

**Application site**:
The reusable agricultural destination represented by one **Customer** location.
Repeated applications at that location share the same site identity within one
certifier project. The same destination may need a distinct registry identity
when facilities submit it under different certifier projects. An application's
field identifier and coordinates describe that application event, not another
site.
_Avoid_: treating an application event or facility inventory bin as the site.

### Submission & registry

**Credit batch**:
noma's production-cohort unit of carbon accounting — the production
runs of **one feedstock** at one facility within a production window. Under Isometric, both the window and the member-run
span (earliest start to latest end) must cover less than one month. Other
certifiers have no month cap.
Complete runs are material members; failed runs attach only as emission contributors.
This makes a credit batch the Isometric protocol's **production
batch**: the lab-characterisation and sampling unit (one feedstock,
consistent pyrolysis conditions). The one-calendar-month cap is noma’s
conservative rule (ADR 0016), not a pinned Biochar v1.1 requirement. A facility running
several feedstocks in a month therefore has several **concurrent**
credit batches, one per feedstock. The `startDate`/`endDate` window
means production period, not application period. Batch members are
**production runs**. Each completed run joins the credit batch whose inclusive
window contains the day the run ended on the facility's calendar, in its time
zone, matching its organization, facility and feedstock. Lists and dashboards
date runs by the day they started on the facility's calendar. Matching runs
attach automatically while membership is unlocked, so the batch may be declared
before any runs exist. Application-by-credit-batch wet
and dry mass slices are derived from product provenance. A slice belongs to a
Removal only after its nullable ownership is assigned, so newly applied mass
from the same credit batch can remain unassigned for a later Removal without
changing the earlier one. A credit batch's production emissions are claimed by
at most one Removal. There is no claimant until the first successful Removal
submission records one, preventing double-counting across entries (ADR 0020).
Each emissions entry has a separate claim: one submission reserves it, then stamps
the sending Removal on it. This claim is independent of the batch production claim.
_Avoid_: batch, issuance; "production batch" as a separate entity —
the credit batch *is* noma's production batch.

**Already certified mark**: An operator marks a credit batch as already certified outside noma. The mark documents the operator's record and is independent of Isometric's issued state. Only a batch outside every Removal can be marked. Unticking **Already certified** reopens the batch under its usual locks.

**Certification readiness**:
The current assessment of whether a **credit batch** has the evidence and
linked data needed for certification. An open readiness issue is one
actionable group with one direct resolution destination; it is not a credit
batch lifecycle state.
_Avoid_: batch status, certification status; grouping missing data that must be
fixed in different destinations into one issue.

**Removal**:
The Isometric **submission unit** — a facility-scoped registry record
of verified, applied-biochar CO₂e accounting, held locally by a
`certifierRemovals` row. **N application-by-credit-batch slices map into one
Removal.** A credit batch may therefore contribute new applied mass to more
than one Removal over time. A Removal aggregates the deduped union of
**production runs** reached through its frozen application slices. Attribution
basis splits by emission-input bucket (ADR 0020): **stored** quantities
are ex-post applied-scoped (each run weighted by its applied share);
the **production** bucket submits in full, once, on the claiming
Removal. For **delivery**, the first Removal to send a trip counts its whole load
once for mass-distance transport (ADR 0020 decision 4). Mass-based biochar
transport stays application-scoped.
A Removal also sends the individual emissions entries its submission reserves,
stamping itself as their sender so each entry is sent once.
Submission is single-phase (`submitRemoval`) **to the registry**. There is
**no remote Removal status** in this integration, so a Removal's lifecycle
ends at *Submitted* (+ *Superseded* on a re-version) — never *Accepted* /
*Rejected*; that verifier lifecycle belongs to the GHG Statement. See
ADR 0003.

**GHG Statement**:
An **independent, period-anchored Isometric artifact** that rolls up
multiple **Removals** for a supplier-chosen reporting period. It is
**not** a synonym for a credit batch. Isometric creates a GHG Statement
from only `{ project_id, end_on }` and links Removals to it server-side
by reporting-period date range; local membership is reconciled back from
the statement's `removal_ids` (and stays **read-only** in noma — ADR 0004).
A GHG Statement is submitted to a **verifier** (not the registry directly);
its remote lifecycle runs *Awaiting verifier → Verified → Credits issued /
Verification failed*, read from `latestSubmission.metadata.remoteStatus`.
_Avoid_: equating a GHG Statement with one credit batch; attributing a
verifier status to a Removal.

**GHG Statement report**:
The supplier-generated, versioned PDF that explains one **GHG Statement** and
its authoritative Isometric GHG Entry totals to the verifier. noma prepares a
frozen version from live registry facts, an Admin reviews and approves
it, and Statement submission supplies its URL to Isometric. Versions progress
*prepared → approved → submitted*; their frozen content is never overwritten,
while lifecycle metadata and the revocable token digest advance in place.
Changed live facts require a new version. The verifier URL is a bearer capability whose
random per-report token is stored only as a digest and may be rotated to revoke
the previous link. Distinct from Isometric's **GHG Statement** record and from
the Submission ledger. An explicit external report URL remains a separate
submission fallback and has no generated report version. _Avoid_: public
document (the storage object remains private); reusing a prior version after
live inputs changed; verifier login link.

**Reporting period**:
The time window a **GHG Statement** covers — the supplier chooses the
end date, Isometric derives the start. Distinct from the LCA window
(≈1 year for the Sifuri Halisi project), within which many monthly
credit batches and several GHG Statements fall.

**Submission ledger**:
The local journal (`certificationSubmissions`) of every outbound registry
submission — one row per (entity, version), status *draft → submitted →
accepted / rejected / superseded*. Every submit attempt is decided against
the ledger's latest row, never against the registry directly.
_Avoid_: sync log, submission history.

**Claim**:
The decision of what a submission attempt may do against the **submission
ledger**: create a new version, resume a stale draft, return the existing
result idempotently, or block.
_Avoid_: lock (the claim is a decision; the lock is one of its inputs).

**Measurement-sample submission**:
The Isometric API object noma's sandbox-only submission path currently builds
to carry durability chemistry: **one per noma Sample**, with that Sample's
stable identity, sampling instant, and paired raw chemistry values. A sampled
credit batch therefore builds ≥3 measurement-sample submissions; their ordered
Datapoint IDs feed the registry component's replicate lists. Batch product mass
is transported separately as one direct Datapoint, never repeated as a property
of each physical Sample. This remote record grain remains externally
unconfirmed pending fresh sandbox validation, and production submission stays
blocked. _Avoid_: calling it a "sample" unqualified (collides with the lab
Sample); aggregating the ≥3 Samples into one mean + standard-deviation request;
presenting the pending remote grain as registry-confirmed.

**Noma evidence role**:
The per-source classification that maps an evidence document or generated
ledger to one or more intended registry inputs. Application-boundary logbooks
use `inventory`; bills of lading use `feedstock_bill_of_lading` or
`delivery_bill_of_lading` according to their lineage; generated ledgers use
`transport_evidence_ledger` or `durability_evidence_ledger`. One role can target
several inputs, and different evidence roles can support the same input. For
example, `inventory` and `durability_evidence_ledger` can both support
`product_mass` with different Source documents.

**Monitored input**:
An Isometric removal-template input whose value comes from the
supplier's operational data, supplied per submission.
_Avoid_: variable input, measured input.

**Fixed constant**:
An Isometric removal-template input bound in the registry to a
policy-level value (an emission factor, a global-warming potential) —
the same for every submission. Contrast **monitored input**.

**Removal template**:
The Isometric template (credit type REMOVAL) a **Removal** is built from. It
lists the components Isometric expects, in groups. Each facility has one
Removal template, and its **credit batches** use it. An Admin sets it in the
"Set Removal template" dialog (Settings, Removal templates, "Set template"):
pick the template, then check what changes. Setting it switches every credit
batch whose Removal is not sent; batches whose Removal is sent or certified,
and archived batches, keep their template. A credit batch page shows its
template read-only. The dialog lists every Removal template in the project;
those that do not fit the facility are marked "Does not fit" and cannot be
picked. Admins set up templates; Members read the summary card. Component
decisions are stored per organization and template, so they apply to every
facility using it.
_Avoid_: GHG entry template (the registry's API name), template pin, active
template.

**Component**:
One entry of a **Removal template**, named as Isometric names it: Isometric
builds each component from a component blueprint, and groups components into
component groups. Its decision covers its scope, its **automatic datapoints**
and whether it takes **emissions entries**. A template's component decisions
are made once, and every facility and credit batch using that template follows
them. noma proposes a decision where it can; an Admin decides. Say
"template component" only where "component" alone is ambiguous. The emissions
pages use the same word.
_Avoid_: line, emission line, template line, template input.

**Components to decide**:
The components without a saved decision, always shown with their count
("3 components to decide"). A Removal template with components to decide
blocks the Removals of every credit batch on it. A component added to a template
after setup reopens as "1 to decide". The link to settle them reads "Answer in
Settings": it opens the Set Removal template dialog, whose Check step asks the open questions, for that
template where the page knows it, and Removal templates in Settings otherwise. A decided component noma cannot
fill links "Open Removal templates" (the Settings pane) instead.
noma decides what it can; the Check step asks only the rest. In the New Removal checks
this is the **Components decided** check; the batch's own template choice is
the **Template set** check.
_Avoid_: lines to decide, needs review, unresolved, template review.

**Automatic datapoints**:
The noma records that fill a **component** by themselves, for example
feedstock transport legs or generator diesel from production runs. Isometric
calls each submitted value a Datapoint, and one component can take several (a
transport component takes distance and mass).
_Avoid_: automatic figure, records source.

### Provenance & lineage

**Record lock**:
Whether a record can change because of what uses it. **Open** means nothing
uses it. **In use** means a later record took a number from it; numeric facts
stay protected until that dependency is corrected or removed, while reference
codes and notes may remain free. A registry-held **Sent** lock covers every
field once registry creation starts for the Removal. A fresh return
of the covering statement from Isometric can remove that lock. Existing
dependencies still apply. A credit batch held by its own **Already certified
mark** also has a **Sent** lock. Its name, site management notes and mark stay
editable. Untick **Already certified** to remove the mark.
_Avoid_: treating a failed submission attempt as a verifier rejection, or a
latest failed attempt as proof that earlier submissions no longer hold the record.

**Rollback**:
The upstream trace from one **application** to its originating feedstock
batches, through the custody path Feedstock (+ Reactor) → Production Run
→ Biochar Product → Order → Delivery → Application.
_Avoid_: trace-back, upstream graph.

**Roll-forward**:
The downstream trace from one member **production run** to wherever its
biochar is now: Feedstock (+ Reactor) → Production Run → Biochar Product
→ Delivery, stopping at the last recorded step. It makes a credit batch
traceable before its first application.
_Avoid_: forward trace, pending lineage.

**Roll-up**:
The merged lineage of one **credit batch** — every derived member
application's **rollback** combined, plus each member run's
**roll-forward** for records no rollback reaches, production runs
deduped. Applied masses come from the rollbacks only. Mirrors how a
**Removal** aggregates runs. The chain-of-custody page is anchored on
this; a single application's rollback is its drill-down.
_Avoid_: aggregate view, batch graph.

**Trail**:
The dated, evidence-annotated reading of one application's **rollback** —
each custody step with its date and what attests it (documents, samples,
distance provenance). One reading, not two: it merges what a "timeline"
and an "attestation ledger" would each show.
_Avoid_: timeline, ledger, audit log.

**Mass balance**:
The mass flow reading of a **credit batch**, drawn as a waterfall in kg:
feedstock → production runs → biochar lots → applied, with every loss drawn as
an explicit labeled exit — **conversion loss**, in-storage mass. It starts on
the wet feedstock when every member run's draws carry a wet mass and every dry
input is known, with water driven off as the first exit, and is dry kg from
there on; otherwise it starts on the dry feedstock. Columns are never
normalized. It carries no CO₂e: that is registry-owned.
_Avoid_: volume flow.

**Conversion loss**:
The pyrolysis mass not retained in biochar (syngas, vapour, ash) —
expected process physics, not an error or a leak.
_Avoid_: shrinkage, waste.

**Evidence method**:
The per-application declaration of how the application site is evidenced under
Agricultural Soils v1.1: *location* (the application GPS coordinates, normally
derived from the delivery's customer), *boundary* (a GIS field-boundary
reference), or *visual* (geotagged and dated photos/video). Exactly one method
is declared per application. The creation UI defaults to *location*, lists GIS
as the second alternative, and shows *visual* as unavailable. A complete GPS
pair is required when location is selected. Evidence-health counts remain
informational and do not gate certification submission.
_Avoid_: proof type, documentation mode.

**Geotag flag**:
The recorded outcome of checking an evidence photo's embedded GPS and
timestamp. A photo without them is accepted but flagged — the gap
surfaces as evidence health, never as an upload error.
_Avoid_: validation failure (the photo is not rejected).

**Distance override**:
A positive one-way distance saved on a feedstock or delivery when its route
needs an explicit distance instead of the location's facility default. The
record stores the override, its provenance and an optional note. Derived legs
keep their recorded distances: changing a location default affects future
records, while pair saves can fill missing distances on unlocked records.
Clearing a feedstock override deliberately derives its leg from the current
supplier default location and facility pair. Clearing a delivery override
restores its independently recorded pair distance. Refresh from location is a
separate deliberate, version-checked correction of a derived distance; it
re-stamps the current pair and resyncs transport. Submitted and certified
lineage remains locked.
_Avoid_: treating the override as the primary distance value.

### Geography & transport

**Transport distance**:
The one-way road distance (km) of a **transport leg**. Transport calculations
use this distance directly, once; no return leg is added. The map's routing service uses coordinates and a road graph to
produce an **estimate** of the hauled distance. It
is a *suggested default*, always operator-editable, and in the same
measured-vs-derived family as an **emission estimate**. Document-backed
distances (bill of lading, weigh ticket) are the authoritative form.
_Avoid_: treating a routed distance as a measurement.

**Delivery line**:
One order shipped from one source bin on a delivery.

**Distance source**:
The provenance of a stored distance — `map_estimate` (routed via the
map's routing service), `manual` (hand-entered), or `document`
(bill-of-lading / weigh-ticket backed). Lives wherever a distance can be
written (supplier location and facility pair, customer location and facility pair, transport leg) and is inherited by
a derived leg from its location and facility pair. Orthogonal to a leg's
`isDerived` flag. Without a configured routing key there is no
`map_estimate` path — distance entry stays manual.

**Transport evidence**:
Retained documents supporting a transported record, such as a bill of lading,
weigh-scale ticket, or other classified transport file. Uploads are generally
optional. See **Proof of delivery** for the delivery submission requirement.
The saved **Distance source** and uploaded
evidence remain separate facts: uploading a file never changes the source,
and selecting `document` never proves that a file exists. _Avoid_: inferring
classification from a filename; requiring document provenance and an upload
as a composite certification gate; requiring both a bill of lading and a
weigh-scale ticket.

**Proof of delivery**:
An uploaded, delivery-owned delivery receipt, bill of lading or delivery photo.
Each delivery in a **Removal** needs one before submission, independent of the
template's transport categories; saving a delivery without one is allowed,
and a pending upload is not proof.

### Operational oversight

**Attention item**:
A computed operational gap or next action surfaced from existing MRV
records — for example missing evidence, blocked certification readiness,
a failed verifier submission, or an active production run. It has no
independent lifecycle, assignee, or completion state; it disappears when
the underlying record changes.
_Avoid_: todo, task (unless a future manual work system is built).

**Setup step**:
A computed **first-run provisioning** gap surfaced in the getting-started
guide while a new facility is being set up — for example a facility with no
reactor, an unconnected registry, or an org with no supplier yet. Like an
**Attention item** it has no independent lifecycle, assignee, or completion
flag: it is derived from record existence and disappears when the underlying
record is created, so the guide self-clears once the last Setup step is
satisfied. Distinct from an **Attention item**, which surfaces *operational,
recurring* MRV gaps (missing evidence, readiness blocks); a Setup step is a
one-time *setup* gap. _Avoid_: onboarding checklist item with saved per-step
state; conflating with **Attention item**.

**Plausibility warning**:
An advisory that recorded values are valid but fall outside an expected
range or relationship. The record may be saved only with an acknowledgement
that preserves the justification, observed values, actor, and time; this is
distinct from both a validation error and a certification-readiness gap.
Rules have versioned system defaults and may carry an Admin-managed
Organization override. Disabling a plausibility rule suppresses only that
advisory and never relaxes a data invariant, such as the prohibition on
overdrawing a storage bin.
_Avoid_: validation error, readiness gap, override.

### Tenancy

**Organization**:
A biochar operator company onboarded onto noma — the tenant boundary.
An Organization owns one or more **facilities**, and **every domain
record belongs to exactly one Organization** — including master data
(suppliers, customers, vehicles, drivers, feedstock types). Nothing is
shared across Organizations; new Organizations are seeded with a
starter catalog instead.
_Avoid_: client (collides with client components / API clients), tenant
(infrastructure word, not domain word), company.

**Platform Admin**:
A noma platform operator (Maji / Dark Earth staff). Creates and manages
**Organizations** and their users, and may enter any Organization's
workspace with full read/write — organization isolation is policy
toward other organizations, not toward the platform. Replaces the old
global `admin` role.
_Avoid_: superadmin, root.

**Member**:
A user's belonging to an **Organization**, carrying one org role —
*Admin* (full organization control) or *Member* (day-to-day MRV data entry). A user may
hold memberships in several Organizations, though one is the norm.
_Avoid_: teammate, seat.

**Admin**:
An Organization role with full control of its settings and members, including
registry-facing submissions. Organization deletion through the plugin is refused;
organization lifecycle belongs to Platform Admins. The first member is an
Admin. An Organization must keep at least one Admin: the last Admin cannot be
demoted, removed, or leave until another member becomes an Admin. Replaces the
former Owner role. Distinct from **Platform Admin**.

### Connected apps

**Connected app**:
An app a person has allowed to act for them in one **Organization**, within
permissions they approve. This is the app-facing term shown in Settings.
_Avoid_: integration, API key, OAuth client when writing interface copy.

**OAuth client**:
The technical identity of an app that requests a person's permission to use
noma; one OAuth client can have many **Connected apps** belonging to different
people or Organizations.
_Avoid_: client in operator-facing copy; treating the app identity as one
person's connection.

## Relationships

- An **Organization** owns one or more facilities; every domain record
  belongs to exactly one **Organization**
- A user holds one or more **Memberships**, each in one **Organization**
  with one org role; a **Platform Admin** needs no Membership to act
  inside an Organization
- The LCA window contains many monthly **Credit batches**
- **N assigned application-by-credit-batch slices** group into one **Removal**;
  unassigned slices remain available for later Removals, so one credit batch
  may contribute later applied slices to later Removals
- A **Credit batch** aggregates many **Production runs**
- A **Removal** is the Isometric submission unit. It aggregates the deduped
  union of **Production runs** reached through its frozen application slices;
  attribution basis splits by
  emission-input bucket (ADR 0020) — production is claimed in full once
  by the claiming Removal. For mass-distance biochar transport, the first Removal
  to send a delivery counts its whole load once (decision 4). Mass-based biochar
  transport and stored quantities follow the application slices.
- A **GHG Statement** rolls up many **Removals** by reporting-period
  date range
- A **Removal** is built from **Monitored inputs** (per-submission data)
  and **Fixed constants** (registry-bound policy values)
- An **Emission estimate** is configured per facility and supplies
  **Monitored input** values noma does not measure directly

## Example dialogue

> **Dev:** "The template wants pyrolysis-stage electricity separately
> from biomass-stage electricity — do operators record that?"
> **Domain expert:** "No. On-site we read one electricity meter for the
> whole operation. Splitting it across **process stages** is an
> **emission estimate**, not a measurement."
> **Dev:** "And staff travel — is that per **production run**?"
> **Domain expert:** "No, that's a **reporting period** figure. It
> doesn't belong on a run."

## Flagged ambiguities

- "energy" was used for both grid electricity and **genset energy** —
  resolved: they are distinct inputs with distinct carbon intensities.
- "diesel" conflated genset diesel and startup/plant diesel — resolved:
  genset and startup diesel are recorded separately in litres and submitted
  by volume.
