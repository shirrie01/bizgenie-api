-- SOURCE ONLY DRAFT (BG-ACC-02, security closure). NOT APPLIED anywhere; founder approval (packet A-03) and captain ordering are required before any shared database.
-- Replaces the unsafe runtime policy using(true) on public.creative_quality_records (20261204090000) with tenant-scoped policies.
-- DESIGN: the runtime role may only see or insert rows whose tenant_id, project_id and brand_id equal the transaction-local settings
--   bizgenie.quality_tenant_id / bizgenie.quality_project_id / bizgenie.quality_brand_id, which the server sets with set_config(..., true) inside every repository transaction
--   (src/quality/repository.js, _scoped). Unset or empty settings compare as NULL and match NOTHING (fail closed). The composite foreign key to campaign_revisions still binds the full tuple.
-- RESIDUAL RISK (documented, not hidden): the settings are chosen by the trusted server process. A compromised runtime login can set them to any tenant. Database-enforced isolation against
--   a compromised server needs one database role or signed JWT claim per tenant, which this platform does not provide. Never grant this role to a login that serves customer requests directly.
-- Requires 20261204090000_create_creative_quality_records.sql. Additive to 20261208090000 (independent of it). Touches policies only: no table, column or grant changes, no data movement.
-- ROLLBACK NOTE (no down migration; policy-only, no data loss): `drop policy creative_quality_runtime_select on public.creative_quality_records; drop policy creative_quality_runtime_insert on public.creative_quality_records;`
--   then recreate the 20261204 policies. Recreating `using(true)` REINTRODUCES cross-tenant read exposure for the runtime role; do not roll back in production without a replacement. Keep the repository on the scoped code path: it works with either policy set.
begin;
select pg_advisory_xact_lock(hashtextextended('creative-quality.rls-scope.v1',0));
do $preflight$
begin
 if not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='creative_quality_records') then
  raise exception 'creative_quality_records is missing: apply 20261204090000 first';
 end if;
 if not exists(select 1 from pg_policies where schemaname='public' and tablename='creative_quality_records' and policyname='creative_quality_runtime_select') then
  raise exception 'expected policy creative_quality_runtime_select is missing: reconcile catalog and migration history; do not overwrite';
 end if;
end
$preflight$;
drop policy creative_quality_runtime_select on public.creative_quality_records;
drop policy creative_quality_runtime_insert on public.creative_quality_records;
create policy creative_quality_runtime_select on public.creative_quality_records for select to bizgenie_creative_quality_runtime
 using(
  tenant_id  = nullif(current_setting('bizgenie.quality_tenant_id', true), '')
  and project_id = nullif(current_setting('bizgenie.quality_project_id', true), '')
  and brand_id   = nullif(current_setting('bizgenie.quality_brand_id', true), ''));
create policy creative_quality_runtime_insert on public.creative_quality_records for insert to bizgenie_creative_quality_runtime
 with check(
  advisory
  and tenant_id  = nullif(current_setting('bizgenie.quality_tenant_id', true), '')
  and project_id = nullif(current_setting('bizgenie.quality_project_id', true), '')
  and brand_id   = nullif(current_setting('bizgenie.quality_brand_id', true), ''));
commit;
