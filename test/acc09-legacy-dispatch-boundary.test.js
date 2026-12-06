'use strict';
// BG-ACC09: the quoted_v1 legacy boundary must match routes exactly as Express does (case-insensitive, optional trailing slash), so no alias reaches a legacy provider route.
const assert = require('node:assert/strict'); const { describe, it } = require('node:test'); const request = require('supertest');
const { createApp } = require('../index'); const { GenerationExecutionPolicy } = require('../src/generation-quotes/executionPolicy'); const { AuthenticationRequiredError } = require('../src/authorization');

function build(mode = 'quoted_v1') {
  const stats = { provider: 0 };
  const policy = mode === 'quoted_v1' ? new GenerationExecutionPolicy({ mode, quoteService: {} }) : new GenerationExecutionPolicy({ mode });
  const app = createApp({
    generationQuoteService: mode === 'quoted_v1' ? policy.quotes : null, generationExecutionPolicy: policy,
    scriptGenerator: async () => { stats.provider++; return 'x'; }, imageProvider: { generate: async () => { stats.provider++; return {}; } }, videoProvider: { submit: async () => { stats.provider++; return {}; } },
    customerTokenVerifier: { verifyAccessToken: async (t) => { if (t !== 'ok') throw new AuthenticationRequiredError(); return { kind: 'customer' }; } }, logger: { warn() {}, error() {} },
  });
  return { app, stats };
}
const CANON = ['/customer/generate-script', '/customer/generate-image', '/customer/generate-video', '/customer/generate-video/id/poll', '/customer/campaigns/id/variants/id/generate'];
const caseVariants = (p) => [p, p.toUpperCase(), p.replace(/\/(\w)/g, (m, c) => '/' + c.toUpperCase()), p.replace('generate', 'GeNeRaTe'), p + '/'];
const ADMIN = ['/generate-script', '/generate-image', '/generate-video', '/generate-video/id/poll'];

