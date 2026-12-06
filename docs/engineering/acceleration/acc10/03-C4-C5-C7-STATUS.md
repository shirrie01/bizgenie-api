# C4 Option B, C5 creative quality, C7 small tasks — evidence-first status (BG-ACC10)

## C4 Option B (isolated; nothing integrated into #339)
| Item | Where it already is | Remaining |
|---|---|---|
| 1 Dual-contract reconciliation | `option-b/03-DUAL-CONTRACT-INTEGRATION-PLAN.md` (#337) | WEB integration needs the candidate and review |
| 2 Tenant isolation / RLS negatives | #337: FORCE RLS on 7 tables; runtime/ops privilege tests; #326 profiles | Tenant-scoped preview delivery negatives (proposal only) |
| 3 Retention and deletion | #337: deletion ledger, retention runs, `retention-health` | Retention period and suppression policy (founder/legal) |
| 4 HMAC, abuse prevention, idempotent receipts | #272/#336 source and tests | Secrets are operator-provisioned |
| 5 Invitation tooling 10 then 20 | #336/#337: recorded only, never sent; cap tested under 3-way concurrency | Founder approvals and ordering |
| 6 Durable founder questionnaire submission | Partly present: #272/#336 durably store one free-text `notes` answer plus profile and consent fields in `early_access_leads` (see `test/early-access.postgres.test.js`). No structured multi-question questionnaire exists on #339 or #337 (`git grep -i questionnaire` hits only that test's sample text) | A structured questionnaire needs a founder scope/question list and consent copy before any source |
| 7 Seven-slide demonstration fixture and consent | Preview delivery proposal only | Fixture + consent copy are founder content |
| 8-9 Migration verification, ordering, restore | #337 rehearsal; A-03 addendum + restored-copy checklist | Target + approval |
| 10 Review handoff | `option-b/05-CODEX-INDEPENDENT-REVIEW-PACK.md` | Codex review of #336/#337 |
No new C4 code was written in this sweep: the proposed additions (questionnaire, fixture) need founder scope first.

## C5 creative quality (reuse; no new framework)
Existing modules in #339: `src/quality` (per-asset acceptance, treatment records, advisory gate), `src/quality-calibration` (rubrics, scoring, agreement, gates, defects, mapping; lip-sync and continuity named), `src/evaluator-roster` (empty, unapproved), `src/reference-studio` (T1 fingerprint, rights guard, retention policy), `src/reference-lifecycle`, `src/treatment`, `src/performance-evidence` (class map fails closed on `estimated_suitability`), `src/media` (still/hybrid compositors with packshot support), licence handling in `src/assurance`. Regeneration ceilings: per-revision evidence cap (advisory lock; no DB constraint, defect 14) and single-attempt provider wrapper in quoted mode.
Only literal gap found: **no human-motion evaluation requirement** (0 hits in src/test/docs). Its rubric values are founder-owned; no code was written. Founder-owned inputs unchanged: thresholds, evaluator roster, licence rules, credit prices. Fonzo remains the first internal benchmark with approved images and claims only.

## C7 small tasks (each checked for prior implementation first)
Prepared as candidates, none started: (a) per-asset reject/accept evidence export for case studies, check `src/quality/repository.js` read paths first; (b) zero-spend onboarding diagnostics, check existing `scripts/staging/preflight.js`; (c) cost accounting vs quoted classes, already covered by `generation-quotes.integration` (72/72). Proposed first pick when review capacity exists: (b), read-only and offline. Not done this sweep because C1/C2/C3 consumed the available safe window; no speculative code was added.
