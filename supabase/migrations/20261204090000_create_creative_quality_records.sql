-- SOURCE ONLY DRAFT (BG-ACCELERATION-01 lane B, contract C3). NOT APPLIED anywhere; founder approval and captain ordering are required before any shared database.
-- Advisory creative-quality records, many per campaign revision. Append-only: the runtime role can select and insert, never update or delete.
-- Policy version/digest are written by the server from server-owned configuration; this table is not a source of policy and never feeds back into one.
-- Rollback note (no down migration): before any customer data exists, `drop table public.creative_quality_records; drop function creative_quality_private.reject_mutation(); drop schema creative_quality_private;`
-- and optionally drop role bizgenie_creative_quality_runtime. After records exist, do not drop; supersede through a new migration.
-- Accepted risk (m-B4): the runtime select policy is using(true); tenant isolation is the composite FK plus full-tuple repository predicates. Do not grant this role to a login that serves tenant requests directly.
-- Requires public.campaign_revisions (campaign_revisions_owner_unique) from 20260903090000.
begin;
select pg_advisory_xact_lock(hashtextextended('creative-quality.schema.v1',0));
do $preflight$
begin
 if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='creative_quality_records') then
  raise exception 'creative_quality_records already exists: reconcile catalog and migration history; do not overwrite';
 end if;
 if not exists(select 1 from pg_roles where rolname='bizgenie_creative_quality_runtime') then
  begin
   create role bizgenie_creative_quality_runtime nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  exception when duplicate_object or unique_violation then
   null; -- independent disposable databases can race on the cluster-global role
  end;
 end if;
 if exists(select 1 from pg_roles where rolname='bizgenie_creative_quality_runtime' and (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolcanlogin or rolreplication or rolinherit)) then
  raise exception 'Existing creative-quality runtime role is incompatible';
 end if;
end
$preflight$;
create schema if not exists creative_quality_private;
revoke all on schema creative_quality_private from public;
create function creative_quality_private.reject_mutation() returns trigger language plpgsql set search_path = pg_catalog as $$ begin raise exception 'creative_quality_records is append-only'; end $$;
create table public.creative_quality_records(
 record_id uuid primary key,
 tenant_id text not null check(length(tenant_id) between 1 and 120),project_id text not null check(length(project_id) between 1 and 120),brand_id text not null check(length(brand_id) between 1 and 120),campaign_id uuid not null,content_item_id uuid not null,variant_id uuid not null,revision_id uuid not null,
 subject_fingerprint text not null check(subject_fingerprint ~ '^[0-9a-f]{64}$'),
 policy_version text not null check(length(policy_version) between 1 and 120),
 policy_sha256 text not null check(policy_sha256 ~ '^[0-9a-f]{64}$'),
 advisory boolean not null default true check(advisory), -- blocking is not representable until a founder-approved Amendment B
 criteria jsonb not null check(jsonb_typeof(criteria)='array' and jsonb_array_length(criteria)=10),
 constraint creative_quality_criteria_size check(octet_length(criteria::text) <= 16384), -- M-B2: bounded immutable record
 constraint creative_quality_criteria_verdict check(not jsonb_path_exists(criteria,'$[*] ? (@.verdict.type() == "string" && !(@.verdict like_regex "^(pass|fail|not_applicable)$"))')),
 constraint creative_quality_criteria_basis_ref check(not jsonb_path_exists(criteria,'$[*] ? (@.basis_ref.type() == "string" && !(@.basis_ref like_regex "^[A-Za-z0-9_.:-]{1,120}$"))')),
 record_sha256 text not null check(record_sha256 ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null,
 unique(revision_id,record_sha256),
 foreign key(tenant_id,project_id,brand_id,campaign_id,content_item_id,variant_id,revision_id)references public.campaign_revisions(tenant_id,project_id,brand_id,campaign_id,content_item_id,variant_id,revision_id)on delete restrict
);
create index creative_quality_records_revision on public.creative_quality_records(tenant_id,project_id,brand_id,revision_id,created_at);
create trigger creative_quality_records_immutable before update or delete on public.creative_quality_records for each row execute function creative_quality_private.reject_mutation();
alter table public.creative_quality_records enable row level security;
alter table public.creative_quality_records force row level security;
revoke all on public.creative_quality_records from public;
-- No grants to anon/authenticated/service_role. Tenant isolation is enforced by the composite foreign key plus full-tuple predicates in the repository; the runtime role is append-only.
grant usage on schema public to bizgenie_creative_quality_runtime;
grant select,insert on public.creative_quality_records to bizgenie_creative_quality_runtime;
create policy creative_quality_runtime_select on public.creative_quality_records for select to bizgenie_creative_quality_runtime using(true);
create policy creative_quality_runtime_insert on public.creative_quality_records for insert to bizgenie_creative_quality_runtime with check(advisory);
do $permissions$
declare r text;
begin
 foreach r in array array['anon','authenticated','service_role'] loop
  if exists(select 1 from pg_roles where rolname=r) then
   execute format('revoke all on public.creative_quality_records from %I',r);
   execute format('revoke all on schema creative_quality_private from %I',r);
  end if;
 end loop;
end $permissions$;
-- No membership granted: an operator must separately approve a dedicated login's SET ROLE.
commit;
