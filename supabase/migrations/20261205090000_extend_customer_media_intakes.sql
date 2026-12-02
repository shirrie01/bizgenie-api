-- BG-ACCELERATION-01 lane C, contract C5. DRAFT: never applied by this sprint; the integration captain fixes ordering.
-- Additive, nullable columns on customer_media_intakes. No data rewrite, no default that changes existing rows, RLS unchanged
-- (the table already has RLS enabled and all grants revoked). Existing rows keep NULLs, which the application reads as today's behaviour.
-- The immutability trigger generation_quote_private.guard_intake() compares every column other than state/generation/sha256/inspection/updated_at,
-- so the new columns are automatically immutable after insert (a takedown changes state, never the recorded rights facts).
-- ROLLBACK NOTE (no down migration): after the application stops writing these columns, run
--   alter table public.customer_media_intakes drop constraint customer_media_intakes_rights_ext_chk,
--     drop column source_kind, drop column rights_basis, drop column use_scope, drop column people_present,
--     drop column consent_ref, drop column licence_ref, drop column retention_class, drop column expires_at;
-- Dropping discards the recorded rights facts; export them first if any row has a non-null value. The application inserts these columns only
-- when a request supplies them, so code deployed before this migration is applied keeps working for requests that omit them.
begin;
alter table public.customer_media_intakes
 add column source_kind text check(source_kind is null or source_kind in ('upload','owned_url','connected_account','licensed_dataset')),
 add column rights_basis text check(rights_basis is null or rights_basis in ('owned','licensed','reference_only')),
 add column use_scope text check(use_scope is null or use_scope in ('brand_asset','reference_only')),
 add column people_present boolean,
 add column consent_ref text check(consent_ref is null or length(consent_ref) between 1 and 200),
 add column licence_ref text check(licence_ref is null or length(licence_ref) between 1 and 200),
 add column retention_class text check(retention_class is null or retention_class in ('short','campaign','brand')),
 add column expires_at timestamptz;
alter table public.customer_media_intakes add constraint customer_media_intakes_rights_ext_chk check(
 (people_present is not true or consent_ref is not null)
 and (rights_basis is distinct from 'licensed' or licence_ref is not null)
 and (rights_basis is distinct from 'reference_only' or use_scope is not distinct from 'reference_only')
 and ((use_scope is distinct from 'reference_only' and rights_basis is distinct from 'reference_only') or retention_class is distinct from 'brand'));
commit;
