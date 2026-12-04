# A-03 Migration application packet (PREPARED, NOT APPROVED, NOT EXECUTED)

Status: **no approval exists; nothing has been applied to any database.** Source only. A0/A1 LOCKED; A2 HOLD; incremental spend GBP 0.

## 1. Exact scope
Seven additive draft migrations, in this order, and nothing else (items 1-6 below; **item 7, the dispatch-marker table, is described in `A-03-addendum-dispatch-markers.md` and applies only together with mounting the ledger**; see section 8 for the exact manifest):
| # | File | Effect |
|---|---|---|
| 1 | `20261204090000_create_creative_quality_records.sql` | creates `public.creative_quality_records` (append-only, RLS forced), schema `creative_quality_private`, NOLOGIN role `bizgenie_creative_quality_runtime` (cluster-global) with `usage` on `public` and select+insert on the table |
| 2 | `20261205090000_extend_customer_media_intakes.sql` | 8 nullable rights columns and one check on `customer_media_intakes` |
| 3 | `20261206090000_add_media_asset_internal_release_path.sql` | nullable `media_assets.internal_release_path`, check, replaces `protect_media_asset_authority()` |
| 4 | `20261207090000_add_reference_release_registry_and_tombstones.sql` | release-path registry, provenance and deletion-tombstone tables (append-only), FK and deferred constraint trigger on `media_assets` |
| 5 | `20261208090000_add_quality_evidence_expiry_and_roster_digest.sql` | two nullable columns and two checks on quality records |
| 6 | `20261209090000_scope_creative_quality_records_rls.sql` | **replaces the `using(true)` runtime policies with tenant+project+brand scoped ones; items 1 and 6 must go together** |
No data is moved, deleted or backfilled. No grant to `anon`, `authenticated` or `service_role`. No login is granted to the runtime role (a dedicated login and its `SET ROLE` is a separate, later approval).

## 2. Target environment (founder to fill; the assistant does not know it)
Stage 1: a disposable or preview database on PostgreSQL 17 restored from a recent backup. Stage 2 only after Stage 1 evidence is accepted: the named production database. Project reference: `<TO BE NAMED BY FOUNDER>`. Before approval the operator must supply the result of `select version, name from supabase_migrations.schema_migrations order by 1` (or the equivalent) proving every migration up to and including `20261115120000_create_provider_spend_ledger.sql` is applied and none of the six above is. If anything else is unapplied, STOP: the packet does not cover it.

## 3. Exact commands (NOT EXECUTED; template, verify tool flags first)
```bash
export DATABASE_URL='<operator-supplied, never committed>'
for f in 20261204090000_create_creative_quality_records 20261205090000_extend_customer_media_intakes 20261206090000_add_media_asset_internal_release_path \
         20261207090000_add_reference_release_registry_and_tombstones 20261208090000_add_quality_evidence_expiry_and_roster_digest 20261209090000_scope_creative_quality_records_rls; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "supabase/migrations/$f.sql" || { echo "STOP at $f"; break; }
done
```
Each file already wraps itself in `begin; ... commit;` and takes an advisory lock, so a failed file leaves no partial change. Record each file's sha256 (`sha256sum`) beside its result.

## 4. Cost and maximum exposure
Incremental spend GBP 0 on an existing database (no new infrastructure). Stage 1 on a restored copy may incur a branch or restore cost: **unknown, must be quoted by the operator before approval; ceiling GBP 0 unless the founder states a cap.** Maximum exposure on production: a brief ACCESS EXCLUSIVE lock on `media_assets` and `customer_media_intakes` while constraints are added or validated (duration unmeasured; measure on Stage 1) and the creation of a cluster-global role. No data loss on apply.

## 5. Identities and permissions
One operator identity able to run DDL and `CREATE ROLE` on the target (owner-level), time-boxed, named by the founder. No application runtime identity changes. No service role key is used or shared.

