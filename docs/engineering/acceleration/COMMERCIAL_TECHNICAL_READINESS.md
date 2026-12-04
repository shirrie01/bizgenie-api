# Commercial technical readiness register (ACC-04 package C9; SOURCE REVIEW ONLY)

Reuse-first review of what already exists in this repository against the C9 list. Nothing is activated: no billing, publication, outreach or policy change. The 350-qualified-waitlist target is **not** claimed to be met (no waitlist data is available to this repository). Founder use remains the priority. "Evidence" means source plus tests present in the repo at the time of writing; it is not an independent acceptance and not a capacity claim.

| Item | Existing implementation (reuse) | Status | Open gap / owner |
|---|---|---|---|
| GBP 99 Standard subscription | `src/billing/commercialCatalog.js` (server-injected plans; Stripe price, tax wording, terms/cancel/refund URLs, approval decision required; refuses env defaults and browser prices), `src/billing/stripe/*` (fenced repository, management draft), `paidBetaProvisioning.js` | Source present, closed | Approved catalogue values are injected by the operator; Stripe live mode and any live transaction are not authorised. Offline checkout-to-entitlement integration is an open check noted by Codex on #191 (candidate for a future source package) |
| 60 monthly credits | `CommercialPolicySchema` / `included_monthly_credits`; catalogue refuses a plan whose credits differ from its active policy | Source present | Value is policy data; unchanged here |
| First-ten-customer provider ceiling | `src/provider-spend/index.js` (`cap_minor` 10000 = GBP 100, `customer_limit` 10, per-operation approved estimates, breach/uncertain exposure, month rollover) | Source present, not wired to a live provider | Operator must set the policy row, cohort and estimates (founder/operator gate) |
| Credit classes and quote enforcement | `src/generation-quotes/*` (durable quote -> explicit confirm -> fenced worker; `execution_costs` per class in the policy; legacy routes answer 428) | Source present with PG tests | Class names/prices are founder policy; premium class pricing unresolved in CONTRACTS.md |
| Paid-beta onboarding | `src/paid-beta/*` (router, service, Postgres repository, production composition), `paidBetaLaunchProofRouter.js` | Source present | Needs separate acceptance on the final head; no live provisioning |
| Landing page and waitlist | **Not in this repository** (WEB workstream, Codex-owned #101) | Out of scope here | Waitlist counts unknown; do not assert 350 |
| Personalised seven-slide demonstration | Not found in API source; WEB/founder content | Not assessed | Needs a stated requirement before work; would be WEB |
| Staged invitations: 10 then 20 | The 10-customer cohort is enforced by `provider_spend_customers` (active rows, max 10). No invitation tooling or "20" stage exists in source | Gap | Moving from 10 to 20 changes the approved GBP 100 ceiling/cohort rule: **requires a founder decision** and a policy-row change, not a code default |
| Customer campaign measurement | `src/performance-evidence/*` (metric dictionary, evidence classes), `src/creative-intelligence/*` | Source present | Evidence classes proposed in CONTRACTS.md; connector data ingestion is gated |
| Content performance learning | `src/learning-persistence/*` (customer-accepted observational context only; text states "not brand facts or causal proof") | Source present | Quote-time context provider wired; no automatic activation |
| TikTok and LinkedIn readiness | `src/social-connectors/tiktok.js`, `linkedin.js`, `tokenVault.js`, `envKeyProvider.js`, `postgresRuntime.js`, `src/social-publishing/*`, `src/social-contracts/contract.js` (dispatch identity, reconciliation_required state) | Source/contract present; approved video source (`approvedVideoSource.js`) | No OAuth app credentials, no publication; HMAC/key store decision pending (`design/HMAC_KEY_ROTATION.md`); real platform audit/review states are external |
| Analytics and attribution | Metric dictionary and evidence classes only (`performance-evidence`); no UTM/attribution capture found in source | Partial | Attribution model is a product decision; needs a requirement before build |
| Customer storage and retention | `src/media/storage.js` (private bucket, immutable objects), `media_assets`, `src/reference-studio/retentionPolicy.js` (pure policy functions; **durations are UNRESOLVED by design and injected**), C3 asset proof/fence (this branch chain) | Partial | Retention values and takedown response time are founder/legal decisions; bucket retention/object-hold needed to fence out-of-band deletion is an operator gate |

## Reconciled facts that must not drift
GBP 99 / 60 credits and the GBP 100 first-ten ceiling are approved baselines and are unchanged by any PR in this sequence. BG-COST-ALLOCATION-20261204 only changes who bears provider cost for locally rejected strategy output (see `COST_ALLOCATION_IMPLEMENTATION.md`).

## Highest-value next source work (all independent of activation)
1. Offline checkout-to-entitlement integration test over the real catalogue + Stripe fenced repository with a mock Stripe (no live calls).
2. Invitation-stage tooling design (10 -> 20) once the founder decides how the ceiling/cohort change; do not implement before that decision.
3. Attribution requirement statement from the founder, then a source slice.
