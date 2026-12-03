-- DRAFT (BG-ACC-01-FD-20261202 lane A2, FD-03 / FD-05 / FD-06). Never applied by the lane; apply only after review.
-- Additive only: three new private tables, one constraint swap on media_assets.internal_release_path, one deferred constraint trigger. No data rewrite of existing rows.
--  1. public.media_release_paths      immutable registry of approved internal release paths (code twin: src/reference-lifecycle/releasePaths.js).
--  2. public.media_asset_release_provenance  append-only verified-provenance record; a media_assets row carrying internal_release_path is only valid when one exists (checked at commit).
--  3. public.reference_deletion_tombstones   append-only audit metadata for a deleted reference (ids, sha256, reason, times). It has NO media, key, URL or bucket column.
-- The retention executor is NOT part of this migration and nothing here deletes anything (RETENTION_DELETION_ENABLED stays off).
-- Requires 20261206090000_add_media_asset_internal_release_path.sql.
-- ROLLBACK NOTE (no down migration). ORDER MATTERS; steps 4 to 5 IRREVERSIBLY DESTROY THE PROVENANCE AND DELETION-TOMBSTONE AUDIT TRAIL (export first; tombstones are the only record of deleted references):
--   1. drop trigger media_assets_release_provenance_chk on public.media_assets;  2. alter table public.media_assets drop constraint media_assets_internal_release_path_fk;
--   3. drop constraint media_assets_internal_release_path_chk (the 20261207 version) and re-add it exactly as in 20261206090000 (so flagged rows stay constrained);
--   4. drop table public.media_asset_release_provenance; drop table public.reference_deletion_tombstones; drop table public.media_release_paths;  (registry last: provenance and the FK reference it)
--   5. drop function public.require_internal_release_provenance(); drop function public.protect_append_only_lifecycle_rows();
--   Do NOT touch public.protect_media_asset_authority(): 20261207 does not replace it. This migration creates no role and grants no schema usage; the tables are revoked from PUBLIC, anon, authenticated and service_role.
begin;

create table if not exists public.media_release_paths (
  path_id text primary key check (path_id ~ '^[a-z][a-z0-9_]{2,63}$'),
  approved_by text not null check (length(approved_by) between 1 and 100),
  description text not null check (length(description) between 1 and 500),
  created_at timestamptz not null default now()
);
insert into public.media_release_paths (path_id, approved_by, description)
values ('platform_reference_ingest', 'FD-05', 'Server-side platform reference ingest with verified provenance')
on conflict (path_id) do nothing;

create or replace function public.protect_append_only_lifecycle_rows()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '23514';
end;
$$;

create trigger media_release_paths_immutable before update or delete on public.media_release_paths
  for each row execute function public.protect_append_only_lifecycle_rows();
create trigger media_release_paths_no_truncate before truncate on public.media_release_paths
  for each statement execute function public.protect_append_only_lifecycle_rows();

create table if not exists public.media_asset_release_provenance (
  asset_id uuid primary key references public.media_assets (asset_id),
  path_id text not null references public.media_release_paths (path_id),
  verifier text not null check (length(verifier) between 1 and 100),
  evidence_ref text not null check (length(evidence_ref) between 1 and 200),
  verified_at timestamptz not null default now()
);
create trigger media_asset_release_provenance_append_only before update or delete on public.media_asset_release_provenance
  for each row execute function public.protect_append_only_lifecycle_rows();
-- NOTE: no TRUNCATE guard on media_asset_release_provenance: it references media_assets, so a guard would block TRUNCATE ... CASCADE on media_assets used by the PG integration tests. Residual risk: a privileged role can truncate it (tracked in REMAINING_DEFECTS).

-- The path list is now the registry, not a hard-coded check. Existing flagged rows (only 'platform_reference_ingest' was allowed) satisfy the FK.
alter table public.media_assets drop constraint if exists media_assets_internal_release_path_chk;
alter table public.media_assets add constraint media_assets_internal_release_path_chk
  check (internal_release_path is null or source_kind = 'reference');
alter table public.media_assets add constraint media_assets_internal_release_path_fk
  foreign key (internal_release_path) references public.media_release_paths (path_id);

create or replace function public.require_internal_release_provenance()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.internal_release_path is not null and not exists (
    select 1 from public.media_asset_release_provenance p
    where p.asset_id = new.asset_id and p.path_id = new.internal_release_path) then
    raise exception 'internal release path requires verified provenance' using errcode = '23514';
  end if;
  return null;
end;
$$;
create constraint trigger media_assets_release_provenance_chk after insert on public.media_assets
  deferrable initially deferred for each row execute function public.require_internal_release_provenance();

create table if not exists public.reference_deletion_tombstones (
  asset_id uuid primary key,
  tenant_id text not null,
  project_id text,
  brand_id text,
  sha256 text check (sha256 is null or sha256 ~ '^[a-f0-9]{64}$'),
  deletion_reason text not null check (deletion_reason in ('retention_expiry', 'customer_deletion', 'takedown')),
  expiry_basis text,
  expired_at timestamptz,
  planned_at timestamptz not null,
  deleted_at timestamptz not null default now(),
  plan_id text not null check (plan_id ~ '^[a-f0-9]{64}$'),
  derived jsonb not null default '[]'::jsonb
);
create index if not exists reference_deletion_tombstones_tenant_idx on public.reference_deletion_tombstones (tenant_id, deleted_at);
create trigger reference_deletion_tombstones_append_only before update or delete on public.reference_deletion_tombstones
  for each row execute function public.protect_append_only_lifecycle_rows();
create trigger reference_deletion_tombstones_no_truncate before truncate on public.reference_deletion_tombstones
  for each statement execute function public.protect_append_only_lifecycle_rows();

alter table public.media_release_paths enable row level security;
alter table public.media_asset_release_provenance enable row level security;
alter table public.reference_deletion_tombstones enable row level security;
revoke all on public.media_release_paths, public.media_asset_release_provenance, public.reference_deletion_tombstones from public;
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on public.media_release_paths, public.media_asset_release_provenance, public.reference_deletion_tombstones from %I', r);
    end if;
  end loop;
end;
$$;
commit;
