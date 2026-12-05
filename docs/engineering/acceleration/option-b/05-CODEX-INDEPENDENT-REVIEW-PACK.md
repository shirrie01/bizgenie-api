# Codex independent review pack — Option B source (Claude does not self-accept)

Baseline: #336 `1c986b793f28e01ded877f9c75eee4812904ca6e`. This PR adds on top: FORCE RLS, deletion ledger, retention runs/health, #326 profiles, tests, proposals in this folder.

## Commands (disposable PG17 only; run serially)
```bash
export TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:55432/postgres
node scripts/rehearse-migrations.js
node --test --test-concurrency=1 test/acc07-early-access-b.postgres.test.js test/early-access.postgres.test.js test/acc07-early-access-role-evidence.postgres.test.js
```

## Review focus
- Append-only: 47 files, 46-file prefix unchanged.
- Roles: NOLOGIN/NOINHERIT/no bypass; no memberships; FORCE RLS on all seven tables.
- Negative security tests present: runtime login cannot reach ops tables; cannot DELETE receipts; ops cannot rewrite evidence; deletion refs containing "@" refused; request alone deletes nothing; ledger holds no personal data; approvals write-once; stage 2 requires approved stage 1.
- **10/20 cap:** 3 parallel `proposeInvitations` calls must never exceed 10 at stage 1 / cumulative 20 at stage 2; invitations are only recorded, never sent. Ordering: founding customers first, then earliest received (needs founder confirmation).
- Capture default OFF; dedicated pool only built when enabled.

## Open (not decided here)
Retention period, suppression list, stage approvals, invitation ordering, preview exposure, default contract, integrating #336, migration approval/target, WEB independent review.
