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
