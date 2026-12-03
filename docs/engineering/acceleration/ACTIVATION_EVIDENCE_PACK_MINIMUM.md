# Minimum activation evidence pack (PREPARED — NOTHING EXECUTED, NOTHING APPROVED)

Purpose: the smallest set of evidence the founder needs before approving any A2 step. Every item is a request for *operator-gathered* evidence; the assistant has no access to the target and records no claim about it. A0/A1 LOCKED, A2 HOLD, £0 incremental spend. No step here implies approval of the next.

## E1. Target database inventory (read-only; before A-03)
Operator records, from the named target (project reference to be supplied by the founder): PostgreSQL major/minor version; list of applied migration versions (`supabase_migrations.schema_migrations` or equivalent) compared with the 46 files in `supabase/migrations`; presence of `generation_dispatch_markers`, `creative_quality_records` and quality schema/role; row counts of `credit_ledger`, `generation_jobs`, `video_generations`; existing roles and `rolsuper`/`rolbypassrls`. Decision gate: if `generation_dispatch_markers` exists with the 200-char `result_ref` constraint, item 7 as drafted must NOT be applied (additive migration needs separate approval).

## E2. Restorable backup (no claim exists today)
Operator records: backup or PITR identifier and timestamp; **restore performed into a disposable database**, then E1 queries and a sample of row counts rerun and compared; restore duration. A backup that has not been restored is recorded as "unproven". Rollback limit: migrations are additive; rolling back after application means restoring the pre-migration backup (data written after it is lost) — state the maintenance window accordingly.

## E3. Role / RLS proof (C6; disposable first, then target read-only)
Evidence endpoint or query output showing the **runtime login role** (not the NOLOGIN quality role): not superuser, no BYPASSRLS, not table owner, only the intended grants, RLS enabled/forced on tenant tables, tenant context claim is transaction-local, pool isolation. Disposable-PG proof first (source tooling pending in C6); target proof is a read-only query by the operator. Secret values are never pasted.

## E4. Exact migration approvals (A-03)
Seven drafts in order (items 1-6 per the A-03 packet; item 7 `20261210090000_create_generation_dispatch_markers.sql`, sha256 `ecc77ed3eb389fd933ce0a910a74d6388870fdcd46b818401e218faedbf3b105` at #314). Items 1 and 6 must go together; item 7 only together with mounting the ledger (otherwise no effect and no protection). The packet's quoted rehearsal (45 migrations, chain `da0e8412…`) is stale; the ACC-03 rehearsal is 46 migrations, chain `92a2f257…`, and **must be recomputed after the item 7 edit** before approval. Approval is per stage (restored copy, then production), with a named operator, window and stop conditions. A-01 USD 2 and A-02 GBP 25 allowances are separate and unapproved.

## E5. A-01 / A-07 media diagnostics
Unchanged packets: one build, one no-role service account, two Cloud Run jobs (gen2/gen1), ceiling USD 2 (diagnostic USD 0.50). Required first: independent verdict on the exact code head and hosted CI with `REQUIRE_REAL_SANDBOX=1` green. A fail-closed result (namespaces denied) is valid evidence and keeps hosted media unavailable. Open: the commit in A-01 is stale and must be refreshed to the approved head; the USD 2 versus £0 conflict is a founder decision.

## E6. A-05 deployment prerequisites
Before any deployment decision: exact image digest from an approved build; environment/secret *references* (names only) for database, Supabase auth, Stripe, provider credentials; confirmation that every closed-by-default flag is off (`BIZGENIE_RECONCILIATION_ENABLED`, `BIZGENIE_CREATIVE_INTELLIGENCE_ENABLED`, assurance, premium); runtime DB role from E3; ledger and reconciler mounting decision; rollback plan (previous revision, traffic split) and the schema compatibility between old and new revision; smoke checks that spend nothing. Deployment, traffic change and IAM are not authorised by this pack.

## E7. Ordering (each separately gated)
E1 → E2 → E3 → A-03 stage 1 (restored copy) → A-03 stage 2 → ledger/reconciler mounting → A-01/A-07 diagnostics → A-05 deployment. Evidence for a stage must be accepted before the next is requested.
