# Lane Y: Codex review-condition closures (E1-E4, G1-G2)

Source-only. Base: integration/acc-01 at cf8a459. Input: R4 Claude review of Codex PRs #290 (lane E) and #291 (lane G). This is Claude work, additive only, and is not independent review or Codex acceptance. No Codex-owned file was edited. No merge, deploy, live DB, network or paid call.

## Added files
| File | Closes |
|---|---|
| src/performance-evidence/evidenceClassMap.js | E1 |
| test/acc-y-evidence-class-map.test.js | E1, E3 |
| test/acc-y-metric-dictionary-connector-incompat.test.js | E2 |
| test/acc-y-content-dna-read-allowlist.test.js | E4 |
| test/acc-y-generation-ledger-idempotency.test.js | G1, G2 |

## E1 evidence-class mapping
Frozen one-to-one map: provider_verified<->PLATFORM_VERIFIED, customer_attested<->CUSTOMER_ATTESTED, simulated<->SIMULATED. estimated_suitability has NO existing label. It is documented as NEW and unmappable until the founder decides; the mapper throws EvidenceClassMappingError (fail closed) in both directions. Unknown values, prototype keys and non-strings throw. Tests show round trip identity (no upgrade) and that the dictionary refuses every cross-class request for every metric. Nothing consumes the map yet. Open: founder decision on estimated_suitability; Codex/captain to decide whether C4 names or the old labels are canonical (this map keeps both and allows neither to drift).

## E2 dictionary vs live connector check (expected fail-closed)
metricDictionary is a registry, not a connector dictionary. The check in src/learning-persistence/service.js (measurement_context branch) needs version equality, `definition.unit === observation.unit` and `definition.attributions.includes(attribution)`. Precise incompatibilities, all pinned by test:
1. no metric has `attributions`;
2. revenue/value unit is `currency`, not one of count|gbp|usd|eur;
3. watch_time_seconds (`seconds`) and completion_rate (`ratio`) have no Observation.unit equivalent;
4. version `metric-dictionary.v1` is not any connector's version unless a connector declares it.
Test drives the real DurableLearningService.ingest with a scripted client: every one of the 8 verified metrics is rejected with EVIDENCE_DICTIONARY_REQUIRED and nothing is stored; a control with a live-shaped dictionary is accepted; adding only `attributions` still rejects revenue (unit), so both fixes are required before wiring.

## E3 platforms_supported empty
Test asserts it is empty for every metric, that 8 metrics nominally allow provider_verified, and that under the fail-closed consumer rule (class allowed AND at least one platform declared) none is reachable today. It also asserts `x` is not present. Codex to decide whether to rename/document the field as "not yet declared (UNRESOLVED)".

## E4 content-dna read allow-list and contract gap
Pinned response: `{contract_version, dna, next_cursor}`; rows have exactly dna_id, job_id, campaign_id, variant_id, revision_id, payload, created_at, approval_id. Payload (returned whole) = DNA body + `generation_profile{id,version,provider_model}` + `source_assets[]{asset_id,mime_type,media_kind,generation,sha256}`. The test fails if the SELECT list or payload gains or loses any field.
CONTRACT GAP for Codex to decide: docs/contracts/acc-01/intelligence-read.json documents none of these. `provider_model` and `source_assets` (with `sha256` and `generation` of reference media) are exposed to every workspace member and are not in the contract. Either project the payload to an allow-list (drop or HMAC them) or document them, and add response schemas and error codes (400/401/404/503) to the JSON. A third test deliberately fails when the contract starts mentioning these names, so whoever closes the gap must update the allow-list.

## G1 generation ledger idempotency
Tests use a fresh GenerationBillingOrchestrator over the same repository (state lost), re-executing the same job: ledger byte-for-byte unchanged, one reservation, one debit, balance unchanged, and the keys presented to the billing service are the deterministic financialIdempotencyKey values. Also covers the failed-then-released path. Note: the replay re-runs the provider operation (providerCalls == 2); only the ledger is protected. Whether a restarted worker should re-call the provider is a Codex/captain question.
Subtlety found: with the in-memory repository a random key is also partly caught by the logical-key dedupe (`reservation:<generation_id>`), which surfaces as DuplicateFinancialEffectError and then GenerationBillingUnavailableError. The test therefore requires the replay to succeed and to present identical keys, which is the property that holds on Postgres as well. Postgres behaviour was not run.

## G2 monthly grant key
Spy on grantMonthlyCredits through three invoice.paid deliveries with different event ids: the key is always `monthly:<subscription>:<period start>`, and one grant exists.

## Mutation results (throwaway copies under scratchpad y-mut, repo untouched)
- M5 random generation ledger key (src/generation-billing/service.js): new G1 tests 1, 2, 3 FAIL (red); G2 passes. Caught.
- M1 random monthly-grant key (src/billing/stripe/service.js): G2 test FAILS (red); G1 passes. Caught.
- E4 extra SELECT column (src/creative-intelligence/service.js): allow-list test FAILS (red). Caught.

## Remains for Codex
Decide E1 canonical vocabulary and estimated_suitability; E2 wiring (attributions plus unit map) or document as registry-only; E3 field naming; E4 projection vs documentation and contract schemas; replay-calls-provider behaviour in G1; E5/E6/G3 (fake-based contract test, SQL-substring stub) from R4 are untouched. Postgres-backed paths unverified.
