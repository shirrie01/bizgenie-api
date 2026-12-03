-- DRAFT (BG-ACCELERATION-01 lane C-4). Never applied by the lane; apply only after review.
-- Records that a media_assets row without a customer_media_intakes row was created by an APPROVED internal path, so it may be released to a
-- generation provider as a *.generate.reference. Nullable, no default, no data rewrite. Platform-generated assets (source_kind = 'generated')
-- need no flag. Code reads this column through to_jsonb(a)->>'internal_release_path', so it stays valid (reads NULL = not flagged) before this
-- migration is applied.
-- ROLLBACK NOTE (no down migration). ORDER MATTERS: (1) drop constraint media_assets_internal_release_path_chk; (2) RESTORE protect_media_asset_authority() from 20260924110000_add_reference_asset_brand_authority.sql
--   BEFORE dropping the column (the replaced function references internal_release_path; dropping the column first makes every UPDATE on public.media_assets fail); (3) alter table public.media_assets drop column internal_release_path.
--   Step 3 DISCARDS the approved-path flag on existing rows (irreversible; export first). Roll back 20261207 first if it is applied.
begin;
alter table public.media_assets add column if not exists internal_release_path text;
alter table public.media_assets add constraint media_assets_internal_release_path_chk check (
  internal_release_path is null
  or (source_kind = 'reference' and internal_release_path in ('platform_reference_ingest')));
create or replace function public.protect_media_asset_authority()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.asset_id is distinct from old.asset_id
    or new.tenant_id is distinct from old.tenant_id
    or new.project_id is distinct from old.project_id
    or new.brand_id is distinct from old.brand_id
    or new.generation_job_id is distinct from old.generation_job_id
    or new.generation_id is distinct from old.generation_id
    or new.source_kind is distinct from old.source_kind
    or new.media_kind is distinct from old.media_kind
    or new.storage_bucket is distinct from old.storage_bucket
    or new.storage_key is distinct from old.storage_key
    or new.mime_type is distinct from old.mime_type
    or new.width is distinct from old.width
    or new.height is distinct from old.height
    or new.duration_seconds is distinct from old.duration_seconds
    or new.byte_size is distinct from old.byte_size
    or new.internal_release_path is distinct from old.internal_release_path
    or new.created_at is distinct from old.created_at then
    raise exception 'media asset authority and storage identity are immutable'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
commit;
