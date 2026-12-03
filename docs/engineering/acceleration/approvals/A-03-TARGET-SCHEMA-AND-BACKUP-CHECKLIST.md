# A-03 target schema and backup verification checklist (PREPARED — NOT EXECUTED, NOT APPROVED)

Read-only operator checklist to complete **before** any A-03 migration approval. No query below writes. Do not paste secrets or connection strings into evidence; record results only. A0/A1 LOCKED, A2 HOLD, £0. The assistant has no access to the target and records no claim about it.

Target: `<project reference — founder/operator to name>` Operator: `<name>` Date/time (UTC): `<fill>`

## Part 1 — Schema inventory (run on the target, read-only)
```sql
-- 1.1 version
select version();
-- 1.2 applied migrations (use whichever table the target uses; record which)
select version from supabase_migrations.schema_migrations order by version;
-- 1.3 the A-03 objects: expected ABSENT before approval
select to_regclass('public.creative_quality_records')            as quality_records,
       to_regclass('public.generation_dispatch_markers')         as dispatch_markers,
       to_regclass('public.media_release_paths')                 as release_paths,
       to_regclass('public.media_asset_release_provenance')      as release_provenance,
       to_regclass('public.reference_deletion_tombstones')       as tombstones;
select nspname from pg_namespace where nspname = 'creative_quality_private';
select rolname from pg_roles where rolname = 'bizgenie_creative_quality_runtime';
-- 1.4 if dispatch_markers EXISTS: the result_ref constraint
select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.generation_dispatch_markers'::regclass and contype = 'c';
-- 1.5 columns the later migrations add (expected absent)
select column_name from information_schema.columns where table_schema='public' and table_name='customer_media_intakes' and column_name like '%right%';
select column_name from information_schema.columns where table_schema='public' and table_name='media_assets' and column_name = 'internal_release_path';
```
Compare 1.2 with `ls supabase/migrations` (46 files at #314). Record: first unapplied version, any version applied out of order, any version present in the target but not in the repository.

**Decision gates**
- All objects in 1.3 absent and no out-of-order versions → proceed to Part 2.
- `generation_dispatch_markers` present with `length(result_ref) between 1 and 200` → item 7 as drafted must NOT be applied; a separately approved additive migration (drop/add the check at 1000) is required.
- `creative_quality_records` present with the `using(true)` runtime policies → items 1 and 6 must be reconsidered together (6 replaces those policies).
- Any unexpected object or drift → stop and escalate; do not "fix in place".

## Part 2 — Role and RLS (read-only)
```sql
select rolname, rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname in (current_user, 'anon','authenticated','service_role','bizgenie_creative_quality_runtime');
select schemaname, tablename, rowsecurity, forcerowsecurity from pg_tables t join pg_class c on c.relname=t.tablename where schemaname='public' and tablename in ('credit_ledger','generation_jobs','video_generations');
```
The application runtime login must be: not superuser, no BYPASSRLS, not table owner. The NOLOGIN quality role is **not** evidence of that.

## Part 3 — Row-count baseline (for post-restore comparison)
```sql
select 'credit_ledger' t, count(*) from public.credit_ledger union all select 'generation_jobs', count(*) from public.generation_jobs union all select 'video_generations', count(*) from public.video_generations;
```

## Part 4 — Backup and restore (a backup that has not been restored is "unproven")
1. Record the backup/PITR identifier, creation time, retention and who created it.
2. Restore **into a disposable database** (never over the target). Record start/finish and duration.
3. On the restored copy rerun Part 1 and Part 3; counts must match Part 3 up to the backup timestamp.
4. Record the maintenance window needed, the point after which rollback means "restore the backup and lose later writes", and the person who can authorise that.

## Part 5 — Approval inputs to carry forward
Exact file list and order (items 1-6 per the A-03 packet; item 7 only with ledger mounting), sha256 of each file at the approved commit (item 7 at #314: `ecc77ed3eb389fd933ce0a910a74d6388870fdcd46b818401e218faedbf3b105`), the recomputed rehearsal chain for that commit, named operator, window, stop conditions, and the stage (restored copy first). Stage 2 (production) needs separate approval after Stage 1 evidence is accepted.

## Stop conditions (any of these ends the procedure, nothing is applied)
Unverified or unrestorable backup; schema drift; target not PostgreSQL 17-compatible with the rehearsal; runtime role is superuser/BYPASSRLS/owner; any query returns an unexpected write privilege for `anon`/`authenticated`/`service_role` on marker or quality tables.
