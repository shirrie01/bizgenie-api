# C3 — Provider evidence verification and reconciliation (draft, closed by default)

Status: source only. Not mounted in `createProductionApp`. No activation is implied or requested. A0/A1 LOCKED, A2 HOLD.

## Capability matrix (what a provider can actually prove)
| Provider key | Can prove "generated" | Can prove "not generated" | Basis | Always manual |
|---|---|---|---|---|
| `google-vertex-ai-veo` | Yes, only when the marker holds the operation id and the provider reports the operation completed | **No** | `fetchPredictOperation` by operation name | ambiguous submission with no operation id; operation running; operation error |
| `openai-image` | No | No | no lookup API is used or assumed | everything |
| `google-vertex-text` | No | No | synchronous call, no operation handle | everything |

A timeout, a missing record, a still-running operation or a provider-reported failure is **never** evidence that nothing was charged.

## Components (`src/generation-billing/evidence.js`)
- `createEvidenceVerifier` — the injected `evidenceVerifier` for `GenerationReconciler`. Binds adapter output to the original marker (tenant, job, generation, operation reference), checks capability, provenance token, freshness (24 h max age, 5 min future skew), derives a write-once `evidence_ref` = `<provider key>:<sha256(binding)[0..32]>`, emits an audit event for every decision. Any doubt throws (reconciler reports `RECONCILE_EVIDENCE_UNVERIFIED`, reservation stays held).
- `createVeoEvidenceAdapter` — read-only provider status check for the operation in the accepted marker; only `completed` maps to `generated`.
- `reconcileTenantBatch` — bounded, single-tenant scan; server-side job loader; per-job isolation; restart-safe (state lives in durable ledger claims; a crash after claim is finished by the next scan with the same proof).
- `composeReconciliation` — returns `null` unless `BIZGENIE_RECONCILIATION_ENABLED=true`; enabled but missing ledger/orchestrator/verifier or `BIZGENIE_RECONCILIATION_MIN_AGE_MS` (≥ 60000) throws at startup.

## Operator procedure (manual, per held reservation)
1. `inspect` the marker (read-only): state, `result_ref`, age. Do nothing before the minimum age.
2. If `result_ref` is present and provider is Veo: run the scan for that tenant. Completed operation → `resolved_generated`, one debit.
3. Otherwise (no reference, other providers, running/failed operation): escalate to the founder with job id, tenant, marker state and provider console evidence. Resolution without verifier evidence is not available in code by design.
4. Never release credits because time has passed. The cost of an unbillable provider output is a separate commercial decision (see the cost-allocation note).

## Not in scope / still required before any activation
Mounting the ledger and reconciler in production, an approved A-03 migration, a real `resolveProviderKey` and job loader, and founder approval of the minimum age.

## Production composition (stacked change; still closed by default)
- `BIZGENIE_DISPATCH_LEDGER_ENABLED=true` builds ONE `PostgresDispatchLedger` (`src/generation-billing/composition.js`) and `createProductionApp` hands the same instance to the billing orchestrator, the premium worker services and `createApp` (`dispatchGuard`: text, image, video). Startup fails if the flag value is invalid, the pool is missing, the marker table is absent (migration item 7 is an unapproved draft), or the orchestrator and guards do not share the ledger (`DISPATCH_LEDGER_MISMATCH`).
- `BIZGENIE_RECONCILIATION_ENABLED=true` additionally needs the ledger, `BIZGENIE_RECONCILIATION_MIN_AGE_MS` (>= 60000), a job repository, the video provider and repository. The provider is derived server-side from the stored job's execution class; only `video.*` has an adapter. No route is mounted.
- Reality check on marker states: a Veo operation reference exists only once the marker is `accepted`. `ambiguous`/`dispatching` markers have no reference, so Veo evidence cannot resolve them: they are manual escalations. For accepted markers the reconciler has a separate, operator-targeted `resolveAccepted` (provider-verified "generated" only; settle idempotently, then `accepted -> resolved_generated`; never a release). The pending scan never includes accepted markers; name the jobs via `acceptedJobIds`.
- Stop conditions for operators: `describeHeldReservation` (`ACCEPTED_MISSING_REFERENCE`, `ACCEPTED_RECORD_UNREPAIRED`, `ACCEPTED_COMPLETED_UNSETTLED`, `ACCEPTED_AWAITING_OUTPUT`, `AMBIGUOUS_NEEDS_EVIDENCE`, `CLAIM_IN_PROGRESS`, ...). Partial text outcomes (strategy returned, draft refused) are `AMBIGUOUS_NEEDS_EVIDENCE`: no text verifier exists, so they stay held.
- Not covered: the premium quoted worker's text adapter calls the script generator without a dispatch marker (it settles through quotes, not the orchestrator). Residual alternate path; needs its own design decision.

