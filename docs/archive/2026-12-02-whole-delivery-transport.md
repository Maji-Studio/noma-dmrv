# 2026-12-02: Whole-delivery transport (#1724)

`PRODUCTION_CLAIM_POLICY` v6 counts the whole wet load for the mass-distance
input on the first Removal to send a delivery. Later Removals count zero for
that trip. Migration 0180 adds the delivery reservation and claim columns.
Like the production claim, the delivery claim is stamped at finalization and
released only when its Removal is deleted. An earlier submission that sent
zero for the trip keeps that result after the owner is deleted.
[ADR 0020, decision 4](../adr/0020-production-emissions-front-loaded-per-credit-batch.md#decision)
