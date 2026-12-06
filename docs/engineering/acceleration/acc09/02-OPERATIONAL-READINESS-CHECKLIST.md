# Consolidated operational readiness checklist (BG-ACC09; reuses existing packets; nothing executed)

**Engineering complete** = source exists and was independently reviewed or CI-verified. **Operational approval** = needs a founder/operator action that is NOT granted. A0/A1 LOCKED. A2 HOLD. £0.

Source baseline: API #339 `65c57fa5f302f046ee76e43326d700798f1b9a38` (independent PASS, #191 comment 7457875831; hosted run 47651051938 3/3); 46-file migration chain `1da72a39…fb05`.

| # | Area | Engineering complete | Operational approval / evidence still required | Owner |
|---|---|---|---|---|
| 1 | Target database inventory, backup, rollback | A-03 packets and target-schema/backup checklist (`approvals/A-03-*`); PG17 rehearsal with rollback checks; 47th-migration addendum and restored-copy checklist for Option B (#337, not in #339) | Name the target; backup + tested restore proof; schema fingerprint; separate migration approval; rollback owner | Founder/operator |
| 2 | Hosted API/WEB acceptance | API CI 3/3; offline Fonzo rehearsal evidence; WEB UI verified locally by Codex | Exact WEB candidate on GitHub (blocked, see runbook); hosted preview approval; an authenticated hosted run; no preview exists | Codex / founder |
| 3 | Storage and media playback | Authenticated, generation-pinned preview delivery with byte proof and settlement fence (#322/#330); in-memory object store proof | Real bucket versioning/retention/object hold (C3), real playback test on hosted media runtime (A-01/A-07, userns/seccomp), real malware scanner (scanner is a test double; `MEDIA_INTAKE_ALLOW_UNSCANNED` policy) | Operator/approval |
| 4 | Historic Stripe event recovery | #338/#339: account provisioned; failed claims recover on retry; `recoverVerifiedEvent` operator entry point; PG tests incl. replay/one grant | Identify tenants that paid before the fix (read-only query on the target); approve one recovery run per event; **no live Stripe operation approved** | Founder/operator |
| 5 | Legacy orchestrator dispatch | Quoted path: one submission, one debit (#322/#324); legacy routes documented to answer 428 | Codex to confirm 428 on every legacy generation route against #339 before any paid activation; durable provider-operation record decision (defect 1) | Codex / founder |
| 6 | S2 founder decisions | Defect register V3 (`acc08/` docs, branch `acc08/consolidation`, unpushed) | Evaluator roster/TTL (FD-08/09), licence resolver, quality policy and blocking authority, credit prices/classes (C6), `MEDIA_RELEASE_REQUIRE_C5` default, reference expiry/retention values, #280 Amendment A, A0/A1 unlock, GBP 25 | Founder |
| 7 | Option B acquisition | #336/#337 reviewed-pending: roles, FORCE RLS, deletion ledger, retention health, caps 10/20 | Retention period + suppression policy, stage approvals, invitation ordering confirmation, secrets, target and migration, preview exposure, default contract and cutover | Founder/legal; Codex review |
| 8 | Capacity | Methodology only (`SWEEP4_PREPARATION_GAPS.md` §2.4) | Isolated host, synthetic tenants, mock providers; none provisioned; **no capacity claim exists** | Operator |
| 9 | Deployment inventory | Source entrypoints (Dockerfile, worker, webhook ingress, studio bridge) | Real service/revision/service-account/bucket/flag inventory; IAM, secrets and traffic are not approved | Operator |

## Dependencies for the 9 December offline founder demonstration (reviewed source + offline rehearsal)
1. API: #339 accepted. **Done.**
2. WEB: exact candidate retrievable and independently reviewed. **Open; blocked on publication.**
3. Codex's connected UI rehearsal rerun against #339 and the corrected WEB (quote/generate/confirm visibility). **Open (Codex).**
4. Nothing in rows 1–5, 7–9 is required for an offline demonstration; they are required for any hosted or customer-facing activation.