## Runtime closure amendments (this stack)
- **Stable proof identity.** `evidence_ref` = `<provider key>:<sha256(tenant, job, generation, operation, outcome)[0..32]>`. The observation time is checked for freshness but is NOT part of the identity, so a fresh observation after a restart or an advancing clock derives the same write-once ref; an interrupted reconciliation (before or after the debit) is finished, never stranded with `RECONCILE_CONFLICT`.
- **Reachable states only.** `accepted` is the only marker state that carries an operation reference. `ambiguous`/`dispatching` carry none, so Veo evidence cannot resolve them (manual escalation). `InMemoryDispatchLedger` now enforces the same transition matrix as the SQL trigger (illegal moves such as `accepted -> ambiguous` throw), so tests cannot fabricate unreachable states.
- **Provider-reported generation is not customer output.** The Veo adapter reports `output_persisted` only when the durable record is `completed`, has an asset and carries the same operation id. `resolveAccepted` refuses (`RECONCILE_OUTPUT_NOT_PERSISTED`) to debit otherwise; the reservation stays held until the normal poll persists the output. The provider cost of unpersisted output is a separate commercial question (see the cost-allocation note).
- **Premium quoted worker.** `ExistingTextGenerationAdapter` runs behind the shared dispatch marker when a ledger is configured: ambiguous failures hold, retries cannot call the provider again, refusals before the first submission are definitive. Without a ledger, behaviour is unchanged. Residual: with a ledger, an unexpected non-provider error thrown inside the guarded generator (for example a policy refusal inside the execution-policy wrapper) is classified ambiguous and holds the reservation; this over-holds rather than under-holds and is only reachable when the closed flag is enabled.

## Authoritative asset proof before any video debit (ACC-04 C3 correction)

A truthy `record.asset` pointer is not proof of a deliverable. Every video settlement boundary now calls `createVideoAssetProof` (`src/video-generation/assetProof.js`) first and fails closed (`VIDEO_ASSET_UNAVAILABLE`, 503; reservation held, nothing debited or released, no retry):

| Boundary | Where |
|---|---|
| Customer poll / GET | `src/video-generation/router.js` via `VideoGenerationService.verifyCompletedAsset` |
| Operator reconciler (accepted marker) | `createVeoEvidenceAdapter({ verifyAsset })` -> `output_persisted` |
| Quoted-worker video reconcile | `ExistingCreativeServicesAdapter.reconcile` |