describe('ACC09 legacy dispatch boundary under quoted_v1', () => {
  it('every case/trailing-slash alias of the customer legacy routes answers 428 for an authenticated customer, and no provider is called', async () => {
    const { app, stats } = build();
    for (const canon of CANON) for (const p of caseVariants(canon)) {
      const r = await request(app).post(p).set('authorization', 'Bearer ok').send({ quote_id: 'forged', confirmed: true });
      assert.equal(r.status, 428, `${p} -> ${r.status}`); assert.equal(r.body.error.code, 'DURABLE_CONFIRMATION_REQUIRED');
    }
    assert.equal(stats.provider, 0);
  });

  it('aliases require authentication first (401) and still reach no provider', async () => {
    const { app, stats } = build();
    for (const canon of CANON) for (const p of caseVariants(canon)) { const r = await request(app).post(p).send({}); assert.equal(r.status, 401, `${p} -> ${r.status}`); assert.equal(r.body.error.code, 'AUTHENTICATION_REQUIRED'); }
    for (const p of CANON.slice(0, 3)) { const r = await request(app).post(p).set('authorization', 'Bearer bad').send({}); assert.equal(r.status, 401); }
    assert.equal(stats.provider, 0);
  });

  it('admin legacy routes and their case/slash aliases are never served without admin authority and never reach a provider', async () => {
    const { app, stats } = build();
    for (const canon of ADMIN) for (const p of caseVariants(canon)) { const r = await request(app).post(p).send({ prompt: 'x' }); assert.ok([401, 403, 428].includes(r.status), `${p} -> ${r.status}`); }
    assert.equal(stats.provider, 0);
  });

  it('every alias is treated identically to its canonical route (no alias behaves differently from the boundary)', async () => {
    const { app } = build();
    for (const canon of [...CANON, ...ADMIN]) {
      const base = (await request(app).post(canon).set('authorization', 'Bearer ok').send({})).status;
      for (const p of caseVariants(canon)) assert.equal((await request(app).post(p).set('authorization', 'Bearer ok').send({})).status, base, p);
    }
  });

  it('non-legacy paths are not swallowed by the boundary', async () => {
    const { app } = build();
    const r = await request(app).post('/customer/generation-quotes').set('authorization', 'Bearer ok').send({});
    assert.notEqual(r.status, 428);
  });

  it('REQUEST-CHANGES CASES: unmounted children (any casing) are NOT intercepted and behave exactly like a nonexistent path', async () => {
    const { app, stats } = build();
    const control = async (method, auth, p) => { const base = /^\/customer\b/i.test(p) ? '/customer' : ''; const r = request(app)[method](base + '/definitely-not-a-route-xyz'); if (auth) r.set('authorization', 'Bearer ok'); return (await r.send({})).status; };
    const unknown = ['/Generate-Script/Not-A-Real-Route', '/generate-script/not-a-real-route', '/Customer/Generate-Image/Not-A-Real-Route', '/customer/generate-image/x', '/generate-image/x', '/GENERATE-VIDEO/a/b/poll', '/customer/generate-video/a/b/c', '/customer/generate-script/extra', '/customer/campaigns/id/variants/id/generate/extra', '/customer/campaigns/id/variants/generate', '/Customer/Campaigns/id/Variants/id/Generated'];
    for (const p of unknown) for (const auth of [true, false]) {
      const r = request(app).post(p); if (auth) r.set('authorization', 'Bearer ok');
      const res = await r.send({}); assert.notEqual(res.status, 428, p); assert.ok([401, 403, 404].includes(res.status), `${p} auth=${auth} -> ${res.status} (a mounted prefix's own admin/customer guard may answer 401/403, as for any unknown child; never 428)`);
    }
    assert.equal((await request(app).post('/Generate-Script/Not-A-Real-Route').set('authorization', 'Bearer ok').send({})).status, 404);
    assert.equal((await request(app).post('/Customer/Generate-Image/Not-A-Real-Route').set('authorization', 'Bearer ok').send({})).status, 404);
    assert.equal(stats.provider, 0);
  });

  it('only mounted methods are intercepted: mounted GET/HEAD status route and POST poll are denied, unmounted methods fall through', async () => {
    const { app, stats } = build();
    for (const p of ['/customer/generate-video/some-id', '/Customer/Generate-Video/SOME-ID/']) assert.equal((await request(app).get(p).set('authorization', 'Bearer ok')).status, 428, p);
    for (const p of ['/customer/generate-video/some-id/poll', '/CUSTOMER/GENERATE-VIDEO/Some-Id/Poll/']) assert.equal((await request(app).post(p).set('authorization', 'Bearer ok').send({})).status, 428, p);
    const ctl = (await request(app).put('/nonexistent-xyz').set('authorization', 'Bearer ok').send({})).status;
    for (const p of ['/customer/generate-image', '/customer/generate-video/some-id', '/customer/campaigns/id/variants/id/generate']) assert.equal((await request(app).put(p).set('authorization', 'Bearer ok').send({})).status, ctl, `PUT ${p}`);
    assert.equal((await request(app).get('/customer/generate-script').set('authorization', 'Bearer ok')).status, (await request(app).get('/nonexistent-xyz').set('authorization', 'Bearer ok')).status);
    assert.equal(stats.provider, 0);
  });

  it('route parameters are one non-empty segment, as in Express', async () => {
    const { app } = build();
    assert.notEqual((await request(app).post('/customer/generate-video//poll').set('authorization', 'Bearer ok').send({})).status, 428);
    assert.equal((await request(app).post('/customer/campaigns/a-b_c/variants/x.y/generate').set('authorization', 'Bearer ok').send({})).status, 428);
    assert.notEqual((await request(app).post('/customer/campaigns/a/b/variants/x/generate').set('authorization', 'Bearer ok').send({})).status, 428);
  });

  it('control: in legacy mode (source default) the boundary is a no-op, which is why serving mode must be verified', () => {
    assert.equal(new GenerationExecutionPolicy().mode, 'legacy');
    const mw = new GenerationExecutionPolicy().legacyBoundary({});
    let called = false; mw({ path: '/Customer/Generate-Image' }, {}, () => { called = true; }); return Promise.resolve().then(() => assert.equal(called, true));
  });
});
