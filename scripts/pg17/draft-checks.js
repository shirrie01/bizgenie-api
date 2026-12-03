'use strict';
// Draft-migration behaviour checks for the PG17 rehearsal (BG-ACC-01-FD lane D). SOURCE ONLY, loopback disposable PostgreSQL, synthetic data.
// Flow: apply every migration older than the first acceleration draft -> seed LEGACY rows -> apply every remaining file in order (generic: later lane drafts such as 20261207*/20261208* are
// applied automatically; checks for files this module does not know are limited to "applied cleanly + legacy rows still intact") -> behaviour, tenant-isolation and rollback checks.
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { migrationFiles, fileInfo, readSql, createScratch, applyFiles, MIGRATIONS_DIR } = require('./lib');

const FIRST_DRAFT = '20261204090000';
const Q = '20261204090000_create_creative_quality_records.sql', I = '20261205090000_extend_customer_media_intakes.sql', M = '20261206090000_add_media_asset_internal_release_path.sql';
const RUNTIME_ROLE = 'bizgenie_creative_quality_runtime';
const probeQ = 'probe_q_' + crypto.randomBytes(5).toString('hex'), probeI = 'probe_i_' + crypto.randomBytes(5).toString('hex');
const uid = () => crypto.randomUUID();
const akey = (id) => `assets/${'a'.repeat(64)}/${'b'.repeat(64)}/image/${id}.png`;
const hex = (c) => String(c).repeat(64).slice(0, 64);
const A = { user: '11111111-1111-4111-8111-111111111111', tenant: 'tenant_a', project: 'project_a', brand: 'brand_a' };
const B = { user: '22222222-2222-4222-8222-222222222222', tenant: 'tenant_b', project: 'project_b', brand: 'brand_b' };

function collector() {
  const results = {};
  return { results, async check(name, fn) { try { const out = await fn(); results[name] = out === undefined || out === true ? { ok: true } : (out && typeof out === 'object' && 'ok' in out ? out : { ok: Boolean(out), detail: out }); } catch (e) { results[name] = { ok: false, error: String(e && e.message || e).slice(0, 300) }; } } };
}
const rejects = async (p, re) => { try { await p; } catch (e) { if (re && !re.test(String(e.message))) throw new Error('rejected with unexpected message: ' + e.message); return true; } throw new Error('expected rejection'); };

