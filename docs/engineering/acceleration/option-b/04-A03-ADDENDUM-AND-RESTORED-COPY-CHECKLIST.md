# A-03 addendum — 47th migration and clean-room restored-copy acceptance checklist (PROPOSAL; nothing applied)

Extends `approvals/A-03-migration-application-packet.md`. **No migration is applied by this document.** Separate approval and a named target are required.

## Addendum scope
- Migration `20261211090000_create_early_access_interest.sql`, appended after the accepted 46-file chain (last: `20261210090000`). Accepted prefix must be byte-identical.
- Creates roles `bizgenie_early_access_runtime` and `bizgenie_early_access_ops` (NOLOGIN, NOINHERIT, no bypass), seven tables with ENABLE + FORCE RLS, and an immutability trigger. No memberships are granted; LOGIN roles and passwords are provisioned separately and are out of scope.
- Rollback: forward-only; a dated compensating script, tested on the copy first (drop of these objects only).

## Clean-room restored-copy checklist
1. Restore a backup to an isolated, non-production instance; record backup id/time and the restore proof.
2. Record the schema fingerprint before; confirm the accepted 46-version history matches.
3. Apply the single migration (rehearsal tool `scripts/rehearse-migrations.js`); capture output.
4. Re-apply must fail (no silent success); capture.
5. Run `runtime-role-evidence.js` with both profiles (`docs/engineering/acceleration/profiles/early-access-*.expectations.json`) with an inherit LOGIN member; expect READY (exit 0).
6. Negative checks: runtime login cannot DELETE receipts or touch the ops tables; ops cannot UPDATE deletion evidence columns; ledger rows immutable.
7. Run `test/early-access.postgres.test.js`, `test/acc07-early-access-b.postgres.test.js`, `test/acc07-early-access-role-evidence.postgres.test.js` (serially: roles are cluster-global).
8. Record the fingerprint after; confirm only the expected objects were added.
9. Destroy the copy; record that no production data was touched and no secret was used.

Pass requires every step recorded with evidence. Any failure blocks the approval request.
