# 2026-12-04: Transport counts one-way distance (#1767)

**Decision.** Each transport leg counts its stored one-way distance. The
round-trip doubling is removed. Scope: the Dark Earth Carbon project's road
transport with the bound GLEC rows. The default it departs from is Transportation
v1.1 Measurements: "When no onwards journey information is available, the full
round trip must be assumed in calculations."
([source](https://registry.isometric.com/module/transportation/1.1?tag=1.1.0)).
The basis is [GHG Accounting v1.1, Transportation Emissions](https://registry.isometric.com/module/ghg-accounting/1.1#transportation-emissions):
"Other approaches may be allowable on a case-by-case basis in agreement with
Isometric." The project pins Biochar v1.1. Isometric confirmed in writing on
2026-12-04; the confirmation is kept with the project's PDD records.

**Evidence.** The bound factors are GLEC V3.2 rigid-truck diesel WTW rows
(0.272 kgCO2e/t·km feedstock, 0.233 biochar), read from sandbox template
`rvt_1KS4S43VPSBXA26X` on 2026-10-14
([#961](https://github.com/Maji-Studio/noma-dmrv/issues/961#issuecomment-6171802000)).
GLEC default road intensities include average loads and empty running.

**Code.** Legs, the Removal payload, the evidence ledger PDF and the emission
previews use the one-way distance; copy and rails say "one way". The
`round-trip.ts` seam is gone.

**Effect.** Removals sent before the change keep what they sent at Isometric.
In noma, a Removal sent with doubled transport compares as changed and shows
Resubmit needed. Production had 0 GHG entries at the change.
