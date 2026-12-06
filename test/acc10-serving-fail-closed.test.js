'use strict';
// BG-ACC10: a serving process without a verified quoted_v1 policy must not dispatch legacy provider work. Source-only; no hosted configuration is inspected.
const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const { describe, it } = require('node:test'); const request = require('supertest');
const { createApp } = require('../index'); const { GenerationExecutionPolicy, resolveServingExecutionPolicy } = require('../src/generation-quotes/executionPolicy'); const { AuthenticationRequiredError } = require('../src/authorization');

const ROUTES = ['/customer/generate-script', '/customer/generate-image', '/customer/generate-video', '/customer/generate-video/id/poll', '/customer/campaigns/id/variants/id/generate'];
const variants = (p) => [p, p.toUpperCase(), p.replace(/\/(\w)/g, (m, c) => '/' + c.toUpperCase()), p + '/'];

describe('ACC10 resolveServingExecutionPolicy', () => {
  it('absent, empty and false configuration all resolve to a CLOSED policy (never legacy)', () => {
    for (const env of [{}, { ALLOW_LEGACY_GENERATION_DISPATCH: '' }, { ALLOW_LEGACY_GENERATION_DISPATCH: 'false' }, { QUOTED_GENERATION_ENABLED: 'false' }, { BIZGENIE_ENVIRONMENT: 'production' }]) assert.equal(resolveServingExecutionPolicy({ env }).mode, 'closed', JSON.stringify(env));
  });
  it('malformed values throw instead of silently choosing a mode', () => {
    for (const v of ['TRUE', '1', 'yes', ' true', 'tru', 'on']) assert.throws(() => resolveServingExecutionPolicy({ env: { ALLOW_LEGACY_GENERATION_DISPATCH: v } }), /must be true or false/, v);
  });
  it('legacy is only possible by explicit opt-in outside production', () => {
    assert.equal(resolveServingExecutionPolicy({ env: { ALLOW_LEGACY_GENERATION_DISPATCH: 'true', BIZGENIE_ENVIRONMENT: 'staging' } }).mode, 'legacy');
    for (const bad of [undefined, '', 'Staging', 'STAGING', ' staging', 'staging ', 'development', 'dev', 'test', 'local', 'prod', 'Production', 'production ', 'null', '0']) {
      const env = { ALLOW_LEGACY_GENERATION_DISPATCH: 'true' };
      if (bad !== undefined) env.BIZGENIE_ENVIRONMENT = bad;
      assert.throws(() => resolveServingExecutionPolicy({ env }), TypeError, JSON.stringify(bad));
    }
    assert.throws(() => resolveServingExecutionPolicy({ env: { ALLOW_LEGACY_GENERATION_DISPATCH: 'true', BIZGENIE_ENVIRONMENT: 'staging', PRODUCTION_ACTIVATION_ENABLED: 'true' } }), /not allowed in production/);
    // an unvalidated environment never changes the closed default when legacy is not requested
    for (const e of [undefined, '', 'development', 'production']) assert.equal(resolveServingExecutionPolicy({ env: e === undefined ? {} : { BIZGENIE_ENVIRONMENT: e } }).mode, 'closed');
    assert.throws(() => resolveServingExecutionPolicy({ env: { ALLOW_LEGACY_GENERATION_DISPATCH: 'true', BIZGENIE_ENVIRONMENT: 'production' } }), /not allowed in production/);
    assert.throws(() => resolveServingExecutionPolicy({ env: { ALLOW_LEGACY_GENERATION_DISPATCH: 'true', PRODUCTION_ACTIVATION_ENABLED: 'true' } }), /not allowed in production/);
  });
  it('a verified quoted_v1 policy always wins and the opt-in flag cannot override or enable it', () => {
    const quoted = new GenerationExecutionPolicy({ mode: 'quoted_v1', quoteService: {} });
    assert.equal(resolveServingExecutionPolicy({ env: { ALLOW_LEGACY_GENERATION_DISPATCH: 'true' }, premiumPolicy: quoted }), quoted);
    assert.equal(resolveServingExecutionPolicy({ env: {}, premiumPolicy: quoted }).mode, 'quoted_v1');
    assert.notEqual(resolveServingExecutionPolicy({ env: { QUOTED_GENERATION_ENABLED: 'true' } }).mode, 'quoted_v1', 'the env flag alone never yields quoted mode here');
  });
  it('index.js serving path uses the resolver (source contract; the server entry needs a database and is not started here)', () => {
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8'), /resolveServingExecutionPolicy\(\{ env, premiumPolicy: premium\.generationExecutionPolicy \}\)/);
  });
});

describe('ACC10 closed policy behaviour in the real Express app', () => {
  function build() {
    const stats = { provider: 0 }; const policy = resolveServingExecutionPolicy({ env: {} });
    const app = createApp({ generationExecutionPolicy: policy, scriptGenerator: async () => { stats.provider++; return 'x'; }, imageProvider: { generate: async () => { stats.provider++; return {}; } }, videoProvider: { submit: async () => { stats.provider++; return {}; } },
      customerTokenVerifier: { verifyAccessToken: async (t) => { if (t !== 'ok') throw new AuthenticationRequiredError(); return { kind: 'customer' }; } }, logger: { warn() {}, error() {} } });
    return { app, stats, policy };
  }
  it('every legacy customer route, casing, trailing-slash and poll alias answers 428 and calls no provider', async () => {
    const { app, stats } = build();
    for (const r of ROUTES) for (const p of variants(r)) { const res = await request(app).post(p).set('authorization', 'Bearer ok').send({ quote_id: 'forged', confirmed: true }); assert.equal(res.status, 428, `${p} ${res.status}`); assert.equal(res.body.error.code, 'DURABLE_CONFIRMATION_REQUIRED'); }
    assert.equal(stats.provider, 0);
  });
  it('unauthenticated callers get 401; admin routes and aliases are never served; no provider is called', async () => {
    const { app, stats } = build();
    for (const r of ROUTES) assert.equal((await request(app).post(r).send({})).status, 401);
    for (const r of ['/generate-script', '/generate-image', '/generate-video', '/generate-video/id/poll']) for (const p of variants(r)) assert.ok([401, 403, 428].includes((await request(app).post(p).send({})).status), p);
    assert.equal(stats.provider, 0);
  });
  it('direct provider and script calls through the closed policy are refused with DURABLE_EXECUTION_REQUIRED', async () => {
    const policy = new GenerationExecutionPolicy({ mode: 'closed' }); let calls = 0;
    const script = policy.guard(async () => { calls++; }); const image = policy.provider({ generate: async () => { calls++; } }, 'generate'); const video = policy.provider({ submit: async () => { calls++; }, maxAttempts: 3 }, 'submit');
    for (const f of [() => script({}), () => image.generate({}), () => video.submit({ metadata: { generation_job_id: 'j' } })]) await assert.rejects(f(), (e) => e.code === 'DURABLE_EXECUTION_REQUIRED' && e.status === 503);
    await assert.rejects(policy.runClaim({ job_id: 'j' }, async () => { calls++; }), (e) => e.code === 'DURABLE_EXECUTION_REQUIRED' && e.status === 503);
    assert.equal(calls, 0);
  });
  it('non-generation routes still work under the closed policy (health is not swallowed)', async () => {
    const { app } = build(); const r = await request(app).get('/'); assert.notEqual(r.status, 428);
  });
  it('createApp() defaults (tests and diagnostics that pass no policy) are unchanged: legacy', () => { assert.equal(new GenerationExecutionPolicy().mode, 'legacy'); assert.throws(() => new GenerationExecutionPolicy({ mode: 'bogus' })); });
});
