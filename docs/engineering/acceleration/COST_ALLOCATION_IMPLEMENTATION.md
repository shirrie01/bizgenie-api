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
