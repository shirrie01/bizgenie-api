# Consolidated operator control packet (BG-ACC10 C6; nothing executed, no secret or live system inspected)

Reuses `FOUNDER_ACTIVATION_SEQUENCE.md`, `approvals/A-03-*`, `RUNTIME_ROLE_EVIDENCE.md`, `C7-MEDIA-RUNTIME-READINESS.md`, `COMMERCIAL_TECHNICAL_READINESS.md`, `SWEEP4_PREPARATION_GAPS.md`, `acc09/02-OPERATIONAL-READINESS-CHECKLIST.md`. Each row: evidence in source, what is unverified, owner, safe next action, **separate** approval needed. Source baseline: #339 `65c57fa5…` (PASS); #340/#341 pending review. A0/A1 LOCKED. A2 HOLD. £0.

| # | Item | Current evidence | Unverified | Owner | Safe next action | Separate approval |
|---|---|---|---|---|---|---|
| 1 | Target DB inventory and schema comparison | 46-file chain `1da72a39…`; rehearsal tool; #326 role-evidence tool; target-schema checklist | Which database; its current schema; applied versions | Operator | Operator runs the read-only fingerprint query from the checklist and supplies output | Read access to the target (A-03) |
| 2 | Backup, restore, rollback proof | A-03 packets; rollback notes exercised on PG17 | Backup/PITR exists; a restore was ever tested | Operator | Restore to an isolated copy; fill checklist | Restore environment spend |
| 3 | Migration approval and restored-copy rehearsal | PG17 rehearsal 46 files; Option B 47th addendum + checklist (#337) | Target identity; ordering against live history | Founder/operator | Run the clean-room checklist on the copy | Migration apply (never granted) |
| 4 | Hosted identity, secrets, service config | Env gates listed in `SWEEP4_PREPARATION_GAPS.md` §2.1; #341 adds `ALLOW_LEGACY_GENERATION_DISPATCH` | Actual values; service accounts; whether `QUOTED_GENERATION_ENABLED` is set | Operator | Operator lists variable NAMES and non-secret values for the services | Secret/IAM access (not granted) |
| 5 | API/WEB serving compatibility | Contract tests per repo; #90 vs #96 plan | Exact WEB candidate (not on GitHub); hosted API origin | Codex / founder | Publish candidate; run manifest/verify scripts | Hosted preview |
| 6 | Storage access and media playback | Authenticated preview delivery, generation-pinned proof, in-memory store tests | Real bucket policy/retention; real playback | Operator | Name bucket and retention policy | Bucket access; A-01/A-07 runtime run |
| 7 | Stripe historical event retry | #338: provisioning; recovery path and tests | Which tenants paid before the fix | Operator | Read-only list of failed event claims | Any recovery run; live Stripe not approved |
| 8 | Credit/ledger reconciliation | Ledger invariants, one-debit proofs, provider-spend ledger | Production reconciliation | Operator | Run read-only invariants query on a restored copy | Live DB access |
| 9 | Premium provider dispatch and recovery | Durable dispatch markers, recovery, byte fence (#322/#324) | Real provider behaviour | Codex | None without spend | Paid generation (A2 HOLD) |
| 10 | Quotes, reservation, confirmation, settlement | Quote service, fenced worker, 162/162 suites | Credit prices/classes | Founder | Decide prices (C6) | Pricing approval |
| 11 | Cancellation, refund, unused-credit policy | Entitlement states cancelled/grace; no refund code path in source | Policy itself | Founder/legal | Write policy; then source | Policy decision |
| 12 | TikTok/LinkedIn connectors | Connector modules, OAuth contracts, token vault in source | App registrations (NOT_STARTED per founder), scopes | Founder | None until apps exist | App creation, secrets |
| 13 | Content calendar, scheduling, analytics | Workspace calendar projection; manual-publication spine; metric dictionary pinned incompatible (defect 3) | Native analytics integration | Codex | Resolve defect 3 | Connector approvals |
| 14 | Private staging and founder acceptance | Staging preflight, release validators, offline rehearsal | A staging environment | Operator | Preflight dry-run offline | Staging deploy |
| 15 | Public launch and first paying customer | Activation sequence stages 1–11 | Stages 3–10 | Founder | Stage-by-stage approvals | Each stage separately |

Rule: no row's approval is implied by another; this packet grants nothing.