Proof checks: record bound to the frozen tenant/job/project (and, when reconciling, the marker's operation id); pointer `asset_id` resolves to an **active** `media_assets` row for that tenant+project (customer-scoped lookup) that is `generated`/`video`, with `generation_job_id`/`generation_id` equal to this record; pointer location/mime equal the row; the storage object exists, is non-empty and matches the row's size/type (`statPreview`, the same read path preview delivery uses). No proof dependency configured => refuse.

Known limits (stated, not hidden):
- `media_assets` carries no provider-operation column. Lineage to the provider operation is the durable record (`provider_job_id`, written only by the accepted-operation path) -> `asset_id` -> row bound to the same job/generation. A per-object provider-operation stamp would need a separately approved additive migration or object metadata at copy time.
- Verification and debit are not one atomic step: an object deleted between the proof and the debit is caught on the next boundary, not prevented.
- Customer access is tenant/project-scoped existence and readability by the service principal; per-user ACLs are not modelled in this store.
- The synthetic persistence seam in earlier tests is replaced here by a real proof over an in-memory repository (unit/router) and the real `PostgresMediaAssetRepository` with a fake object store (PG17). No real GCS object was read.

### Byte access and settlement fence (BG-ACC05, answering the #321 review)

- Proof now reads the first byte of the object at the **pinned storage generation** (`openPreview` with `ifGenerationMatch`); a store that stats but denies the pinned read, or exposes no read path, is refused (`OBJECT_BYTES_UNREADABLE`, `BYTE_ACCESS_UNAVAILABLE`).
- `verify.fenced(record, binding, settle)` (used by customer GET/poll and the operator reconciler through `settleFence`): prove -> take a shared row lock on the active `media_assets` row -> re-prove the same generation inside the lock -> debit -> release. A concurrent BizGenie delete/revoke of the row waits for the debit window; a delete committed first refuses the debit; a changed generation refuses it. Real-PostgreSQL test covers all three.
- Not covered, stated plainly: (1) the quoted-worker video path gets the byte-read proof but not the row lock, because its debit commits inside the quote worker's own transaction; (2) an out-of-band bucket deletion or overwrite between proof and debit cannot be fenced from the database: the bucket needs a retention policy or object hold (operator gate; no IAM/infra change made here); (3) `media_assets` still has no provider-operation column, so lineage to the operation is through the durable record; an additive migration would be a separate approval; (4) no real GCS read has been performed, all object-store evidence is synthetic.

## Write receipt and quoted-worker fence (BG-ACC05 Day 3 correction of #322)
- **Persistence-time identity.** `DurableMediaAssetStore` now returns, for video only, a trusted write receipt in the persisted asset pointer: `storage_generation` (the generation created by that exact write, from the storage response) and `provider_operation` (the original operation from the trusted lineage). The receipt lives in the durable video record beside `generation_job_id`, `provider_job_id` and `tenant_id/project_id`; no migration. The bytes measured at write time are re-statted and must still be that generation, otherwise the object is discarded.
- **Every settlement boundary requires it.** `assetProof` refuses a pointer with no receipt (`WRITE_RECEIPT_GENERATION_MISSING`), a receipt whose operation differs from the record or from the marker's operation (`WRITE_RECEIPT_OPERATION_MISMATCH`), and any object whose current generation differs from the receipt (`OBJECT_GENERATION_MISMATCH`) even when size and MIME are identical. The pin is no longer taken from the current stat. Customer GET/poll, operator resolution and the reconciler all use this proof.
- **Quoted worker.** `FencedGenerationWorker.finalize` now, for a succeeded non-hybrid `video.*` outcome, calls `assetSettlementFence` inside the settlement transaction before the debit: proof, `FOR SHARE` on the active media row in that same transaction, re-proof of the same generation, then the debit commits (or rolls back) with the lock held. With no fence configured there is no debit (`EXECUTION_RECONCILIATION_REQUIRED`, reservation held). Hybrid (locally composed) outcomes have no provider-operation record and are unchanged. Wired in `premiumComposition` through `ExistingCreativeServicesAdapter.fenceVideoSettlement`.
- **Legacy records.** A completed video record written before this change has no receipt and now fails closed (held) until an operator-approved repair; nothing is released or redispatched.
- **Still NOT proven by source (separate operator gate; no cloud/IAM change made):** bucket versioning / retention policy / object hold that prevents out-of-band deletion or overwrite of a referenced generation during settlement. A row lock does not bind the bucket. Storage evidence in tests is synthetic.
