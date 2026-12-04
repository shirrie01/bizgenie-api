# Acquisition path (#272/#96/#90), #334 integration runbook, defect reconciliation, commercial gaps (BG-ACC06, 2026-12-04)

Source-only analysis. A0/A1 LOCKED. A2 HOLD. £0. Nothing merged, applied, deployed or activated. The unavailable WEB candidate `45e807ba` was **not** reconstructed; independent WEB review remains an open acceptance gate.

## 1. Finding: #90 and #96 are two different backend contracts, not two halves of one change
- WEB #90 (`b17e4b5b`) reconciles the public form to the **existing** paid-beta API `POST /public/paid-beta-interest` (on main; `src/paid-beta/`; migration `20260901170000`). Nine-key payload; removes industry, UTM/referrer attribution, optional marketing consent and consent hashes because that API has no field for them. No new endpoint, no new migration.
- WEB #96 (`500c512c`) targets the **new** `POST /public/early-access-interest` (`early-access-interest.v1`) from API #272: consent-copy hashes, attribution, receipts, rate buckets, preview draft.
- The two WEB PRs conflict in 5 files (`site/assets/site.js`, `site/config.mjs`, `site/browser/site.browser.qa.mjs`, `site/contract/leadCapture.contract.test.mjs`, `site/tests/form-model.test.js`), because they edit the same form/contract with different payloads. Choosing one is a **product/contract decision**, not a merge task.

| Option | Backend | Migrations | WEB | Consequences |
|---|---|---|---|---|
| A. Paid-beta contract (what Codex's candidate integrates: #90) | existing, already in #333 | none new (46-file chain unchanged) | #90 | No UTM/attribution or optional marketing consent captured for the 350 pre-launch sign-ups; simplest activation path; #272 and #96 stay held |
| B. Early-access contract | #272 | +1 (see §2) | #96 (not #90) | Attribution and consent receipts available; requires manifest revision, restored-copy rehearsal, retention approval, purge schedule; #90 would be superseded **only by explicit founder decision** |

Recommendation: decide A or B before any WEB integration beyond the reviewed candidate; if attribution of the 350 sign-ups matters commercially, B; if speed and the accepted migration chain matter, A.

## 2. #272 migration sequencing (if option B is approved)
- Content (`20261126140000_create_early_access_interest.sql`): three new tables (`early_access_leads`, `_receipts`, `_rate_buckets`), no FKs to existing tables, RLS enabled (not forced), all privileges revoked from PUBLIC/anon/authenticated/service_role, single transaction. Candidate dry-run merge onto #333 is clean; its 2 PG tests pass on the merged tree.
- **Correction to earlier wording:** this version is *not* out of order against main-state targets (main's last file is `20261115120000`); it is mid-chain relative to the seven draft migrations (`20261204…`–`20261210…`). Inserting it would change the A-03 manifest chain from `1da72a39…` and shift the order of application.
- **Recommended sequencing:** append-only. Re-version as a 47th file *after* `20261210090000` (for example `20261211…`) in a successor branch so the accepted 46-file prefix and its seven draft hashes are untouched and the rehearsal can show a pure extension. This needs: manifest revision, one clean-room PG17 rehearsal rerun, A-03 packet update, and a separate migration approval. Do not apply anywhere.
- **Gaps in #272 itself:** (1) no grant to the runtime role — the migration revokes everything, and the route needs "a privileged private database connection"; the runtime-role evidence profile (#326) must declare these tables and the operator must grant least privilege; (2) personal data (work email, profile, consent, attribution, optional preview draft): retention days are env-required but the purge schedule and verified-subject deletion are only repository hooks, with no scheduler; (3) default off (`EARLY_ACCESS_CAPTURE_ENABLED`), needs two distinct 32-character HMAC secrets and an exact HTTPS site origin: secrets are operator-owned; (4) no invitation tooling for the staged 10→20 early-access stage.

## 3. #334 integration runbook (prepared; not executed)
1. Create `acc05/integration-candidate-2` from `4976ec531808fb819bcf8e38cb94b2c4636e481d`; `git merge --no-ff b1a72126ed7efb3b0c906e2f1a47b28bdbc3e46e` (verified clean; 4 files) and `git merge --no-ff` the docs PR #335 head.
2. No test re-run required beyond the affected set already run on the merged tree (media-intake files 136/0/1; generation-quotes 72/72; fonzo-acceptance 5/5).
3. Push once and open one draft PR; hosted CI (triggered by any PR push) runs once on the stable head; Codex reviews the delta only (5 files + docs). Not pushed yet to avoid an extra CI run before other pending changes (WEB/#272 decisions, doc updates) are batched.

## 4. Defect reconciliation against `REMAINING_DEFECTS.md` (23 items; statuses evidenced this session only)
| # | Item | Current status (evidence) |
|---|---|---|
| 1 | Duplicate provider calls after restart | Quoted path: addressed in accepted source (#324 original-result replay, #322 C3: one submission, one debit, no redispatch; tests in #333). Non-quoted legacy orchestrator: unverified here; commercial readiness doc says legacy routes answer 428 — confirm before paid activation |
| 7 | Intermittent test failure | One full run today (1898 tests) had 0 failures; one run cannot close this; keep open |
| 8 | PG17 rehearsal | Superseded by the 46-file rehearsal (hosted run 47341223407 success); register text (44 files) is stale |
| 9, 10, 11 | Expiry sweeper, provenance, release-path authority | No change; founder/retention decisions |
| 12, 13 | Evaluator/licence resolver wiring | No change; operator/roster dependent |
| 14 | Evidence expiry | Source partially addressed: migration `20261208…` and accepted per-kind TTL (#327). Per-revision cap remains an advisory-lock rule, not a DB constraint (unverified otherwise) |
| 15–18 | Quality policy, runtime evidence, commercial prices, `MEDIA_RELEASE_REQUIRE_C5` | No change; founder/operator |
| 19 | WEB #100 failing checks | No change; Codex-owned |
| 20–22 | Codex E/G conditions, sandbox residual, harness limits | No change in this session |
| 23 | Record hygiene | Still true; also register refresh needed (§5) |
| new | #330-style fixtures must carry write receipts | Found and fixed in #333 |
| new | Acquisition contract choice (§1) | Open founder decision |
Items 2–6 were not re-examined; no status is claimed.

## 5. Commercial readiness gaps (reuse `COMMERCIAL_TECHNICAL_READINESS.md`)
Unchanged: GBP 99 Standard/60 credits source present; ten-customer GBP 100 ceiling source present, estimates/cohort rows are operator data; credit prices/classes open; GBP 25 not approved. Added by this analysis: acquisition contract decision (§1); the 350 pre-launch count is unverifiable from source and depends on which intake path is live; staged 10→20 invitation tooling absent; Fonzo internal campaign and personalised demonstrations are WEB/founder content with no API requirement stated; first-paying-customer plan sits at activation stage 11 and is blocked by stages 3–10.

## 6. Capacity-test preparation status
Methodology is in `SWEEP4_PREPARATION_GAPS.md` §2.4. No authenticated/write scenario script has been written: it needs the isolated host's auth fixture and route list, which are not defined in source; writing an untested script now would create unreviewable risk. k6 is not installed here. Next step once an isolated candidate host and synthetic tenants are named by the operator.
