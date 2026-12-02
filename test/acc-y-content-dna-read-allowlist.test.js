'use strict';

// ACC-01 Lane Y: review condition E4 for Codex PR #290. Additive only.
//
// Pins exactly which fields the content-dna read returns. The response is a
// pass-through of the stored payload, which includes generation_profile.provider_model
// and source_assets (reference binding rows with sha256/generation). Neither is
// listed in docs/contracts/acc-01/intelligence-read.json. This test is an
// allow-list: it FAILS if the response (or the written payload) gains any field,
// so changing the surface is always a deliberate, reviewed act. See
// docs/engineering/acceleration/lanes/Y.md "E4 contract gap" for Codex to decide.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CreativeIntelligenceService, attachDna } = require('../src/creative-intelligence/service');

const contractPath = path.join(__dirname, '..', 'docs', 'contracts', 'acc-01', 'intelligence-read.json');

// Row columns selected by the read query.
const ROW_FIELDS = ['approval_id', 'campaign_id', 'created_at', 'dna_id', 'job_id', 'payload', 'revision_id', 'variant_id'];
// Fields the writer adds around the DNA body.
const WRAPPER_FIELDS = ['generation_profile', 'source_assets'];
const GENERATION_PROFILE_FIELDS = ['id', 'provider_model', 'version'];
const SOURCE_ASSET_FIELDS = ['asset_id', 'generation', 'media_kind', 'mime_type', 'sha256'];
// Fields NOT listed by the contract file today (the gap).
const UNDOCUMENTED = ['generation_profile.provider_model', 'source_assets', 'source_assets[].sha256', 'source_assets[].generation'];

const dnaBody = { creative_target: 'x', hook: 'h' };
const referenceBinding = { asset_id: 'a1', mime_type: 'image/png', media_kind: 'image', generation: 3, sha256: 'ab'.repeat(32) };

function privateSchemaRows(tables) {
  return tables.map((relname) => ({ relname, relkind: 'r', relrowsecurity: true, exposed: false }));
}
function triggerRows(names) {
  return names.map((tgname) => ({ tgname, relname: tgname.replace(/_immutable$/, '') }));
}

async function writtenPayload() {
  const calls = [];
  const client = {
    async query(sql, args) {
      if (sql.includes('pg_trigger')) return { rows: triggerRows(args[0]) };
      if (sql.includes('pg_class')) return { rows: privateSchemaRows(args[0]) };
      calls.push({ sql, args });
      return { rows: [] };
    },
  };
  await attachDna(client, {
    job_id: 'job', tenant_id: 't', project_id: 'p', brand_id: 'b',
    request: { campaign_id: 'c', variant_id: 'v' },
    profile: { id: 'prof', version: 2, provider_model: 'vendor-model-1', content_dna: dnaBody, creative_target: { content_item_id: 'ci' }, reference_bindings: [referenceBinding] },
  }, 'rev', { auth_user_id: 'u' }, new Date('2026-08-20T00:00:00Z'));
  const insert = calls.find((c) => c.sql.includes('insert into creative_content_dna'));
  assert.ok(insert, 'insert issued');
  return insert.args[9];
}

test('E4: content-dna read selects exactly the pinned row columns', async () => {
  let sql;
  const rows = [{ dna_id: 'd', job_id: 'j', campaign_id: 'c', variant_id: 'v', revision_id: 'r', payload: {}, created_at: 'now', approval_id: null }];
  const client = {
    async query(text, args) {
      if (text.includes('pg_trigger')) return { rows: triggerRows(args[0]) };
      if (text.includes('pg_class')) return { rows: privateSchemaRows(args[0]) };
      sql = text;
      return { rows };
    },
  };
  const svc = new CreativeIntelligenceService({
    enabled: true,
    billingRepository: { withTransaction: (fn) => fn(client) },
    socialService: { authorize: async () => {} },
  });
  const out = await svc.dna({ auth_user_id: 'u' }, { tenant_id: 't', project_id: 'p', brand_id: 'b' }, {});
  assert.deepEqual(Object.keys(out).sort(), ['contract_version', 'dna', 'next_cursor']);
  assert.equal(out.contract_version, 'content-dna-list.v1');
  assert.deepEqual(Object.keys(out.dna[0]).sort(), ROW_FIELDS);
  const select = sql.slice(sql.indexOf('select') + 6, sql.indexOf('from creative_content_dna d')).replace(/\(select[\s\S]*?limit 1\)\s*approval_id/, 'approval_id');
  const cols = select.split(',').map((s) => s.trim().replace(/^d\./, '')).filter(Boolean).sort();
  assert.deepEqual(cols, ROW_FIELDS, 'the SELECT list changed: update the allow-list deliberately');
});

test('E4: stored payload (returned whole by the read) is an allow-listed shape that includes provider_model and source_assets', async () => {
  const payload = await writtenPayload();
  assert.deepEqual(Object.keys(payload).sort(), [...Object.keys(dnaBody), ...WRAPPER_FIELDS].sort(),
    'payload gained or lost a field: update the E4 allow-list and the contract file together');
  assert.deepEqual(Object.keys(payload.generation_profile).sort(), GENERATION_PROFILE_FIELDS);
  assert.equal(payload.generation_profile.provider_model, 'vendor-model-1');
  assert.deepEqual(Object.keys(payload.source_assets[0]).sort(), SOURCE_ASSET_FIELDS);
  assert.equal(payload.source_assets[0].sha256, referenceBinding.sha256);
});

test('E4 GAP FLAG: the contract file does not document the exposed provider_model / source_assets fields', () => {
  const text = fs.readFileSync(contractPath, 'utf8');
  const contract = JSON.parse(text);
  const dnaEndpoint = contract.endpoints.find((e) => e.path.endsWith('/content-dna'));
  // The contract names only the record container and pagination field, no field list.
  assert.deepEqual(Object.keys(dnaEndpoint).sort(), ['method', 'optional_query', 'pagination_field', 'path', 'record_field', 'response_version']);
  for (const name of ['provider_model', 'source_assets', 'sha256', 'generation_profile', 'approval_id']) {
    assert.ok(!text.includes(name), `${name} is now documented: the gap is closed, update this test and Y.md`);
  }
  assert.ok(UNDOCUMENTED.length > 0);
});