## 6. Preconditions
1. Independent (Codex) verdict on the exact code head, hosted CI SUCCESS on it (the earlier head `f87503890c78…` / run 47077122694 is STALE and superseded; restate the accepted head, its independent acceptance reference and its CI run at approval time, see `A-03-TARGET-SCHEMA-AND-BACKUP-CHECKLIST.md` section 1).
2. Clean-room rehearsal evidence (throwaway empty PG17, synthetic rows; not a restored-copy rehearsal) (RECOMPUTED 2026-12-04 at the #314 migration set, supersedes the earlier 45-migration chain `da0e8412…` and the ACC-03 46-migration chain `92a2f257…`, which predates the item 7 edit): PG17.12, **46 migrations**, 54 draft checks, ok, chain `1da72a3905636dcac1c171918d4f0a5ead3c02480d5fdf01581aff9dbc44fb05` (`docs/engineering/acceleration/evidence/pg17-rehearsal-acc04-c3-runtime-closure.json`). Disposable local container, no cloud, £0. Any later edit to a migration file invalidates this chain.
3. A restorable backup or point-in-time recovery confirmed by the operator, timestamped.
4. Founder confirms the application code that writes `internal_release_path` provenance is NOT deployed against the target before step 4 of section 1 is applied (it is not mounted today).
5. Maintenance window agreed for the lock exposure.

## 7. Expected evidence
`schema_migrations` rows for the six names; catalog queries showing: policies `creative_quality_runtime_select/insert` with the three `bizgenie.quality_*` settings and none with `qual='true'`; `has_table_privilege` false for `anon`, `authenticated`, `service_role` and the runtime role on TRUNCATE, UPDATE and DELETE; the 4 new tables with RLS enabled; row counts of `media_assets`, `customer_media_intakes` unchanged; the restored-copy rehearsal record from `A-03-TARGET-SCHEMA-AND-BACKUP-CHECKLIST.md` section 4B (row counts, per-file lock/wall time, catalog checks). `npm run migrations:rehearse:pg17` is a clean-room rehearsal on a throwaway empty container (section 4A) and is NOT evidence about the Stage 1 restore.

## 8. Stop conditions
Any file errors; unexpected unapplied earlier migration; row counts change; the preflight reports an existing object; lock wait exceeds the agreed window; any query shows a using(true) policy after step 6; any privilege audit item fails.

## 9. Rollback and cleanup
Item 7 (`20261210090000`) is covered in the checklist section 2 and must be exported first. Use the ROLLBACK NOTE in each migration, in reverse order (10, 09, 08, 07, 06, 05, 04): policy-only for 09; column drop for 08 discards recorded expiry and roster digests; dropping 07's tables **irreversibly destroys the provenance and tombstone audit trail** (export first); step 04 rollback deletes every quality record and needs `revoke usage on schema public` before `DROP ROLE`. Prefer restoring the Stage 1 copy over rollback. Cleanup: drop the Stage 1 database, revoke the operator's temporary DDL permission, record hashes and results.

## 10. Remaining risks
Quality scope is chosen by the trusted server (compromised runtime login can choose another tenant); owner/superuser can TRUNCATE provenance; lock duration unmeasured on real data volumes; no dedicated runtime login exists yet; the application is not wired to use any of this (A-05 hosted activation is separate and on HOLD).

## 8. Exact manifest (recomputed; sha256 of each file at the #314 migration set)
| # | File | sha256 |
|---|---|---|
| 1 | `20261204090000_create_creative_quality_records.sql` | `32dacc592eac68c8d5af8796d443b6e492175d20e964e06e03403fb23799fc1c` |
| 2 | `20261205090000_extend_customer_media_intakes.sql` | `8194741b1fb2ff54d5da55e812bdb259f38c42cf600a5ee81a2bbf6d64165951` |
| 3 | `20261206090000_add_media_asset_internal_release_path.sql` | `95a91f9406cf27dbb0f0a3f8c418f11078b655986312b508ef8fcfaa2ef87104` |
| 4 | `20261207090000_add_reference_release_registry_and_tombstones.sql` | `cd545f2b396aa2a203862bbbb9f003825bbb7fbf5081ebd5990fb80f635ca609` |
| 5 | `20261208090000_add_quality_evidence_expiry_and_roster_digest.sql` | `99f6048567052b99e0da1875788a8a9b940ca5932f6bd4b471821f59d3abf7f5` |
| 6 | `20261209090000_scope_creative_quality_records_rls.sql` | `c54ffba149e70983521e3e26736dd365cd744ad7a5eacf1b57c1464292802139` |
| 7 | `20261210090000_create_generation_dispatch_markers.sql` (`result_ref` 1..1000) | `ecc77ed3eb389fd933ce0a910a74d6388870fdcd46b818401e218faedbf3b105` |

Rehearsal result: all 46 files apply in order on PostgreSQL 17.12 with legacy rows intact; 11 files newer than 20261031 are listed as new. Target schema state is unknown and is NOT assumed: complete `A-03-TARGET-SCHEMA-AND-BACKUP-CHECKLIST.md` first. If `generation_dispatch_markers` already exists with the 200-character constraint, item 7 is not applicable and a separately approved additive migration is required. Nothing in this packet has been applied to any target database.
