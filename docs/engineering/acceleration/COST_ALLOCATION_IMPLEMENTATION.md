
# Durable quoted-text result recovery (ACC-05)

`FencedGenerationWorker.persistOutcome` writes the provider's definitive outcome (`succeeded`, or `failed` with `definitive:true`) to the claim row (`state=recovery_required`, same fence/token) **before** settlement. A crash after the provider returned is then settled by any fresh worker from that stored original result: `_reconcile` finalizes it without calling the provider (idempotent, one debit/release, concurrent reconcilers serialised by the existing advisory lock). First writer wins; a different later result is refused (`EXECUTION_RESULT_CONFLICT`). The result is exposed to the customer only once the claim is `succeeded`.

Still not recoverable, by design: a process death between the provider returning and `persistOutcome` committing (the write cannot run inside the fenced submit transaction, which holds the claim row lock). That case, any non-definitive outcome, and any missing result stay `recovery_required` with the reservation held; nothing is fabricated or released. A provider-side lookup for text does not exist (`reconcile` returns unknown). No migration: uses the existing `result` column and legal state transitions.

---

# BG-COST-ALLOCATION-20261204: implementation notes (source only; no activation)

Founder-approved policy (issue #191 comment 7396350845). Independent source acceptance is still required.

## Rule implemented (quoted text/strategy path)
A provider call **returned** strategy/draft output and BizGenie's deterministic local validation (`StrategyStageHandler`) rejects it (`LocalOutputRejectedError`, public 409 unchanged). The text adapter then returns a **definitive failed** outcome carrying a frozen `cost_allocation` record. The fenced worker's existing `finalize` releases the reservation (no debit), stores the outcome (idempotent replay; a conflicting outcome is refused), and the dispatch marker is closed `accepted` (the provider call did return), so a repeat can never call the provider again. No automatic paid retry or redispatch exists on this path.

## Not converted to a non-charge (stays held / uncertain)
Provider error, timeout or unknown outcome; any failed or outstanding call in the job; a refusal after a returned call; model/profile mismatch; any untyped error; an empty-body plain text result and every non-strategy local rejection. The last group is a **materially different commercial case**: it needs its own founder decision before the policy is extended to it.

## Cost recording, caps, monitoring
- Money cap: unchanged `MonthlyProviderSpend` controls. A dispatched reservation keeps its full approved upper bound as exposure (state `uncertain`); GBP 100/month and the 10-customer cohort are untouched. No cap, price, £99/60-credit or ceiling value was changed.
- Attribution: the committed claim result (`cost_allocation`: policy id, stage, rejection code, calls returned, model, job, tenant, `customer_debit:false`).
- Monitoring: `summarizeAbsorbedProviderCost({ pool, since, tenantId?, flagAtOrAbove })` (read-only; per-tenant counts and a flag threshold).
- Limits: the record carries no monetary amount because actual provider billing is not authoritative at that point (the spend module retains the bound until reconciled); the legacy non-quoted campaign orchestrator already releases on any non-ambiguous error but does not write this record; alerting/paging on `flagged` is not wired.

## Day-3 correction: monetary attribution (reuses the existing spend ledger)

`src/generation-quotes/costAllocationMonitor.js` now joins each absorbed-cost allocation (committed claim `result.cost_allocation`) to its **original provider-spend reservation** in `public.provider_spend_reservations`. There is no second monetary authority: the reservation id is derived exactly as the dispatcher does (`dispatch:` + sha256 of `[job_id, operation]`), and the tenant on the allocation, quote and reservation must agree.

`listAbsorbedCostAllocations` (per-allocation audit view) classifies each job:

| cost_status | meaning |
|---|---|
| `verified_actual` | reservation `settled` with `actual_minor` and `evidence_ref` (and actual <= bound) |
| `estimated_exposure` | reservation `dispatching`/`uncertain`: the full `bound_minor` is retained; actual cost is **unknown** |
| `breach` | actual exceeded the bound (ledger already latches breach) |
| `incomplete` | no / ambiguous / cross-tenant / not-dispatched / evidence-less reservation: reason in `incomplete_reason` |

`summarizeAbsorbedProviderCost` keeps its earlier fields and adds `cap_accounted_minor` (full bound for every dispatched reservation, mirroring the ledger cap arithmetic), `verified_actual_minor`, `unverified_exposure_minor`, `unknown_outcomes`, `breaches`, `incomplete_evidence`, `incomplete_reasons` and `incomplete`. Any incomplete or breach evidence forces `flagged: true` and `incomplete: true`: absence of evidence is never reported as zero cost.

Unchanged: customer non-charge behaviour, release without debit, single provider call, no redispatch, and the policy scope (strategy-output local rejections only; other failure classes remain held/uncertain). Strategy-output calls normally end `uncertain` (the ledger retains the bound until a verified bill settles it), so most rows will show `estimated_exposure`; `verified_actual` needs an operator-supplied billing evidence reference. Synthetic data only; no provider or live DB used.

### Tenant-ownership redaction (Codex #323 finding)
Reservation tenant ownership is checked **before** any reservation field is projected. If any reservation derived for a job belongs to another tenant, the row is `incomplete` with `RESERVATION_TENANT_MISMATCH` and carries no reservation id, operation, state, bound, actual or evidence (all null); the foreign reservation is not counted in any tenant summary. Applies to both the per-allocation view and the summary, with or without a `tenantId` filter.
