-- SOURCE ONLY DRAFT (BG-ACC-01-FD-20261202 lane B-2, FD-08 / FD-09). NOT APPLIED anywhere; founder approval (packet A-03) and captain ordering are required before any shared database.
-- Additive to 20261204090000_create_creative_quality_records.sql (must run after it). Records the earliest evidence expiry and the evaluator-roster digest that vouched for a quality record.
-- Both columns are NULLABLE so existing (pre-expiry) rows stay valid; the application never writes an unattested or expired record. Durations are NOT approved: no default lifetime is set here.
-- The table stays append-only (existing trigger) and the runtime role keeps select+insert only; this migration adds no grant and no role.
-- Rollback note (no down migration): before any row uses the columns, `alter table public.creative_quality_records drop column evidence_expires_at, drop column roster_sha256;`. Dropping the columns DISCARDS recorded evidence expiry and roster digests (irreversible; export first). After records exist, supersede through a new migration. Roll back 20261209 independently (policy-only).
begin;
select pg_advisory_xact_lock(hashtextextended('creative-quality.evidence-expiry.v1',0));
do $preflight$
begin
 if not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='creative_quality_records') then
  raise exception 'creative_quality_records is missing: apply 20261204090000 first';
 end if;
 if exists(select 1 from information_schema.columns where table_schema='public' and table_name='creative_quality_records' and column_name in ('evidence_expires_at','roster_sha256')) then
  raise exception 'evidence expiry columns already exist: reconcile catalog and migration history; do not overwrite';
 end if;
end
$preflight$;
alter table public.creative_quality_records
 add column evidence_expires_at timestamptz,
 add column roster_sha256 text;
alter table public.creative_quality_records
 add constraint creative_quality_roster_sha256_shape check(roster_sha256 is null or roster_sha256 ~ '^[0-9a-f]{64}$'),
 -- a record is only written from evidence that was unexpired at creation (expires strictly after created_at) and attested under a roster
 add constraint creative_quality_expiry_requires_roster check(evidence_expires_at is null or (roster_sha256 is not null and evidence_expires_at > created_at));
create index creative_quality_records_expiry on public.creative_quality_records(tenant_id,project_id,brand_id,revision_id,evidence_expires_at);
commit;
