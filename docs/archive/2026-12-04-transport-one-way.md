# 2026-12-04: Transport counts one-way distance (#1767)

**Decision.** Each transport leg counts its stored one-way distance. The
round-trip doubling is removed. Isometric agreed on 2026-12-04 under GHG
Accounting v1.1: "Other approaches may be allowable on a case-by-case basis in
agreement with Isometric".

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