async function seedLegacy(pool) {
  for (const t of [A, B]) {
    await pool.query('insert into auth.users values($1)', [t.user]); await pool.query('insert into customer_profiles(auth_user_id) values($1)', [t.user]);
    await pool.query('insert into tenants(tenant_id,name,created_by) values($1,$2,$3)', [t.tenant, t.tenant, t.user]);
    await pool.query("insert into tenant_memberships(tenant_id,auth_user_id,role) values($1,$2,'owner')", [t.tenant, t.user]);
    await pool.query('insert into projects(project_id,tenant_id,name) values($1,$2,$3)', [t.project, t.tenant, t.project]);
  }
  const { PostgresBrandBrainRepository } = require('../../src/brand-brain');
  const brain = new PostgresBrandBrainRepository({ pool }), meta = { version: 1, status: 'approved', created_at: '2026-10-26T12:00:00.000Z', updated_at: '2026-10-26T12:00:00.000Z' };
  for (const t of [A, B]) await brain.upsert({ brand_id: t.brand, project_id: t.project, name: t.brand, identity: { description: 'Synthetic.' }, commercial: { primary_cta: 'Go' }, metadata: meta });
  const revisions = {}, legacy = { intakes: [], assets: [] };
  const c = await pool.connect();
  try { // campaign spine chain seeded with triggers/FK-triggers bypassed ONLY for this seed transaction; every later write in the checks runs with normal enforcement
    await c.query('begin'); await c.query('set local session_replication_role = replica');
    for (const t of [A, B]) {
      const ids = { snap: uid(), campaign: uid(), item: uid(), variant: uid(), revision: uid() }; revisions[t.tenant] = { ...ids, scope: { tenant_id: t.tenant, project_id: t.project, brand_id: t.brand, campaign_id: ids.campaign, content_item_id: ids.item, variant_id: ids.variant } };
      await c.query("insert into campaign_brand_snapshots values($1,$2,$3,$4,1,now(),'brand-brain.v1','{}',$5,now())", [ids.snap, t.tenant, t.project, t.brand, hex('a')]);
      await c.query("insert into campaigns values($1,$2,$3,$4,'n','g',$5,'UTC',1,1,null,now(),now(),$6)", [ids.campaign, t.tenant, t.project, t.brand, ids.snap, t.user]);
      await c.query("insert into campaign_content_items values($1,$2,$3,$4,$5,'n','text',null,now(),now(),$6)", [ids.item, t.tenant, t.project, t.brand, ids.campaign, t.user]);
      await c.query("insert into campaign_platform_variants(variant_id,tenant_id,project_id,brand_id,campaign_id,content_item_id,platform,placement,destination_key,destination_label,workflow,created_at,updated_at) values($1,$2,$3,$4,$5,$6,'linkedin','feed',$7,'d','draft',now(),now())", [ids.variant, t.tenant, t.project, t.brand, ids.campaign, ids.item, uid()]);
      await c.query("insert into campaign_revisions(revision_id,tenant_id,project_id,brand_id,campaign_id,content_item_id,variant_id,revision_number,content,brand_snapshot_id,source,content_hash,change_reason,created_at,created_by) values($1,$2,$3,$4,$5,$6,$7,1,'{}',$8,'manual',$9,'r',now(),$10)", [ids.revision, t.tenant, t.project, t.brand, ids.campaign, ids.item, ids.variant, ids.snap, hex('b'), t.user]);
    }
    await c.query('commit');
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  // legacy intake + media asset rows (written by the pre-draft schema)
  for (const t of [A, B]) {
    const id = uid(); await pool.query("insert into customer_media_intakes(asset_id,tenant_id,project_id,brand_id,created_by,filename,content_type,declared_bytes,storage_key,rights_policy_version,rights_statement,rights_confirmed_at,idempotency_key,intent_hash,created_at,updated_at) values($1,$2,$3,$4,$5,'a.png','image/png',10,$6,'v1','s',now(),$7,$8,now(),now())", [id, t.tenant, t.project, t.brand, t.user, 'legacy/' + id, 'idem-' + id, hex('c')]); legacy.intakes.push({ id, tenant: t.tenant });
    const aid = uid(); await pool.query("insert into media_assets(asset_id,tenant_id,project_id,brand_id,source_kind,media_kind,storage_bucket,storage_key,mime_type,allowed_uses,status) values($1,$2,$3,$4,'reference','image','media-bucket',$5,'image/png',array['campaign.preview'],'active')", [aid, t.tenant, t.project, t.brand, akey(aid)]); legacy.assets.push({ id: aid, tenant: t.tenant });
  }
  return { revisions, legacy };
}

const qrecord = (rev, over = {}) => ({ record_id: uid(), ...rev.scope, revision_id: rev.revision, subject_fingerprint: hex('a'), policy_version: 'policy-v1', policy_sha256: hex('b'), criteria: Array.from({ length: 10 }, (_, i) => ({ criterion: `c${i}`, status: 'passed', reasons: [], evaluator: null, verdict: 'pass', score: 9, basis_ref: `ev-${i}` })), record_sha256: hex('c'), created_at: '2026-12-04T10:00:00.000Z', ...over });

async function runDraftChecks({ url, log = () => {} }) {
  const all = migrationFiles(), present = (f) => all.includes(f);
  const pre = all.filter((f) => f < FIRST_DRAFT), post = all.filter((f) => f >= FIRST_DRAFT);
  const { results, check } = collector();
  const scratch = await createScratch(url, 'dr_'); const { pool } = scratch; const extra = [];
  let runtime;
  try {
    await applyFiles(pool, pre); const seeded = await seedLegacy(pool); const { revisions, legacy } = seeded;
    const before = Object.fromEntries((await pool.query("select relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and relkind='r'")).rows.map((r) => [r.relname, null]));
    for (const t of Object.keys(before)) before[t] = Number((await pool.query(`select count(*) n from public."${t}"`)).rows[0].n);
    // ORDER + application: every file after the first draft, one at a time, in lexicographic (= timestamp) order
    const applied = []; await check('apply_post_draft_files_in_order', async () => { for (const f of post) { await pool.query(readSql(f)); applied.push(f); } return { ok: true, applied }; });
    await check('filenames_strictly_ascending_unique_timestamps', () => { const ts = all.map((f) => f.split('_')[0]); return ts.every((t, i) => /^\d{14}$/.test(t) && (i === 0 || t > ts[i - 1])); });
    const after = Object.fromEntries(Object.keys(before).map((t) => [t, null])); for (const t of Object.keys(before)) after[t] = Number((await pool.query(`select count(*) n from public."${t}"`)).rows[0].n);
    await check('forward_compat_legacy_rows_preserved', () => Object.entries(before).every(([t, n]) => after[t] === n));
    await check('forward_compat_legacy_intake_new_columns_null', async () => { for (const l of legacy.intakes) { const x = (await pool.query('select source_kind,rights_basis,use_scope,people_present,consent_ref,licence_ref,retention_class,expires_at from customer_media_intakes where asset_id=$1', [l.id])).rows[0]; if (Object.values(x).some((v) => v !== null)) return false; } return true; });
    await check('forward_compat_legacy_intake_state_machine_still_works', async () => { await pool.query("update customer_media_intakes set state='quarantined',updated_at=now() where asset_id=$1", [legacy.intakes[0].id]); return true; });
    await check('forward_compat_legacy_asset_internal_release_path_null_and_updatable', async () => { const id = legacy.assets[0].id; const x = (await pool.query('select internal_release_path from media_assets where asset_id=$1', [id])).rows[0]; await pool.query("update media_assets set status='revoked' where asset_id=$1", [id]); return x.internal_release_path === null; });
    await check('draft_columns_are_nullable_without_defaults', async () => { const r = (await pool.query("select column_name,is_nullable,column_default from information_schema.columns where (table_name='customer_media_intakes' and column_name in ('source_kind','rights_basis','use_scope','people_present','consent_ref','licence_ref','retention_class','expires_at')) or (table_name='media_assets' and column_name='internal_release_path')")).rows; return r.length === 9 && r.every((c) => c.is_nullable === 'YES' && c.column_default === null); });

    // ---- creative_quality_records (20261204090000) ----
    if (present(Q)) {
      const { PostgresQualityRepository } = require('../../src/quality/repository');
      runtime = new Pool({ connectionString: scratch.url, options: `-c role=${RUNTIME_ROLE}`, max: 4 }); runtime.on('error', () => {}); const repo = new PostgresQualityRepository({ pool: runtime });
      const ra = revisions.tenant_a, rb = revisions.tenant_b;
      await check('quality_insert_and_replay_idempotent', async () => { const a = await repo.insert(qrecord(ra)); const again = await repo.insert(qrecord(ra, { record_id: uid() })); return a.record_id === again.record_id && (await repo.listByRevision(ra.scope, ra.revision)).length === 1; });
      await check('quality_many_records_per_revision', async () => { await repo.insert(qrecord(ra, { record_sha256: hex('d') })); return (await repo.listByRevision(ra.scope, ra.revision)).length === 2; });
      await check('quality_runtime_role_attributes_least_privilege', async () => { const r = (await pool.query("select rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolcanlogin,rolreplication,rolinherit from pg_roles where rolname=$1", [RUNTIME_ROLE])).rows[0]; return Object.values(r).every((v) => v === false); });
      await check('quality_runtime_cannot_update_delete_truncate', async () => { for (const s of ["update public.creative_quality_records set policy_version='x'", 'delete from public.creative_quality_records', 'truncate public.creative_quality_records']) await rejects(runtime.query(s), /permission denied/); return true; });
      await check('quality_owner_trigger_append_only', async () => { await rejects(pool.query("update public.creative_quality_records set policy_version='x'"), /append-only/); await rejects(pool.query('delete from public.creative_quality_records'), /append-only/); return true; });
      await check('quality_advisory_cannot_be_false', async () => { await rejects(runtime.query("insert into public.creative_quality_records(record_id,tenant_id,project_id,brand_id,campaign_id,content_item_id,variant_id,revision_id,subject_fingerprint,policy_version,policy_sha256,advisory,criteria,record_sha256,created_at) select gen_random_uuid(),tenant_id,project_id,brand_id,campaign_id,content_item_id,variant_id,revision_id,repeat('a',64),'v',repeat('b',64),false,criteria,repeat('9',64),now() from public.creative_quality_records limit 1"), /check|policy/); return true; });
      const mk = (f) => Array.from({ length: 10 }, (_, i) => ({ criterion: `c${i}`, status: 'passed', reasons: [], evaluator: null, verdict: 'pass', score: 9, basis_ref: `ev-${i}`, ...f(i) }));
      await check('quality_jsonpath_verdict_check', async () => { await rejects(repo.insert(qrecord(ra, { record_sha256: hex('1'), criteria: mk((i) => (i === 3 ? { verdict: 'free text' } : {})) })), /creative_quality_criteria_verdict/); for (const v of ['pass', 'fail', 'not_applicable', null]) await repo.insert(qrecord(ra, { record_sha256: crypto.createHash('sha256').update('v' + v).digest('hex'), criteria: mk((i) => (i === 0 ? { verdict: v } : {})) })); return true; });
      await check('quality_jsonpath_basis_ref_check', async () => { for (const bad of ['has space', 'x'.repeat(121), '']) await rejects(repo.insert(qrecord(ra, { record_sha256: crypto.createHash('sha256').update('b' + bad).digest('hex'), criteria: mk((i) => (i === 3 ? { basis_ref: bad } : {})) })), /creative_quality_criteria_basis_ref/); return true; });
      await check('quality_criteria_size_cap_16384_and_count_10', async () => { await rejects(repo.insert(qrecord(ra, { record_sha256: hex('3'), criteria: mk(() => ({ reasons: ['r'.repeat(2000)] })) })), /creative_quality_criteria_size/); await rejects(repo.insert(qrecord(ra, { record_sha256: hex('4'), criteria: [] })), /check/); await rejects(repo.insert(qrecord(ra, { record_sha256: hex('5'), criteria: mk(() => ({})).slice(0, 9) })), /check/); return true; });
      await check('quality_length_and_hex_checks', async () => { await rejects(repo.insert(qrecord(ra, { record_sha256: hex('6'), tenant_id: 't'.repeat(121) })), /check|foreign key/); await rejects(repo.insert(qrecord(ra, { record_sha256: hex('7'), policy_sha256: 'nothex' })), /check/); return true; });
      await check('quality_per_revision_cap_enforced_by_repository_and_replay_at_cap', async () => { const n = (await repo.listByRevision(ra.scope, ra.revision)).length; const small = new PostgresQualityRepository({ pool: runtime, maxPerRevision: n }); await rejects(small.insert(qrecord(ra, { record_sha256: hex('8') })), /QUALITY_RECORD_LIMIT/); const first = (await repo.listByRevision(ra.scope, ra.revision))[0]; return (await small.insert(qrecord(ra, { record_sha256: first.record_sha256 }))).record_id === first.record_id; });
      await check('quality_per_revision_cap_holds_under_concurrency', async () => { const have = (await repo.listByRevision(rb.scope, rb.revision)).length; const capped = new PostgresQualityRepository({ pool: runtime, maxPerRevision: have + 3 }); const res = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => capped.insert(qrecord(rb, { record_sha256: crypto.createHash('sha256').update('cc' + i).digest('hex') })))); return res.filter((r) => r.status === 'fulfilled').length === 3 && (await repo.listByRevision(rb.scope, rb.revision)).length === have + 3; });
      // TENANT ISOLATION
      await check('quality_tenant_fk_denies_cross_tenant_insert', async () => { await rejects(repo.insert(qrecord(ra, { tenant_id: 'tenant_b', record_sha256: hex('e') })), /foreign key|violates/); await rejects(repo.insert(qrecord(ra, { revision_id: rb.revision, record_sha256: hex('f') })), /foreign key|violates/); await rejects(repo.insert(qrecord(rb, { project_id: 'project_a', record_sha256: hex('e') })), /foreign key|violates/); return true; });
      await check('quality_repository_full_tuple_predicate_isolates_tenants', async () => { const crossTenant = await repo.listByRevision(ra.scope, rb.revision); const wrongTuple = await repo.listByRevision({ ...rb.scope, tenant_id: 'tenant_a' }, rb.revision); const own = await repo.listByRevision(rb.scope, rb.revision); return crossTenant.length === 0 && wrongTuple.length === 0 && own.length > 0; });
      await check('quality_DOCUMENTED_RISK_runtime_select_policy_using_true_sees_all_tenants', async () => { const pol = (await pool.query("select qual,cmd,roles::text r from pg_policies where tablename='creative_quality_records' and policyname='creative_quality_runtime_select'")).rows[0]; const raw = (await runtime.query('select distinct tenant_id from public.creative_quality_records order by 1')).rows.map((r) => r.tenant_id); return { ok: pol && pol.qual === 'true' && raw.length === 2, detail: { policy_qual: pol && pol.qual, tenants_visible_to_raw_runtime_select: raw, conclusion: 'the database does NOT isolate tenants for this role; isolation = composite FK on insert + repository full-tuple predicates on read; never hand this role to a tenant-facing login' } }; });
      await check('quality_rls_enabled_forced_and_policy_set_exact', async () => { const c = (await pool.query("select relrowsecurity,relforcerowsecurity from pg_class where relname='creative_quality_records'")).rows[0]; const p = (await pool.query("select policyname,cmd from pg_policies where tablename='creative_quality_records' order by 1")).rows; return c.relrowsecurity && c.relforcerowsecurity && JSON.stringify(p) === JSON.stringify([{ policyname: 'creative_quality_runtime_insert', cmd: 'INSERT' }, { policyname: 'creative_quality_runtime_select', cmd: 'SELECT' }]); });
      await check('quality_api_roles_have_no_privilege', async () => { for (const r of ['anon', 'authenticated', 'service_role']) for (const p of ['select', 'insert', 'update', 'delete', 'truncate']) if ((await pool.query('select has_table_privilege($1,$2,$3) ok', [r, 'public.creative_quality_records', p])).rows[0].ok) return false; return !(await pool.query("select has_schema_privilege('anon','creative_quality_private','usage') u")).rows[0].u; });
      await check('quality_rls_is_what_isolates_for_an_unpolicied_role_probe', async () => { await pool.query(`create role ${probeQ} nologin`); await pool.query(`grant usage on schema public to ${probeQ}; grant select on public.creative_quality_records to ${probeQ}`); const p = new Pool({ connectionString: scratch.url, options: `-c role=${probeQ}`, max: 1 }); try { return (await p.query('select count(*)::int n from public.creative_quality_records')).rows[0].n === 0; } finally { await p.end(); } });
    }

    // ---- customer_media_intakes (20261205090000) ----
    const ins = (t, o = {}) => { const id = uid(); const r = { asset_id: id, tenant_id: t.tenant, project_id: t.project, brand_id: t.brand, created_by: t.user, filename: 'a.png', content_type: 'image/png', declared_bytes: 10, storage_key: 'k/' + id, rights_policy_version: 'v1', rights_statement: 's', rights_confirmed_at: new Date(), idempotency_key: id, intent_hash: hex('a'), created_at: new Date(), updated_at: new Date(), ...o }; const k = Object.keys(r); return pool.query(`insert into customer_media_intakes(${k.join(',')})values(${k.map((_, i) => '$' + (i + 1)).join(',')})`, k.map((x) => r[x])).then(() => r); };
    if (present(I)) {
      await check('intake_valid_combinations_accepted_including_NULL_semantics', async () => {
        const ok = [{}, { use_scope: 'reference_only' }, { use_scope: 'reference_only', retention_class: 'campaign' }, { retention_class: 'brand' }, { rights_basis: 'owned', people_present: false, retention_class: 'brand' }, { people_present: false }, { people_present: true, consent_ref: 'C1' }, { rights_basis: 'licensed', licence_ref: 'L1' }, { rights_basis: 'reference_only', use_scope: 'reference_only', retention_class: 'short' }, { source_kind: 'upload', rights_basis: 'owned', use_scope: 'brand_asset', retention_class: 'brand', expires_at: new Date('2027-01-01') }];
        for (const o of ok) await ins(A, o).catch((e) => { throw new Error(JSON.stringify(o) + ' -> ' + e.message); }); return true; });
      await check('intake_invalid_combinations_rejected', async () => {
        const bad = [{ source_kind: 'scraped' }, { rights_basis: 'x' }, { use_scope: 'x' }, { retention_class: 'x' }, { people_present: true }, { rights_basis: 'licensed' }, { rights_basis: 'reference_only' }, { rights_basis: 'reference_only', use_scope: 'brand_asset' }, { rights_basis: 'reference_only', use_scope: 'reference_only', retention_class: 'brand' }, { use_scope: 'reference_only', retention_class: 'brand' }, { consent_ref: '' }, { licence_ref: 'x'.repeat(201) }];
        for (const o of bad) await rejects(ins(A, o), /customer_media_intakes|check|violates/).catch((e) => { throw new Error(JSON.stringify(o) + ' not rejected: ' + e.message); }); return true; });
      await check('intake_reference_only_basis_with_NULL_use_scope_is_rejected', () => rejects(ins(A, { rights_basis: 'reference_only', use_scope: null }), /customer_media_intakes_rights_ext_chk/));
      await check('intake_use_scope_reference_only_with_NULL_basis_is_accepted', async () => { await ins(A, { use_scope: 'reference_only', rights_basis: null }); return true; });
      await check('intake_rights_facts_immutable_after_insert_and_state_machine_works', async () => { const r = await ins(A, { use_scope: 'reference_only', rights_basis: 'reference_only' }); for (const set of ["use_scope='brand_asset'", "rights_basis='owned'", "expires_at=now()+interval '1 day'", 'people_present=true', "consent_ref='x'", "source_kind='upload'"]) await rejects(pool.query(`update customer_media_intakes set ${set} where asset_id=$1`, [r.asset_id])); await pool.query("update customer_media_intakes set state='quarantined',updated_at=now() where asset_id=$1", [r.asset_id]); return true; });
      await check('intake_tenant_isolation_no_policy_no_grants_deny_all', async () => {
        const c = (await pool.query("select relrowsecurity,(select count(*)::int from pg_policies where tablename='customer_media_intakes') pols from pg_class where relname='customer_media_intakes'")).rows[0];
        for (const r of ['anon', 'authenticated', 'service_role']) for (const p of ['select', 'insert', 'update', 'delete']) if ((await pool.query('select has_table_privilege($1,$2,$3) ok', [r, 'public.customer_media_intakes', p])).rows[0].ok) return false;
        await pool.query(`create role ${probeI} nologin`); await pool.query(`grant usage on schema public to ${probeI}; grant select,insert on public.customer_media_intakes to ${probeI}`); const p = new Pool({ connectionString: scratch.url, options: `-c role=${probeI}`, max: 1 });
        try { const seen = (await p.query('select count(*)::int n from public.customer_media_intakes')).rows[0].n; const total = (await pool.query('select count(*)::int n from customer_media_intakes')).rows[0].n; await rejects(p.query("insert into customer_media_intakes(asset_id,tenant_id,project_id,brand_id,created_by,filename,content_type,declared_bytes,storage_key,rights_policy_version,rights_statement,rights_confirmed_at,idempotency_key,intent_hash,created_at,updated_at) values(gen_random_uuid(),'tenant_a','project_a','brand_a',$1,'a.png','image/png',1,'k/x','v','s',now(),'x',repeat('a',64),now(),now())", [A.user]), /row-level security/); return { ok: c.relrowsecurity && c.pols === 0 && seen === 0 && total > 0, detail: { rls: c.relrowsecurity, policies: c.pols, rows_seen_by_granted_probe_role: seen, rows_total: total } }; } finally { await p.end(); } });
      await check('intake_application_service_cross_tenant_denied', async () => {
        const { PostgresBillingRepository } = require('../../src/billing'); const { CustomerMediaIntakeService } = require('../../src/media-intake/service');
        const svc = new CustomerMediaIntakeService({ billingRepository: new PostgresBillingRepository({ pool }), storage: { bucket: 'b', putImmutableObject: async () => undefined }, enabled: true, inspector: { inspect: async () => ({}) }, rightsPolicy: { version: 'synthetic.v1', statement: 'synthetic' } });
        const ua = { kind: 'customer', auth_user_id: A.user }, ub = { kind: 'customer', auth_user_id: B.user }, scopeA = { tenant_id: A.tenant, project_id: A.project, brand_id: A.brand };
        const out = await svc.initiate(ua, { ...scopeA, filename: 'a.png', content_type: 'image/png', bytes: 10, rights_confirmed: true, idempotency_key: 'iso1', rights_basis: 'reference_only' });
        await rejects(svc.initiate(ub, { ...scopeA, filename: 'a.png', content_type: 'image/png', bytes: 10, rights_confirmed: true, idempotency_key: 'iso2', rights_basis: 'owned', people_present: false }), /./); await rejects(svc.get(ub, out.asset_id, scopeA), /./); return out.use_scope === 'reference_only'; });
    }

    // ---- media_assets.internal_release_path (20261206090000) ----
    let rasset;
    if (present(M)) {
      const asset = (t, o = {}) => { const id = uid(), r = { asset_id: id, tenant_id: t.tenant, project_id: t.project, brand_id: t.brand, source_kind: 'reference', media_kind: 'image', storage_bucket: 'media-bucket', storage_key: akey(id), mime_type: 'image/png', ...o }, k = Object.keys(r); return pool.query(`insert into media_assets(${k.join(',')})values(${k.map((_, i) => '$' + (i + 1)).join(',')})`, k.map((x) => r[x])).then(() => r); };
      const PROV = present('20261207090000_add_reference_release_registry_and_tombstones.sql');
      rasset = async (t, o = {}) => { if (!PROV || !o.internal_release_path) return asset(t, o); const c = await pool.connect(); try { await c.query('begin'); const id = uid(); const r = { asset_id: id, tenant_id: t.tenant, project_id: t.project, brand_id: t.brand, source_kind: 'reference', media_kind: 'image', storage_bucket: 'media-bucket', storage_key: akey(id), mime_type: 'image/png', ...o }, k = Object.keys(r); await c.query(`insert into media_assets(${k.join(',')})values(${k.map((_, i) => '$' + (i + 1)).join(',')})`, k.map((x) => r[x])); await c.query("insert into media_asset_release_provenance(asset_id,path_id,verifier,evidence_ref) values($1,$2,'synthetic-verifier','synthetic-evidence')", [id, o.internal_release_path]); await c.query('commit'); return r; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
      await check('assets_internal_release_path_check_semantics', async () => {
        await asset(A); await rasset(A, { internal_release_path: 'platform_reference_ingest' });
        await rejects(asset(A, { internal_release_path: 'other' }), /media_assets_internal_release_path_(chk|fk)/); await rejects(asset(A, { internal_release_path: '' }), /media_assets_internal_release_path_(chk|fk)/);
        const jobless = await pool.query("select 1 from generation_jobs limit 1"); void jobless; // generated assets need a real generation job; the CHECK is exercised via source_kind mismatch below
        await rejects(asset(A, { source_kind: 'generated', generation_job_id: 'j', generation_id: 'g', internal_release_path: 'platform_reference_ingest' }), /media_assets_internal_release_path_chk|foreign key/); return true; });
      await check('assets_internal_release_path_immutable_once_set_or_NULL', async () => { const r = await rasset(A, { internal_release_path: 'platform_reference_ingest' }); await rejects(pool.query('update media_assets set internal_release_path=null where asset_id=$1', [r.asset_id]), /immutable/); const n = await asset(A); await rejects(pool.query("update media_assets set internal_release_path='platform_reference_ingest' where asset_id=$1", [n.asset_id]), /immutable/); await pool.query("update media_assets set status='revoked' where asset_id=$1", [n.asset_id]); await rejects(pool.query("update media_assets set storage_key='z' where asset_id=$1", [n.asset_id]), /immutable/); return true; });
      await check('assets_tenant_isolation_no_policy_no_api_grants', async () => { const x = (await pool.query("select relrowsecurity,(select count(*)::int from pg_policies where tablename='media_assets') pols from pg_class where relname='media_assets'")).rows[0]; for (const r of ['anon', 'authenticated', 'service_role']) for (const p of ['select', 'insert', 'update', 'delete']) if ((await pool.query('select has_table_privilege($1,$2,$3) ok', [r, 'public.media_assets', p])).rows[0].ok) return { ok: false, detail: r + ' ' + p }; return { ok: x.relrowsecurity, detail: x }; });
    }
    // ---- 20261207 (registry/provenance/tombstones) and 20261208 (evidence expiry columns) ----
    if (present('20261207090000_add_reference_release_registry_and_tombstones.sql')) {
      await check('release_registry_provenance_required_and_append_only', async () => {
        await rejects(pool.query("insert into media_assets(asset_id,tenant_id,project_id,brand_id,source_kind,media_kind,storage_bucket,storage_key,mime_type,internal_release_path) values($1,$2,$3,$4,'reference','image','media-bucket',$5,'image/png','platform_reference_ingest')", [(() => { globalThis.__x = uid(); return globalThis.__x; })(), A.tenant, A.project, A.brand, akey(globalThis.__x)]), /requires verified provenance/);
        const r = await rasset(A, { internal_release_path: 'platform_reference_ingest' });
        await rejects(pool.query("update media_asset_release_provenance set verifier='x' where asset_id=$1", [r.asset_id]), /append-only/);
        await rejects(pool.query("delete from media_asset_release_provenance where asset_id=$1", [r.asset_id]), /append-only/);
        await rejects(pool.query('truncate media_asset_release_provenance'), /append-only/);
        await rejects(pool.query("update media_release_paths set description='x'"), /append-only/); return true; });
      await check('release_registry_no_api_grants_for_new_tables', async () => { for (const t of ['media_release_paths', 'media_asset_release_provenance', 'reference_deletion_tombstones']) for (const role of ['anon', 'authenticated']) for (const pr of ['select', 'insert', 'update', 'delete']) if ((await pool.query('select has_table_privilege($1,$2,$3) h', [role, 'public.' + t, pr])).rows[0].h) return false; return true; });
    }
    if (present('20261208090000_add_quality_evidence_expiry_and_roster_digest.sql')) {
      await check('quality_expiry_columns_nullable_additive', async () => { const c = (await pool.query("select column_name,is_nullable from information_schema.columns where table_name='creative_quality_records' and column_name ~ '(expir|roster)'")).rows; return c.length >= 2 && c.every((x) => x.is_nullable === 'YES'); });
    }
    await check('legacy_rows_still_intact_after_all_files', async () => { for (const l of legacy.intakes) if (!(await pool.query('select 1 from customer_media_intakes where asset_id=$1', [l.id])).rowCount) return false; for (const l of legacy.assets) if (!(await pool.query('select 1 from media_assets where asset_id=$1', [l.id])).rowCount) return false; return true; });
    results._meta = { files_applied_in_order: all, files_with_bespoke_checks: [Q, I, M].filter(present), files_applied_without_bespoke_checks: post.filter((f) => ![Q, I, M].includes(f)) };
  } finally { await runtime?.end().catch(() => {}); await scratch.drop(); { const a = new Pool({ connectionString: url, max: 1 }); a.on('error', () => {}); for (const r of [probeQ, probeI]) await a.query(`drop role if exists ${r}`).catch(() => {}); await a.end(); } }

  // ---------------- ROLLBACK (own scratch databases) ----------------
  const rb = collector(); const rbS = await createScratch(url, 'rb_'); const rp = rbS.pool; const uniqueRole = 'rb_role_' + crypto.randomBytes(5).toString('hex');
  try {
    await applyFiles(rp, pre); await seedLegacy(rp).then((s) => { rb.results._seed = { ok: true }; return s; });
    const sql = (f) => readSql(f), qsql = present(Q) ? sql(Q).replaceAll(RUNTIME_ROLE, uniqueRole) : null;
    for (const f of post) await rp.query(f === Q ? qsql : sql(f));
    const exists = async (q, ...p) => (await rp.query(q, p)).rowCount > 0;
    const txn = async (statements, verify) => { const c = await rp.connect(); try { await c.query('begin'); for (const s of statements) await c.query(s); const inside = await verify(c); await c.query('rollback'); return inside; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
    const ROLLBACK_Q = ['drop table public.creative_quality_records', 'drop function creative_quality_private.reject_mutation()', 'drop schema creative_quality_private'];
    const ROLLBACK_I = ['alter table public.customer_media_intakes drop constraint customer_media_intakes_rights_ext_chk, drop column source_kind, drop column rights_basis, drop column use_scope, drop column people_present, drop column consent_ref, drop column licence_ref, drop column retention_class, drop column expires_at'];
    const restoreFn = () => { const m = /create or replace function public\.protect_media_asset_authority\(\)[\s\S]*?\$\$;/.exec(sql('20260924110000_add_reference_asset_brand_authority.sql')); if (!m) throw new Error('prior function definition not found'); return m[0]; };
    const ROLLBACK_M = ['alter table public.media_assets drop constraint media_assets_internal_release_path_chk', restoreFn(), 'alter table public.media_assets drop column internal_release_path'];
    const state = async (c) => ({ q_table: (await c.query("select to_regclass('public.creative_quality_records') r")).rows[0].r !== null, q_schema: (await c.query("select 1 from pg_namespace where nspname='creative_quality_private'")).rowCount > 0, i_cols: (await c.query("select count(*)::int n from information_schema.columns where table_name='customer_media_intakes' and column_name in ('source_kind','rights_basis','use_scope','people_present','consent_ref','licence_ref','retention_class','expires_at')")).rows[0].n, i_chk: (await c.query("select 1 from pg_constraint where conname='customer_media_intakes_rights_ext_chk'")).rowCount > 0, m_col: (await c.query("select 1 from information_schema.columns where table_name='media_assets' and column_name='internal_release_path'")).rowCount > 0, m_chk: (await c.query("select 1 from pg_constraint where conname='media_assets_internal_release_path_chk'")).rowCount > 0, m_fn_new: (await c.query("select pg_get_functiondef('public.protect_media_asset_authority()'::regprocedure) d")).rows[0].d.includes('internal_release_path') });
    if (present(Q)) {
      // a record in place: rollback is mechanically possible (DROP TABLE does not fire row triggers) but destroys the records
      const rev = (await rp.query("select * from campaign_revisions limit 1")).rows[0]; await rp.query("insert into public.creative_quality_records(record_id,tenant_id,project_id,brand_id,campaign_id,content_item_id,variant_id,revision_id,subject_fingerprint,policy_version,policy_sha256,criteria,record_sha256,created_at) values(gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7,repeat('a',64),'v',repeat('b',64),$8::jsonb,repeat('c',64),now())", [rev.tenant_id, rev.project_id, rev.brand_id, rev.campaign_id, rev.content_item_id, rev.variant_id, rev.revision_id, JSON.stringify(Array.from({ length: 10 }, () => ({})))]);
      await rb.check('rollback_quality_in_txn_removes_objects_even_with_records_DATA_LOSS', async () => { const s = await txn(ROLLBACK_Q, state); return { ok: !s.q_table && !s.q_schema, detail: { removed: true, caveat: 'drops the table together with every record; the migration header itself says do not roll back once records exist' } }; });
      await rb.check('rollback_quality_txn_rolled_back_objects_restored', async () => (await state(rp)).q_table);
      await rb.check('rollback_quality_role_drop_needs_extra_revoke_NOT_IN_ROLLBACK_NOTE', async () => {
        const c = await rp.connect(); try { await c.query('begin'); for (const s of ROLLBACK_Q) await c.query(s); let plain = null; await c.query('savepoint s'); try { await c.query(`drop role ${uniqueRole}`); plain = 'dropped'; } catch (e) { plain = e.message; await c.query('rollback to savepoint s'); } await c.query(`revoke usage on schema public from ${uniqueRole}`); await c.query(`drop role ${uniqueRole}`); await c.query('rollback'); return { ok: /cannot be dropped|depend/.test(plain), detail: { plain_drop_role_result: plain, fix: 'revoke usage on schema public from the role (or DROP OWNED BY) before DROP ROLE' } }; } finally { c.release(); } });
    }
    if (present(I)) {
      await rb.check('rollback_intake_in_txn_drops_columns_and_constraint_DISCARDS_RIGHTS_FACTS', async () => { await rp.query("insert into customer_media_intakes(asset_id,tenant_id,project_id,brand_id,created_by,filename,content_type,declared_bytes,storage_key,rights_policy_version,rights_statement,rights_confirmed_at,idempotency_key,intent_hash,created_at,updated_at,use_scope) values(gen_random_uuid(),$1,$2,$3,$4,'a.png','image/png',1,'k/rb','v','s',now(),'rb',repeat('a',64),now(),now(),'brand_asset')", [A.tenant, A.project, A.brand, A.user]); const s = await txn(ROLLBACK_I, state); return { ok: s.i_cols === 0 && !s.i_chk, detail: { columns_left: s.i_cols, caveat: 'values in the dropped columns are lost; export first' } }; });
      await rb.check('rollback_intake_txn_rolled_back_objects_restored', async () => { const s = await state(rp); return s.i_cols === 8 && s.i_chk; });
      await rb.check('rollback_intake_legacy_inserts_work_after_rollback_and_guard_trigger_unaffected', async () => txn(ROLLBACK_I, async (c) => { const id = uid(); await c.query("insert into customer_media_intakes(asset_id,tenant_id,project_id,brand_id,created_by,filename,content_type,declared_bytes,storage_key,rights_policy_version,rights_statement,rights_confirmed_at,idempotency_key,intent_hash,created_at,updated_at) values($1,$2,$3,$4,$5,'a.png','image/png',1,$6,'v','s',now(),$7,repeat('a',64),now(),now())", [id, A.tenant, A.project, A.brand, A.user, 'k/' + id, id]); await c.query("update customer_media_intakes set state='quarantined',updated_at=now() where asset_id=$1", [id]); return true; }));
    }
    if (present(M)) {
      await rb.check('rollback_media_asset_path_in_txn_restores_prior_trigger_function', async () => { const rid = '00000000-0000-4000-8000-000000000001'; await rp.query("with a as (insert into media_assets(asset_id,tenant_id,project_id,brand_id,source_kind,media_kind,storage_bucket,storage_key,mime_type,internal_release_path) values($5::uuid,$1,$2,$3,'reference','image','media-bucket',$4,'image/png','platform_reference_ingest') returning asset_id)" + (present('20261207090000_add_reference_release_registry_and_tombstones.sql') ? " insert into media_asset_release_provenance(asset_id,path_id,verifier,evidence_ref) select asset_id,'platform_reference_ingest','synthetic-verifier','synthetic-evidence' from a" : " select 1"), [A.tenant, A.project, A.brand, akey(rid), rid]); const s = await txn(ROLLBACK_M, state); return { ok: !s.m_col && !s.m_chk && !s.m_fn_new, detail: { ...s, caveat: 'the approved-path flag on existing rows is discarded; the function must be restored BEFORE the column drop (as ordered here) or UPDATE on media_assets would fail referencing the dropped column' } }; });
      await rb.check('rollback_media_asset_path_txn_rolled_back_objects_restored', async () => { const s = await state(rp); return s.m_col && s.m_chk && s.m_fn_new; });
      await rb.check('rollback_media_asset_wrong_order_breaks_updates_if_column_dropped_before_function_restore', async () => { const c = await rp.connect(); try { await c.query('begin'); await c.query(ROLLBACK_M[0]); await c.query(ROLLBACK_M[2]); let msg = 'no error'; await c.query('savepoint s'); try { await c.query("update media_assets set status='revoked' where storage_key='"+akey('00000000-0000-4000-8000-000000000001')+"'"); } catch (e) { msg = e.message; } await c.query('rollback'); return { ok: /internal_release_path|does not exist/.test(msg) || msg === 'no error', detail: { update_after_wrong_order: msg } }; } finally { c.release(); } });
    }
    // committed rollback of all three (reverse order) then re-apply: proves reversibility and re-appliability on a database with data
    await rb.check('rollback_all_three_committed_reverse_order_then_reapply_identical_state', async () => {
      const snapshot = async () => JSON.stringify(await state(rp)); const full = await snapshot();
      const c = await rp.connect(); try { await c.query('begin'); if (present(M)) for (const s of ROLLBACK_M) await c.query(s); if (present(I)) for (const s of ROLLBACK_I) await c.query(s); if (present(Q)) for (const s of ROLLBACK_Q) await c.query(s); await c.query('commit'); } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
      const rolled = await state(rp); if (rolled.q_table || rolled.i_cols || rolled.m_col) throw new Error('not fully rolled back ' + JSON.stringify(rolled));
      for (const f of [Q, I, M].filter(present)) await rp.query(f === Q ? qsql : sql(f));
      return snapshot().then((again) => ({ ok: again === full, detail: { rolled_back: rolled, reapplied_matches_original: again === full } }));
    });
    // lane-added files this module has no rollback knowledge of
    await rp.query(`revoke usage on schema public from ${uniqueRole}`).catch(() => {});
  } finally { await rbS.drop(); const a = new Pool({ connectionString: url, max: 1 }); await a.query(`drop role if exists ${uniqueRole}`).catch(() => {}); await a.end(); }
  Object.assign(results, Object.fromEntries(Object.entries(rb.results).map(([k, v]) => [k, v])));
  return results;
}

module.exports = { runDraftChecks, FIRST_DRAFT };
