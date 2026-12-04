# Sweep 4 preparation — reuse index and actual gaps (source-only; nothing executed)

A0/A1 LOCKED. A2 HOLD. £0. No live infrastructure, database, cloud, secret or traffic was accessed. This document **indexes existing work and lists only real gaps**; it does not restate packets.

## 1. Reuse index (existing, accepted or reviewed)
| Area | Existing document / source | State |
|---|---|---|
| Activation order, gates, owners, stop conditions | `FOUNDER_ACTIVATION_SEQUENCE.md` (11 stages) | prepared, nothing approved |
| A-03 migration, backup, restored-copy | `approvals/A-03-migration-application-packet.md`, `A-03-addendum-dispatch-markers.md`, `A-03-TARGET-SCHEMA-AND-BACKUP-CHECKLIST.md` (+ Appendix A), `PG17_REHEARSAL.md` | prepared; target unverified |
| Runtime role, grants, RLS evidence | `RUNTIME_ROLE_EVIDENCE.md`, `scripts/ops/runtime-role-evidence.js` (READY/INCOMPLETE/BLOCKED) | tool accepted; no target run |
| Media runtime, scanner, release controls | `C7-MEDIA-RUNTIME-READINESS.md`, `src/media-intake/*`, #334 scanner normalisation | scanner is a test double only |
| Provider spend, cost allocation, credits | `COMMERCIAL_TECHNICAL_READINESS.md`, `COST_ALLOCATION_IMPLEMENTATION.md`, `src/provider-spend/*` | source accepted; policy data is operator-owned |
| C3 provider evidence / write receipt | `C3-PROVIDER-EVIDENCE-RECONCILIATION.md` | source accepted; bucket retention is an operator gate |
| Open defects / gates | `REMAINING_DEFECTS.md` (23 items) | stale in places (see §2.7) |
| Load harness | `load-tests/README.md`, `load-tests/bg-scale-001.js` (k6, read-only, 100→2,000 VU) | read-only scenario only |

## 2. Actual gaps (none of these has an existing document)
### 2.1 Runtime and deployment inventory
No inventory of deployed services/revisions exists in the repository, and none can be produced without operator access. **Verified from source** (deployable artifacts and entrypoints): `Dockerfile` (`CMD npm start`, Node 22-slim pinned by digest), `Dockerfile.studio-bridge` (`scripts/staging/studio-bridge.js`), `worker.js` (`npm run start:worker`), `stripe-webhook-ingress.js`, `.github/workflows/ci.yml` (only workflow). Env gates visible in source: `BIZGENIE_ENVIRONMENT`, `BIZGENIE_RECONCILIATION_ENABLED`, `BIZGENIE_RECONCILIATION_MIN_AGE_MS`, `BIZGENIE_CREATIVE_INTELLIGENCE_ENABLED`, `MEDIA_INTAKE_ALLOW_UNSCANNED`, `MEDIA_INTAKE_STRUCTURAL_INSPECTION`, `MEDIA_RELEASE_REQUIRE_C5`, `MEDIA_STORAGE_BUCKET`, `MEDIA_RIGHTS_POLICY_*`, `MEDIA_PROFILE_OVERRIDES`, `PROVIDER_SPEND_DATABASE_URL`; C8 also names `BIZGENIE_DISPATCH_LEDGER_ENABLED`. **Gap:** the operator must supply the actual staging/production service list, revisions, regions, service accounts, bucket names and feature-flag values; Claude cannot verify them. Proposed (unverified) minimum: API service, worker service, studio-bridge (staging only), Stripe webhook ingress.

### 2.2 A-03 acceptance packet
Existing packets cover the steps. **Gaps:** (a) a single consolidated *acceptance checklist* of pass/fail evidence for restored-copy rehearsal tied to the 46-file manifest chain `1da72a39…` and the 7 draft migrations — currently spread across three documents; (b) a decision on whether #272's 47th migration (`20261126140000`, out of order) enters the manifest; (c) the target database identity, backup/PITR proof and tested restore (operator-only). Recommendation: do (a) as a short index appended to the packet after Codex confirms the manifest, not a new packet.

### 2.3 Security and negative-test gaps (from the committed defect register and this integration)
Open items still unproven: duplicate provider call after worker restart on non-quoted paths (defect 1); unidentified intermittent full-suite failure (defect 7; not observed in 1898-test run today); production evaluator/licence resolver wiring and roster (12, 13); no DB-level cap on quality-evidence per revision (14); reference expiry sweeper absent (9); `internal_release_path` authority (11); real malware scanner absent (C7); #330-style fixtures must carry write receipts (found today, fixed in #333). **New negative tests worth adding (not yet written):** cross-tenant reservation redaction on every monetary view endpoint (covered for the cost view only); rate/size abuse on upload intake; replay of `invoice.paid` after entitlement revocation; direct-role grant drift detection across all private schemas after migration 46. These are proposals, not claims of absence of coverage elsewhere.

### 2.4 Simultaneous-user capacity methodology (gap: only a read-only scenario exists)
Proposed methodology (not run; needs an isolated candidate host and synthetic tenants): (1) smoke at low VU; (2) read-only baseline per `bg-scale-001.js`; (3) authenticated read scenario with N synthetic tenants (no real identities); (4) campaign-write scenario against a disposable database; (5) quoted-generation scenario with **mock providers only** (spend £0), measuring quote→confirm→claim latency, credit-ledger contention and worker claim throughput; (6) restart-during-load to verify no duplicate debit; (7) Postgres pool sizing and connection-limit observation. Report p50/p95/p99, error rate, ledger invariants (one debit per job, reservations released), DB CPU/connections. **No capacity claim exists today.** Setup requires operator infrastructure; k6 is not installed in this environment.

### 2.5 Provider cost and credit-policy readiness
Source is ready (cap GBP 100/month, 10 customers, per-operation approved estimates, absorbed-cost attribution, quote enforcement). **Gaps are data and decisions:** approved estimate values and `source_ref` per operation; cohort rows; credit prices/classes (C6 open); GBP 25 not approved; cost allocation beyond strategy rejections (founder decision); billing-export evidence reference needed to move reservations from `uncertain` to `settled`.

### 2.6 Storage retention, scanner and media-release controls
Operator gates: bucket versioning/retention/object hold (C3), real malware scanner and `MEDIA_INTAKE_ALLOW_UNSCANNED` policy per environment (C7/#334), Cloud Run userns/sandbox runtime (A-01/A-07), retention durations (founder), `MEDIA_RELEASE_REQUIRE_C5` default (founder).

### 2.7 Record hygiene
`REMAINING_DEFECTS.md` still says 44 migrations (candidate: 46) and treats WEB #100 as the WEB head; refresh once the consolidated head is final to avoid drift.

### 2.8 Founder decisions and approvals still required
#272 scope and migration; A0/A1 package and unlock; #280 Canon Amendment A; main-merge strategy; evaluator roster/TTL (FD-08/09); retention durations; credit prices/classes; cost-policy extension; 10→20 invitation stage; A-01/A-07/A-02 stage approvals; target database identity for A-03.
