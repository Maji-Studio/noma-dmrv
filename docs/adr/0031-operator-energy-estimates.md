# noma shows operator energy estimates from facility emission factors

**Status: Accepted** (2026-10-01); **estimates paused** (2026-10-16, see below). [Plan](../archive/plans/2026-10-01-energy-page.md). Amends [ADR 0018](./0018-isometric-owns-project-emissions.md) for display only.

> **Amendment 2026-10-16: estimates paused.** Kenji removed estimated CO₂e from
> the Energy page and the "Emission factors" settings section
> ([#1091](https://github.com/Maji-Studio/noma-dmrv/issues/1091)): "its just a
> hurdle that we have different numbers locally and in conjunction with
> isometric its datapoints." The page shows recorded activity only (litres,
> kWh, tonne-km), as the monthly report does, and the per-credit-batch activity
> in `buildEnergyBreakdown` stays. The bullets below about factors, estimates
> and the "est." label describe the paused design. The `facility_emission_factors`
> table stays dormant (no reader, no writer; see
> [open-questions.md](../open-questions.md#energy-estimates-paused-energyemission-factors---dormant));
> resuming means rebuilding the settings form and the read.

> **Amended 2026-11-05** ([#1600](https://github.com/Maji-Studio/noma-dmrv/issues/1600), Kenji's decision): the pause above covers the facility-factor energy estimates, and it stays. One exception: a time-based line (`time_based_emissions`, such as the pyrolyzer CH₄ and CO lines) shows a CO₂e preview next to its operating hours, computed from the template's own fixed rate (`emissions_per_unit_time`). The preview is display only and never submitted. Isometric's figure is the official one and can differ by rounding.

> **Amended 2026-12-01** ([#1722](https://github.com/Maji-Studio/noma-dmrv/issues/1722), [#1723](https://github.com/Maji-Studio/noma-dmrv/issues/1723), Kenji's decision): the #1600 exception now covers every component with exactly one monitored input and exactly one fixed carbon factor on the Removal template (diesel, grid electricity, transport, time-based lines). The factor is read from the template observation, so it is Isometric's own constant: noma keeps no factor form and the `facility_emission_factors` table stays dormant, which is what the 2026-10-16 pause objected to (two sets of numbers). A component with several monitored inputs, or without a fixed factor, gets no preview and is named "not in preview". From the previews noma shows a net preview per credit batch (CO₂e stored less the previewed emissions) on the Emissions tab, in the credit batch's key numbers and on Traceability; a component missing from the preview, or whose records lack a reading, keeps its known amount and the net can only be lower. (The "at most" and "at least" wording this amendment first used is replaced by the 2026-12-04 amendment below.) Delivery transport and the safety margin preview what the batch's Removals send, per [ADR 0020](./0020-production-emissions-front-loaded-per-credit-batch.md) decision 4 as amended for #1749. Sequestration supplies the stored side of the balance. Without a Removal template there is no CO₂e preview at all. All of it is display only and never submitted; Isometric's figure is the official one.

> **Amended 2026-12-04** ([#1767](https://github.com/Maji-Studio/noma-dmrv/issues/1767), agreed with Isometric): transport previously counted the round trip; it now counts each leg's stored one-way distance. The attribution bullet in the Decision below states the current rule.

> **Amended 2026-12-07** ([#1779](https://github.com/Maji-Studio/noma-dmrv/issues/1779), Kenji's pick q1 on the [answer page](https://claude.ai/artifact/XpZe2Q5twQs2Y8L5eLfgwA)): the net preview counts only what the batch's Removals send. Its stored side is CO₂e stored of the applications a Removal holds, drafts included, which is the set the safety margin and delivery transport already preview ([ADR 0020](./0020-production-emissions-front-loaded-per-credit-batch.md) decision 4 as amended for #1749). Before this, stored carbon counted every application while those two emissions counted only held ones, so the net ran high until every application sat in a Removal. "CO₂e stored" in the key numbers stays the whole batch. While applications are left out, the stored column, the chart captions and the sentence say "CO₂e stored in Removals", the key number's net line reads "… in Removals after emissions (preview)", and one line names them ("1 application (182.2 kg CO₂e stored) is not in a Removal yet."; read-only batches say "is not in any Removal"). That line shows even when there is no numeric net or the emissions read fails, and drops the bracket when their CO₂e stored is unknown or no application is in a Removal. Each side is known on its own: a missing reading outside every Removal leaves the stored side intact. With no application in a Removal there is no stored side, also behind a batch-wide gate: the preview shows the emissions alone with that line, never a negative net. Agent's calls pending Kenji's confirmation (as logged in `docs/design-decisions.md`): the "in Removals" labels and net line, and this zero-held rule.

> **Amended 2026-10-19** (proposed 2026-10-15): [ADR 0032](./0032-per-batch-emissions-entries-bound-to-template-lines.md)
> moves operating emissions onto Removals as per-batch emissions entries.
> Estimates stay display only. ADR 0032 was accepted on 2026-10-19. The text
> below stays in force until it is fully implemented.

Operators asked how much a credit batch, production run, delivery or application emitted. ADR 0018 keeps every emission figure in Isometric, so noma had nothing to answer with: `/energy` listed four all-time activity totals. The registry's numbers are not a substitute. They arrive per Removal, after submission, and only for what was submitted.

## Decision

- Each facility carries its own **emission factors**: kg CO₂e per litre of diesel, per kWh of grid electricity and per tonne-km of road freight, plus a source note (`facility_emission_factors`). Owners and Admins set them in Certification settings; they need no registry link. Diesel and road freight prefill with the DEFRA 2024 values the sandbox template uses; grid electricity has no default because it is country-specific.
- The energy page multiplies recorded activity by those factors and labels every result as an estimate. Without factors it shows activity only, in the units operators enter.
- Estimates never reach a submission. Isometric stays the system of record for project emissions and applies the factors bound on its own template; ADR 0018's journal removal and scope guard are unchanged.
> **Amended 2026-12-04** ([#1768](https://github.com/Maji-Studio/noma-dmrv/issues/1768), [#1769](https://github.com/Maji-Studio/noma-dmrv/pull/1769), Kenji's pick on the [answer page](https://claude.ai/artifact/Xm7NKxiiYf5SzPNuUrLYAj): "i hate at most"): CO₂e figures are plain numbers, rounded to the nearest displayed digit, with no "at most", "at least", ≤ or ≥. The one reason line under the net is the only place that says what is missing: components with no preview, records without a reading, manual entries that need attention, blank required components ("nothing recorded yet") and delivery trips with no vehicle or no component. The flags behind the wording (a net that can only be lower) stay.

- A missing reading stays missing. It is counted and shown, never read as zero, so totals over records with gaps are a floor. A feedstock moved partly by rail, ship, pipeline or air counts as missing too: only road freight has a factor, and pricing those legs as road would overstate them.
- Attribution follows the saved provenance. Feedstock transport counts once, on the owning run, the earliest complete material member or attached failed contributor that drew it, as the Removal does (#1487, #1522). A delivery or application carries its source runs' production energy by dry mass. Transport uses each leg's stored one-way distance (#1767). The other rules are in the plan; feedstock transport ownership replaces its wet-mass split.

## Consequences

- noma and Isometric can show different CO₂e for the same records. The factors differ, and the estimate covers only the six recorded sources while the registry adds project-scope components. The page marks every figure "est." and the settings section says the factors are not sent.
- `scripts/isometric-bootstrap-constants.ts` stays the registry template's source. The form prefill constants were deleted with the form on 2026-10-16.
- The old submission preview on `/energy` is gone. The Removal flow shows what is submitted.

## Failed-run activity

Energy and emission allocation use the shared emission contributor mapping.
An attached failed run contributes full automatic activity to the same batch
as the Removal; an unattached failed run stays in allocation's **Not yet** column.
Energy facility flows and run lists retain facility-local start-day dates.
Batch activity uses the end-day attachment, so calendar flow totals need not
match a batch cohort. Failed output fields never add biochar mass to Energy.
