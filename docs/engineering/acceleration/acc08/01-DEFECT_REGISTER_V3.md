# Defect register V3 — reconciled against source (BG-ACC08, 2026-12-05)

Supersedes the stale status column of `REMAINING_DEFECTS.md` (frozen `integration/acc-01`; not edited) and extends `ACQUISITION_PATH_AND_DEFECT_RECONCILIATION.md` §4. Source = #333 `4976ec53…` tree unless stated. "Pinned" = an existing test documents the defect; it is not fixed. Nothing here is an independent verdict. A0/A1 LOCKED. A2 HOLD. £0.

Severity: **S1** customer-visible/financial/security/isolation defect that blocks launch; **S2** blocks a gated stage; **S3** hygiene/assurance.

| # | Area | Sev | Status (evidence) | Owner / next |
|---|---|---|---|---|
| 1 | Duplicate provider call after restart | S1 for paid generation | Quoted path closed in source (#322/#324: one submission, one debit). Non-quoted legacy path: **unverified**; legacy routes answer 428 per commercial readiness doc | Codex to confirm 428 before any paid activation |
| 2 | Evidence vocabulary (`provider_verified` vs `PLATFORM_VERIFIED`) | S2 intelligence | Open, **pinned**: `src/performance-evidence/evidenceClassMap.js`, `test/acc-y-evidence-class-map.test.js` (re-run today, pass). Maps three labels, fails closed on `estimated_suitability`; no consumer | Founder decision, Codex wiring |
| 3 | Metric dictionary vs live connector check | S2 analytics | Open, **pinned**: `test/acc-y-metric-dictionary-connector-incompat.test.js` (pass) | Codex |
| 4 | Content DNA read contract | S2 WEB contract | Open, **pinned**: `test/acc-y-content-dna-read-allowlist.test.js` (pass); `docs/contracts/acc-01/intelligence-read.json` still lacks response schemas/error codes | Codex |
| 5 | Fingerprint output dir mode | S2 hosted media | Open: `src/reference-studio/fingerprintT1.js:144` uses `mkdirExact(outDir, 0o700)` while compositors use `0o777` (`stillCompositor.js:123`, `audioMix.js:75`, `ffmpegHybridCompositor.js:240`); real-host uid mapping needs A-07 | Approval A-07 |
| 6 | Compositor end-to-end umask | S3 | Helpers covered by `test/sandbox-fs-umask.test.js`; end-to-end on real host needs bwrap | A-07 |
| 7 | Intermittent unidentified test failure | S3 | Not reproduced in the latest full run (1,898) nor in the #337 hosted run; **still unidentified**, keep open | Claude (repeat-run capture on hosted CI needs a workflow edit: not done) |
| 8 | PG17 rehearsal | closed for source | 46-file chain rehearsed (hosted run 47341223407); #337 47-file rehearsal passes locally; register text "44 files" is stale | A-03 gates apply |
| 9–11 | Reference expiry sweeper; platform provenance; `internal_release_path` authority | S2 rights gate | No change; founder retention/path decisions | Founder |
| 12, 13 | Evaluator roster; licence resolver | S2 | No change (roster ships empty/unapproved; no licence `load`) | Founder/operator |
| 14 | Evidence expiry | S2 quality | **Partially closed:** migration `20261208090000` adds `evidence_expires_at` with CHECKs (`creative_quality_expiry_requires_roster`, roster hash shape) and #327 per-kind TTL. Per-revision cap remains an advisory-lock rule in `src/quality/repository.js:34-37`, **not a DB constraint** | Claude (design) |
| 15–18 | Quality policy; runtime evidence; credit prices; `MEDIA_RELEASE_REQUIRE_C5` | S2 | No change; founder/approval | Founder |
| 19 | WEB #100 failing checks | S2 WEB | No change; Codex-owned | Codex |
| 20 | Codex E/G conditions | S3 | No change | Codex |
| 21 | Sandbox classification residual | S3 | Open: no `--json-status-fd` anywhere in `src/scripts/test` (grep) | needs golden-args change, separate review |
| 22 | Harness limits | S3 | Journey is offline/synthetic; no real Stripe/providers/WEB | by design |
| 23 | Record hygiene | S3 | This V3 plus the #335 documents are the refresh; register not edited to keep the frozen candidate intact | — |
| N1 | Acquisition contract (A vs B) | S2 | Founder chose B; #337 prepared; default contract stays A until B accepted | Founder/Codex |
| N2 | #330-style fixtures need write receipts | closed | fixed in #333 | — |
| N3 | Early-access RLS not forced (found by #326 tool) | S1 for Option B | **Fixed in #337** (FORCE RLS on all seven tables) | Codex review |
| N4 | Early-access erasure unverified / no purge evidence | S1 for Option B | **Source added in #337** (immutable deletion ledger, retention runs, `retention-health`); no scheduler, no retention period, no suppression list | Founder/legal |

## New negative evidence (this sweep)
`test/acc08-billing-negative.test.js` (2/2 pass, offline, in-memory repository): (a) a later-period `invoice.paid` after `customer.subscription.deleted` does **not** grant monthly credits (ledger stays at one grant); (b) an invoice whose subscription belongs to a different Stripe customer is rejected and grants nothing. This covers the financial-correctness gap named in `SWEEP4_PREPARATION_GAPS.md` §2.3 ("replay of `invoice.paid` after entitlement revocation"). Scope limit: in-memory repository only; the PG-backed equivalent was not added.

## Still-unwritten negative tests (proposals, not claims of absence elsewhere)
Cross-tenant reservation redaction on every monetary view endpoint (cost view only is covered); upload rate/size abuse on intake; grant-drift detection across all private schemas after migration 46 (use #326 tool with a declared profile for each runtime login once a target exists).

## Counts
S1 open for paid launch: #1 (unverified path) only; S1 for Option B: N3/N4 source-closed pending review. Everything else is S2/S3 and mostly founder/approval-owned.
