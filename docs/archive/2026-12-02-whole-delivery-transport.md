# 2026-12-02: Whole-delivery transport (#1724)

`PRODUCTION_CLAIM_POLICY` v6 counts the whole wet load for the mass-distance
input on the first Removal to send a delivery. Later Removals count zero for
that trip. Migration 0180 adds the delivery reservation and claim columns.
A submitted replacement releases deliveries it omits.
[ADR 0020, decision 4](../adr/0020-production-emissions-front-loaded-per-credit-batch.md#decision)
