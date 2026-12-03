-- SOURCE ONLY DRAFT (BG-ACC-02 commercial defect closure). NOT APPLIED anywhere; founder approval (packet A-03) and captain ordering are required before any shared database.
-- Durable dispatch-start evidence: one row per (tenant, job), written BEFORE a billable provider call and moved forward by outcome. Presence of a row means the provider may have been called.
-- Requires nothing else (no foreign key: the row must be writable even if a generation job row is later archived). Additive: new table only, no data movement.
-- State machine (enforced by trigger): dispatching -> accepted | rejected | ambiguous ; dispatching|ambiguous -> resolving_generated | resolving_not_generated (a durable claim taken BEFORE any financial effect) ;
--   resolving_generated -> resolved_generated ; resolving_not_generated -> resolved_not_generated ; accepted -> resolved_generated. A claim is never reversed and the two outcomes are mutually exclusive.
--   evidence_ref is write-once. Terminal states never change; rows are never deleted.
-- Access: RLS enabled (not forced: the owner connection that runs the billing repository must keep access, as for the other private billing tables), no policy, no grant to anon/authenticated/service_role: only the owner/server connection that already runs the billing repository can use it. TRUNCATE is owner-only
--   (no truncate trigger: TRUNCATE ... CASCADE cleanup of billing tables in tests must keep working; see the ACC-02 privilege audit).
-- ROLLBACK NOTE (no down migration): `drop table public.generation_dispatch_markers; drop function public.guard_generation_dispatch_marker();` DROPPING DESTROYS ALL DISPATCH EVIDENCE, after which a restarted worker
--   cannot tell whether a reserved generation was dispatched and every replay must be treated as reconciliation-required. Export first. Never drop while any reservation is unsettled.
begin;
select pg_advisory_xact_lock(hashtextextended('generation-dispatch-markers.v1',0));
do $preflight$
begin
 if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='generation_dispatch_markers') then
  raise exception 'generation_dispatch_markers already exists: reconcile catalog and migration history; do not overwrite';
 end if;
end
$preflight$;
create table public.generation_dispatch_markers(
 tenant_id text not null check(length(tenant_id) between 1 and 120),
 job_id text not null check(length(job_id) between 1 and 200),
 generation_id text not null check(length(generation_id) between 1 and 200),
 state text not null check(state in ('dispatching','accepted','rejected','ambiguous','resolving_generated','resolving_not_generated','resolved_generated','resolved_not_generated')),
 result_ref text check(result_ref is null or length(result_ref) between 1 and 1000),
 evidence_ref text check(evidence_ref is null or length(evidence_ref) between 1 and 128),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key(tenant_id,job_id)
);
create index generation_dispatch_markers_pending on public.generation_dispatch_markers(tenant_id,updated_at) where state in ('dispatching','ambiguous','resolving_generated','resolving_not_generated');
create function public.guard_generation_dispatch_marker() returns trigger language plpgsql set search_path = pg_catalog as $$
begin
 if tg_op = 'DELETE' then raise exception 'generation_dispatch_markers rows are never deleted' using errcode='23514'; end if;
 if new.tenant_id <> old.tenant_id or new.job_id <> old.job_id or new.generation_id <> old.generation_id or new.created_at <> old.created_at then
  raise exception 'generation_dispatch_markers identity is immutable' using errcode='23514'; end if;
 if old.evidence_ref is not null and new.evidence_ref is distinct from old.evidence_ref then
  raise exception 'generation_dispatch_markers evidence_ref is write-once' using errcode='23514'; end if;
 if new.state = old.state then return new; end if;
 if not ((old.state='dispatching' and new.state in ('accepted','rejected','ambiguous','resolving_generated','resolving_not_generated'))
      or (old.state='ambiguous' and new.state in ('resolving_generated','resolving_not_generated'))
      or (old.state='resolving_generated' and new.state='resolved_generated')
      or (old.state='resolving_not_generated' and new.state='resolved_not_generated')
      or (old.state='accepted' and new.state='resolved_generated')) then
  raise exception 'illegal generation_dispatch_markers transition % -> %', old.state, new.state using errcode='23514'; end if;
 return new;
end $$;
create trigger generation_dispatch_markers_guard before update or delete on public.generation_dispatch_markers for each row execute function public.guard_generation_dispatch_marker();
alter table public.generation_dispatch_markers enable row level security;
revoke all on public.generation_dispatch_markers from public;
do $permissions$
declare r text;
begin
 foreach r in array array['anon','authenticated','service_role'] loop
  if exists(select 1 from pg_roles where rolname=r) then execute format('revoke all on public.generation_dispatch_markers from %I',r); end if;
 end loop;
end $permissions$;
commit;
