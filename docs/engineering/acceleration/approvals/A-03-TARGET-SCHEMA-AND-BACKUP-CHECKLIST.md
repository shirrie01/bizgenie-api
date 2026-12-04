# A-03 evidence preparation: target checklist, rollback coverage, marker export, restored-copy rehearsal (PREPARED, NOT EXECUTED)

Status: source-only documentation. No target database, cloud, secret or traffic was accessed. Every SQL block below is READ-ONLY and is a template for a founder-named operator to run on the target (or on a restored copy) AFTER separate approval. A0/A1 LOCKED; A2 HOLD; GBP 0. Supersedes the stale CI reference in `A-03-migration-application-packet.md` section 6.1 (see section 1).

## 1. Current migration manifest and CI references
- Repository migration set: **46 files**, first `20260808170000_create_brand_brains.sql`, last `20261210090000_create_generation_dispatch_markers.sql`. The seven A-03 drafts (items 1 to 7) are byte-identical to the manifest in the packet (sha256 recomputed 2026-12-04 on `acc05/c3-byte-fence`; `git diff` of `supabase/` against the #322 base is empty), so the recorded rehearsal chain `1da72a3905636dcac1c171918d4f0a5ead3c02480d5fdf01581aff9dbc44fb05` (PG17.12, 46 migrations, `evidence/pg17-rehearsal-acc04-c3-runtime-closure.json`) still describes this set. None of the ACC-05 PRs (#322 to #327, C7) changes any migration.
- Stale reference: the packet cites head `f87503890c78…` / run 47077122694. That predates #314/#316 and the ACC-05 stack and must not be used as the approval-time reference. At approval time the operator must restate: the exact accepted source head, the independent (Codex) acceptance reference for that head, and the hosted CI run on that same head, then recompute the chain with `npm run migrations:rehearse:pg17`.
- Draft-head CI observed (hosted success, **not independently accepted**): #322 7c9587cb run 47240894554; #323 eff5f813 run 47241314465; #324 bfbd93aa run 47241503249 (Node job cancelled; PG17 and artifact green; rerun once the head is final); #325 1bf04e1d run 47242059957; #326 68a0d3be run 47241869484; #327 11277a25 run 47242073962. These are inputs to review, not acceptance references.

## 2. Rollback coverage (all seven items; reverse order 07, 06, 05, 04, 03, 02, 01)
| Item | Rollback | Destroys / risk | Required before rollback |
|---|---|---|---|
| 7 dispatch markers | `drop table public.generation_dispatch_markers; drop function public.guard_generation_dispatch_marker();` (rows cannot be deleted; only DROP removes them) | **all dispatch evidence**: afterwards a replay cannot tell whether a reserved generation was dispatched | export (section 3); no unsettled reservation; ledger not mounted |
| 6 scoped RLS | policy-only: restore the previous policies per the migration's ROLLBACK NOTE | none | none |
| 5 expiry/roster digest columns | column drop | discards recorded expiry and roster digests | export those two columns |
| 4 registry/provenance/tombstones | drop the four tables | **irreversibly destroys provenance and deletion-tombstone audit trail** | export |
| 3 `internal_release_path` | per migration note (restore previous `protect_media_asset_authority()`, drop column) | loses recorded release paths | export column |
| 2 intake rights columns | drop 8 columns/check | loses rights data | export columns |
| 1 quality records | drop table/schema/role | deletes every quality record; `revoke usage on schema public` before `DROP ROLE` | export |
The packet's earlier "six-file" wording applies only to items 1 to 6; item 7 is a separate row with its own precondition (the ledger is not mounted until the application is accepted). Prefer restoring the Stage 1 copy over rollback.

## 3. Durable dispatch-marker export and unsettled reservation preservation (READ-ONLY templates)
Run on the target only after approval, before any rollback or before enabling `BIZGENIE_DISPATCH_LEDGER_ENABLED`/`BIZGENIE_RECONCILIATION_ENABLED` changes. Output goes to a hashed, access-controlled file named by the founder; it contains tenant identifiers, so it is not committed or posted.
```sql
-- A. Marker export (table exists only if item 7 was applied)
select tenant_id, job_id, generation_id, state, result_ref, evidence_ref, created_at, updated_at
from public.generation_dispatch_markers order by created_at, tenant_id, job_id;
-- B. Markers that may still hold money (dispatch happened or is unresolved)
select state, count(*) from public.generation_dispatch_markers
where state in ('dispatching','accepted','ambiguous','resolving_generated','resolving_not_generated') group by 1;
-- C. Unsettled credit reservations: a reservation with no later release or debit pointing at it
select r.ledger_entry_id, r.tenant_id, r.account_id, r.generation_id, r.amount, r.occurred_at
from public.credit_ledger r
where r.entry_type = 'reservation'
  and not exists (select 1 from public.credit_ledger s where s.account_id = r.account_id
        and s.reservation_entry_id = r.ledger_entry_id and s.entry_type in ('reservation_release','debit'))
order by r.occurred_at;
-- D. Provider-spend reservations that are not terminal
select id, tenant_id, month, state, bound_minor, evidence_ref, updated_at
from public.provider_spend_reservations where state in ('reserved','dispatching','uncertain','breach') order by updated_at;
-- E. Execution claims with unresolved provider work
select job_id, quote_id, state, provider_reference, updated_at
from public.generation_execution_claims where state in ('claimed','calling','recovery_required') order by updated_at;
```
Preservation rules: the export and C/D/E counts are recorded before and after every step; a marker row is never edited by hand (the guard trigger forbids deletes and illegal transitions); an unsettled reservation is never released manually to make a rollback "clean"; `uncertain` provider-spend rows keep their bound (founder decision BG-COST-ALLOCATION-20261204 preserved). Stop if C, D or E is non-empty and a rollback was requested: settle through the reconciler on a restored copy first.

## 4. Two different rehearsals (do not substitute one for the other)
### 4A. Clean-room migration rehearsal (what `npm run migrations:rehearse:pg17` is)
`scripts/pg17/run-local.js` starts a **throwaway, empty** `postgres:17` container (tmpfs, random port and password), runs `scripts/rehearse-migrations.js` with **synthetic** rows, and deletes the container. It proves only that the 46-file chain applies in order on an empty PG17 with legacy-shaped synthetic data (recorded chain `1da72a39…`). It takes no URL, restores nothing, reads no target schema or data and measures no lock on real volumes. **It is not restored-copy evidence and must not be pointed at, or reported as, a target or restored database.**
### 4B. Genuine restored-copy rehearsal (Stage 1 instructions, NOT executed; needs operator + founder approval)
1. Operator restores the latest backup/PITR point into a **new disposable PostgreSQL 17 server/database** (never the target). Record restore timestamp, source backup id, size and cost quote (ceiling GBP 0 unless the founder states a cap). Record that the restore itself succeeded and was queried.
2. Record `select version()`, `select version, name from supabase_migrations.schema_migrations order by 1`, and row counts of `media_assets`, `customer_media_intakes`, `credit_ledger`, `generation_jobs`, `generation_execution_claims`, `provider_spend_reservations`.
3. Run the section 3 queries (read-only) and archive results.
4. Apply items 1 to 7 to the restored copy only, in order, exactly as in the packet section 3; record sha256 and wall-clock/lock-wait per file (this measures the unmeasured lock exposure on real volumes).
5. Re-run the section 5 checks; confirm row counts are unchanged. Do **not** run `migrations:rehearse:pg17` for this step (it ignores the restored copy). The repository PG test suites (for example `acc02-commercial-replay.postgres.integration.test.js`) `create database` on whatever server `TEST_DATABASE_URL` names and drop it afterwards; they never read the restored database's data, so they prove code behaviour on that server version, not the restored data. Run them only against a disposable restore server.
6. Rehearse the rollback of items 7 to 1 on the copy (export first) and confirm the copy returns to the section 2 baseline; then drop the copy.
Pass: all checks match; any deviation is a finding, not a fix-in-place.

## 5. Target schema, role, grant and RLS checks (READ-ONLY templates)
```sql
-- Objects that must NOT exist before apply (preflights also assert this)
select to_regclass('public.generation_dispatch_markers'), to_regclass('public.creative_quality_records');
-- Required earlier objects
select to_regclass('public.provider_spend_reservations'), to_regclass('public.credit_ledger'), to_regclass('public.media_assets'), to_regclass('public.generation_execution_claims');
-- RLS posture
select c.relname, c.relrowsecurity, c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in ('generation_dispatch_markers','creative_quality_records','provider_spend_policy','provider_spend_customers','provider_spend_reservations','generation_quotes','generation_execution_claims');
-- Policies: after item 6 no using(true) on creative_quality_records
select tablename, policyname, roles, cmd, qual from pg_policies where schemaname='public' and tablename in ('creative_quality_records','provider_spend_reservations');
-- Grants: no anon/authenticated/service_role privilege on private tables
select grantee, table_name, privilege_type from information_schema.role_table_grants
where table_schema='public' and table_name in ('generation_dispatch_markers','creative_quality_records','provider_spend_policy','provider_spend_customers','provider_spend_reservations','generation_quotes','generation_execution_claims') and grantee in ('anon','authenticated','service_role','PUBLIC');
-- Runtime role attributes (must be non-superuser, no BYPASSRLS, no login unless approved separately)
select rolname, rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname in ('bizgenie_creative_quality_runtime','bizgenie_provider_spend_runtime');
-- Application login in use must not be owner/superuser/BYPASSRLS: run the read-only C6 tool against a named env var
--   node scripts/ops/runtime-role-evidence.js   (see RUNTIME_ROLE_EVIDENCE.md, #326; disposable database only until approved)
```
Expected: the four `anon/authenticated/service_role/PUBLIC` grant rows are empty; every listed private table has RLS enabled; the two NOLOGIN runtime roles are not superuser and not BYPASSRLS. Unknown target facts that remain unknown until the operator supplies them: backup/PITR existence and last-restore test, the real RLS state of existing tables, the identity the application logs in as, whether `generation_dispatch_markers` pre-exists (if so with the 200-char constraint, a separate additive migration is needed; see the dispatch-marker addendum).

## 6. Storage retention and object-generation protection requirements (operator gate; nothing configured)
Status of the C3 source control (see `C3-PROVIDER-EVIDENCE-RECONCILIATION.md`): the video debit is designed to require an authoritative proof of the persisted object. Until the #322 correction (write-receipt generation bound to the original operation, quoted-worker fence in the settlement transaction) has independent acceptance on its exact head, treat C3 as **not fully settled** and operation lineage as **record-bound only**. Even after acceptance a PostgreSQL row lock cannot protect the bucket itself, so before real storage is relied on the operator must supply and the founder approve:
1. Object versioning or an equivalent immutable-generation guarantee on the generated-media bucket, so a generation referenced by a settled debit cannot be silently replaced.
2. A retention policy or object hold covering the customer-retrieval period for settled assets, so out-of-band deletion cannot occur inside it; a documented process for the deliberate deletion path (tombstone first).
3. IAM: the runtime identity may read and write only its prefix; no broad delete; no public ACL.
4. Evidence: bucket versioning/retention configuration read-out, an object-generation lifecycle rule, and a restore test of a deleted object. All C3 storage evidence to date is synthetic; none of this is real-cloud evidence.
5. Provider-operation lineage is held in the durable video record (and, after the #322 correction, in the write receipt on its asset pointer), not in a `media_assets` column; this is not a complete lineage guarantee and adding a column is a separate additive migration needing its own approval. Records written before the receipt existed fail closed (held) until an operator-approved repair.

## 7. Not done / needs founder
Name the target and operator; supply the backup/PITR confirmation, schema_migrations output and the listed unknowns; approve A-03 in writing (this document is not approval); approve any additive migration for the 200-char case or operation lineage; approve bucket retention configuration. Nothing here changes any of those states.

---

# Appendix A — ACC-04 schema inventory checklist (carried from #317, incl. corrected release-registry table names)

The sections below are the original ACC-04 read-only schema inventory (Part 1 includes the release-registry check: `media_release_paths`, `media_asset_release_provenance`, `reference_deletion_tombstones`). Both documents apply; where they overlap, the stricter requirement governs. Read-only; nothing here is approved or executed.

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
