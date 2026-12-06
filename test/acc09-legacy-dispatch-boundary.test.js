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

  it('control: in legacy mode (source default) the boundary is a no-op, which is why serving mode must be verified', () => {
    assert.equal(new GenerationExecutionPolicy().mode, 'legacy');
    const mw = new GenerationExecutionPolicy().legacyBoundary({});
    let called = false; mw({ path: '/Customer/Generate-Image' }, {}, () => { called = true; }); return Promise.resolve().then(() => assert.equal(called, true));
  });
});
