// BG-ACC-04 C2: image and text generation financial protection (durable dispatch marker, outcome classification, restart safety). Synthetic providers only; no network.
const assert = require("node:assert/strict");
const test = require("node:test");
const { BillingService, InMemoryBillingRepository } = require("../src/billing");
const { GenerationBillingOrchestrator, GenerationReconciliationRequiredError, InMemoryDispatchLedger, createDispatchScope, assertSharedDispatchLedger, classifyProviderOutcome } = require("../src/generation-billing");
const { freezeGenerationJob } = require("../src/generation-jobs");
const { ImageGenerationService, InMemoryImageGenerationRepository } = require("../src/image-generation");
const { ImageProviderRejectedError, ImageProviderTimeoutError, ImageProviderUnavailableError, ImageProviderResponseError } = require("../src/image-generation/errors");
const { createImageGenerationRouter } = require("../src/image-generation/router");
const { CampaignVariantGenerationService } = require("../src/campaigns/generation");
const { SpendError } = require("../src/provider-spend");
const { compileBrandContext } = require("../src/brand-brain");
const { deriveAllowableEvidenceAnchors } = require("../src/campaigns/generation");
const NOW = "2026-08-23T08:00:00.000Z"; const AUTH = "11111111-1111-4111-8111-111111111111";

const objective = "Introduce the new seasonal drink to people choosing a low-sugar option";
function approvedBrain(overrides = {}) {
  return {
    brand_id: "brand_fonzo",
    project_id: "project_fonzo",
    name: "Northstar Beverage",
    identity: {
      description: "A sparkling botanical drink in recyclable cans.",
      positioning: "A crisp, lightly sparkling botanical drink.",
    },
    voice: {
      tone: "Direct, optimistic, and grounded.",
      writing_style: "Use short sensory language without hype.",
    },
    audience: {
      summary: "Adults choosing non-alcoholic drinks with less sugar.",
      goals: ["Find a refreshing option for weekday lunches"],
    },
    commercial: {
      differentiators: ["Botanical flavour with a crisp finish"],
      primary_cta: "Find a stockist nearby.",
      approved_claims: ["Lightly sparkling botanical drink", "sugar-free"],
      prohibited_claims: ["Clinically proven to improve health"],
    },
    metadata: {
      version: 1,
      status: "approved",
      created_at: "2026-09-01T09:00:00.000Z",
      updated_at: "2026-09-01T09:00:00.000Z",
    },
    ...overrides,
  };
}

function campaignFixture() {
  return {
    campaign_id: "campaign_1",
    tenant_id: "tenant_fonzo",
    project_id: "project_fonzo",
    brand_id: "brand_fonzo",
    goal: objective,
    version: 3,
    items: new Map([
      ["item_1", {
        content_item_id: "item_1",
        name: "Seasonal drink introduction",
        format: "text",
        variants: new Map([
          ["variant_1", { variant_id: "variant_1", platform: "instagram", placement: "reels" }],
        ]),
      }],
    ]),
  };
}

// ---------- shared harness ----------
const job = (o = {}) => freezeGenerationJob({ job_id: "11111111-2222-4333-8444-555555555555", tenant_id: "tenant_a", project_id: "project_a", execution_class: "image.normal", actor_correlation: { kind: "customer", auth_user_id: AUTH }, request_correlation_id: "request_correlation_001", idempotency_key: "customer_request_001", created_at: NOW, allowed_scopes: ["generation:execute"], ...o });
const JOB = job().job_id;
async function billing(T = "tenant_a", P = "project_a") {
  const repository = new InMemoryBillingRepository({
    policies: [{ policy_id: "p1", plan_code: "test_plan", policy_version: 1, status: "active", included_monthly_credits: 100, bolt_on_eligible: true, effective_from: "2026-01-01T00:00:00.000Z", execution_costs: { "image.normal": 2, "text.standard": 1, "video.normal": 3 } }],
    entitlements: [{ entitlement_id: "ent_a", tenant_id: T, policy_id: "p1", plan_code: "test_plan", status: "active", starts_at: "2026-01-01T00:00:00.000Z", reference_period_start: "2026-08-01T00:00:00.000Z", reference_period_end: "2026-09-01T00:00:00.000Z", included_monthly_credit_grant: 100 }],
    accounts: [{ account_id: "acc_a", tenant_id: T, status: "active", created_at: "2026-01-01T00:00:00.000Z" }], projects: [{ project_id: P, tenant_id: T }], now: () => new Date(NOW) });
  const billingService = new BillingService({ repository, now: () => new Date(NOW) });
  await billingService.adjustCredits({ tenantId: T, amount: 50, direction: "credit", transactionCorrelationId: "fund", idempotencyKey: "fund" });
  const ledger = new InMemoryDispatchLedger();
  return { T, repository, billingService, ledger, worker: (l = ledger) => new GenerationBillingOrchestrator({ billingService, dispatchLedger: l, logger: { error() {} } }), types: () => repository.listLedger(T).map((e) => e.entry_type).filter((t) => t !== "admin_adjustment").sort() };
}
const brandRecord = () => ({ brand_id: "brand_001", project_id: "project_a", name: "Test Brand", identity: { positioning: "A precise planning partner." }, commercial: { approved_claims: ["Uses approved brand context"], prohibited_claims: ["Guaranteed revenue"] }, visual: { colours: ["Midnight blue"], photography_style: "Natural editorial workplace photography." }, metadata: { version: 1, status: "approved", created_at: "2026-08-15T12:00:00.000Z", updated_at: "2026-08-15T12:00:00.000Z" } });
const imageRequest = { execution_id: "execution_image_001", generation_id: "image_generation_001", user_id: AUTH, project_id: "project_a", brand_id: "brand_001", campaign_id: "campaign_001", content_item_id: "content_001", topic: "Launch a practical planning workflow", platform: "LinkedIn", audience: "Founder-led small businesses", goal: "Build qualified awareness", intent_stage: "cold", product_service_context: "A guided content planning workflow.", image_purpose: "Campaign hero image", aspect_ratio: "16:9" };
const okResult = { provider: "synthetic-image", provider_job_id: "provider_job_001", asset: { location: "https://assets.example.test/generated/image-001.webp", mime_type: "image/webp", width: 1600, height: 900 } };
function imageHarness(f, behaviour, { guard = { ledger: f.ledger }, repository = new InMemoryImageGenerationRepository() } = {}) {
  const { InMemoryBrandBrainRepository } = require("../src/brand-brain"); const brands = new InMemoryBrandBrainRepository(); brands.upsert(brandRecord());
  const calls = { n: 0 }; const provider = { generate: async (req) => { calls.n++; return behaviour(req, calls); } };
  const service = new ImageGenerationService({ repository, provider, brandBrainRepository: brands, dispatchGuard: guard, now: () => new Date(NOW) });
  const run = (w) => w.execute({ job: job(), expectedExecutionClass: "image.normal", operation: () => service.generate(imageRequest, { job: job() }), resumeIfNotDispatched: service.dispatchGuard && service.dispatchGuard.ledger, recover: () => service.recoverCompleted(imageRequest.generation_id, job()) });
  return { service, calls, repository, run };
}
const code = (c) => (e) => e && e.code === c;
const marker = (f, tenant = f.T) => f.ledger.get({ tenantId: tenant, jobId: JOB });

// ---------- classification ----------
test("C2 classification: refusals before any request are definitive, everything after dispatch is ambiguous", () => {
  for (const e of [new ImageProviderRejectedError(), new SpendError("PROVIDER_ADMISSION_UNAVAILABLE"), new SpendError("PROVIDER_COST_ESTIMATE_UNAPPROVED"), new SpendError("PROVIDER_EXECUTION_AUTHORITY_STALE"), new SpendError("PROVIDER_EXECUTION_AUTHORITY_UNAVAILABLE")]) assert.equal(classifyProviderOutcome(e), "definitive", e.code);
  for (const e of [new ImageProviderTimeoutError(), new ImageProviderUnavailableError(), new ImageProviderResponseError(), new SpendError("PROVIDER_SPEND_DISPATCH_HELD"), new Error("ECONNRESET"), null, undefined]) assert.equal(classifyProviderOutcome(e), "ambiguous");
});

// ---------- image ----------
test("C2 image: success dispatches once, settles once, marker accepted with the provider operation id", async () => {
  const f = await billing(); const h = imageHarness(f, async () => okResult);
  const record = await h.run(f.worker()); assert.equal(record.status, "completed"); assert.equal(h.calls.n, 1);
  assert.deepEqual(f.types(), ["debit", "reservation"]); const m = await marker(f); assert.equal(m.state, "accepted"); assert.equal(m.result_ref, "provider_job_001");
});
test("C2 image: a known provider rejection and a spend-admission refusal release the credits and close the marker as rejected", async () => {
  for (const make of [() => new ImageProviderRejectedError(), () => new SpendError("PROVIDER_ADMISSION_UNAVAILABLE")]) {
    const f = await billing(); const h = imageHarness(f, async () => { throw make(); });
    await assert.rejects(h.run(f.worker())); assert.deepEqual(f.types(), ["reservation", "reservation_release"]); assert.equal((await marker(f)).state, "rejected"); assert.equal(h.calls.n <= 1, true);
    assert.equal((await h.repository.getByGenerationId(imageRequest.generation_id)).status, "failed");
  }
});
test("C2 image: ambiguous post-dispatch failures keep the reservation, never release, never redispatch, across restarts", async () => {
  for (const make of [() => new ImageProviderTimeoutError(), () => new ImageProviderUnavailableError(), () => new ImageProviderResponseError(), () => new Error("socket hang up")]) {
    const f = await billing(); const h = imageHarness(f, async () => { throw make(); });
    await assert.rejects(h.run(f.worker()), (e) => e.code === "GENERATION_RECONCILIATION_REQUIRED" && e.generation_id === imageRequest.generation_id);
    assert.deepEqual(f.types(), ["reservation"]); assert.equal((await marker(f)).state, "ambiguous"); assert.notEqual((await h.repository.getByGenerationId(imageRequest.generation_id)).status, "failed");
    for (let i = 0; i < 3; i++) await assert.rejects(h.run(f.worker()), code("GENERATION_RECONCILIATION_REQUIRED")); // replay after ambiguous failure, fresh process each time
    assert.equal(h.calls.n, 1); assert.deepEqual(f.types(), ["reservation"]);
  }
});
test("C2 image: duplicate and concurrent requests make exactly one provider call and one reservation", async () => {
  const f = await billing(); let release; const gate = new Promise((r) => { release = r; }); const h = imageHarness(f, async () => { await gate; return okResult; });
  const first = h.run(f.worker()); await new Promise((r) => setTimeout(r, 15));
  const rest = await Promise.allSettled(Array.from({ length: 6 }, () => h.run(f.worker()))); release(); await first;
  assert.equal(h.calls.n, 1); for (const r of rest) { assert.equal(r.status, "rejected"); assert.equal(r.reason.code, "GENERATION_RECONCILIATION_REQUIRED"); }
  assert.equal(f.types().filter((t) => t === "reservation").length, 1);
});
test("C2 image: restart after reserve but before any dispatch resumes safely, including over the unfinished record of the first attempt", async () => {
  const f = await billing(); const h = imageHarness(f, async () => okResult); const w0 = f.worker(); await w0.reserve(w0.stateFor(job()));
  h.repository.create({ generation_id: imageRequest.generation_id, execution_id: imageRequest.execution_id, user_id: AUTH, tenant_id: "tenant_a", generation_job_id: JOB, project_id: "project_a", brand_id: "brand_001", campaign_id: "campaign_001", content_item_id: "content_001", image_purpose: "Campaign hero image", aspect_ratio: "16:9", status: "queued", created_at: NOW, updated_at: NOW });
  const record = await h.run(f.worker()); assert.equal(record.status, "completed"); assert.equal(h.calls.n, 1); assert.deepEqual(f.types(), ["debit", "reservation"]);
  // an unfinished record that belongs to ANOTHER job is never adopted
  const g = await billing(); const k = imageHarness(g, async () => okResult); const w1 = g.worker(); await w1.reserve(w1.stateFor(job()));
  k.repository.create({ generation_id: imageRequest.generation_id, execution_id: "x", user_id: AUTH, tenant_id: "tenant_a", generation_job_id: "another-job", project_id: "project_a", brand_id: "brand_001", campaign_id: "c", content_item_id: "i", image_purpose: "p", aspect_ratio: "16:9", status: "queued", created_at: NOW, updated_at: NOW });
  await assert.rejects(k.run(g.worker())); assert.equal(k.calls.n, 0); assert.deepEqual(g.types(), ["reservation", "reservation_release"]);
});
test("C2 image: crash before settlement recovers the original result; crash after settlement does not debit or call again", async () => {
  const f = await billing(); const h = imageHarness(f, async () => okResult); const w = f.worker();
  await w.beginExecution({ job: job(), expectedExecutionClass: "image.normal", operation: () => h.service.generate(imageRequest, { job: job() }), resumeIfNotDispatched: f.ledger }); // dispatched and persisted, then the process dies before settle
  assert.deepEqual(f.types(), ["reservation"]); assert.equal(h.calls.n, 1);
  const recovered = await h.run(f.worker()); assert.equal(recovered.provider_job_id, "provider_job_001"); assert.equal(h.calls.n, 1); assert.deepEqual(f.types(), ["debit", "reservation"]);
  const again = await h.run(f.worker()); assert.equal(again.generation_id, imageRequest.generation_id); assert.equal(h.calls.n, 1); assert.deepEqual(f.types(), ["debit", "reservation"], "no second debit");
});
test("C2 image: output that cannot be recorded stays reserved for reconciliation (never released, record not failed)", async () => {
  const f = await billing(); class Failing extends InMemoryImageGenerationRepository { update(id, patch) { if (patch.status === "completed") throw new Error("db down"); return super.update(id, patch); } }
  const h = imageHarness(f, async () => okResult, { repository: new Failing() });
  await assert.rejects(h.run(f.worker()), code("GENERATION_RECONCILIATION_REQUIRED")); assert.deepEqual(f.types(), ["reservation"]); assert.notEqual((await h.repository.getByGenerationId(imageRequest.generation_id)).status, "failed"); assert.equal((await marker(f)).state, "accepted");
  await assert.rejects(h.run(f.worker()), code("GENERATION_RECONCILIATION_REQUIRED")); assert.equal(h.calls.n, 1);
});
test("C2 fail closed: unavailable ledger blocks the provider call; missing or mismatched ledger never resumes; startup refuses a partial configuration", async () => {
  const f = await billing(); const broken = Object.assign(new InMemoryDispatchLedger(), { begin: async () => { throw new Error("db down"); } });
  const g = { ledger: broken }; const h = imageHarness(f, async () => okResult, { guard: g }); const w = new GenerationBillingOrchestrator({ billingService: f.billingService, dispatchLedger: broken, logger: { error() {} } });
  await assert.rejects(h.run(w), code("GENERATION_BILLING_UNAVAILABLE")); assert.equal(h.calls.n, 0, "provider not called without durable evidence"); assert.deepEqual(f.types(), ["reservation", "reservation_release"]);
  // missing ledger everywhere: legacy behaviour, a replay can never resume
  const m = await billing(); const k = imageHarness(m, async () => { throw new ImageProviderTimeoutError(); }, { guard: null });
  await assert.rejects(k.run(m.worker(null)), code("GENERATION_RECONCILIATION_REQUIRED")); await assert.rejects(k.run(m.worker(null)), code("GENERATION_RECONCILIATION_REQUIRED")); assert.equal(k.calls.n, 1); assert.deepEqual(m.types(), ["reservation"]);
  // partial configuration is refused at startup for image and text
  const n = await billing(); const guarded = imageHarness(n, async () => okResult).service;
  assert.throws(() => createImageGenerationRouter({ service: guarded, generationBillingOrchestrator: n.worker(null), logger: {} }), /DISPATCH_LEDGER_MISMATCH/);
  assert.throws(() => createImageGenerationRouter({ service: imageHarness(n, async () => okResult, { guard: null }).service, generationBillingOrchestrator: n.worker(), logger: {} }), /DISPATCH_LEDGER_MISMATCH/);
  assert.doesNotThrow(() => createImageGenerationRouter({ service: guarded, generationBillingOrchestrator: n.worker(), logger: {} }));
  assert.throws(() => assertSharedDispatchLedger({ orchestrator: n.worker(), guard: { ledger: new InMemoryDispatchLedger() }, path: "text" }), /DISPATCH_LEDGER_MISMATCH/);
});
test("C2 tenant binding: markers are never visible or reusable across tenants", async () => {
  const f = await billing(); await f.ledger.begin({ tenantId: "tenant_a", jobId: JOB, generationId: "g" });
  assert.equal(await marker(f, "tenant_b"), null); const scope = createDispatchScope({ guard: { ledger: f.ledger }, job: job({ tenant_id: "tenant_b" }) });
  await scope.run(async () => "ok"); assert.equal((await marker(f, "tenant_b")).state, "dispatching"); assert.equal((await marker(f, "tenant_a")).state, "dispatching");
  await assert.rejects(createDispatchScope({ guard: { ledger: f.ledger }, job: job() }).run(async () => "never"), code("GENERATION_RECONCILIATION_REQUIRED"));
});
test("C2 conflicting resolution of an ambiguous image dispatch: one outcome, one financial effect", async () => {
  const { GenerationReconciler } = require("../src/generation-billing"); const f = await billing(); const clock = { t: Date.parse(NOW) }; f.ledger.now = () => new Date(clock.t);
  const h = imageHarness(f, async () => { throw new ImageProviderTimeoutError(); }); await assert.rejects(h.run(f.worker())); clock.t += 61000;
  const verifier = (outcome) => async ({ tenantId, jobId }) => ({ verified: true, tenant_id: tenantId, job_id: jobId, outcome, evidence_ref: `synthetic:${outcome}` });
  const rec = (v) => new GenerationReconciler({ ledger: f.ledger, orchestrator: f.worker(), minAgeMs: 60000, evidenceVerifier: v, now: () => new Date(clock.t) });
  const res = await Promise.allSettled([rec(verifier("generated")).resolve({ job: job() }), rec(verifier("not_generated")).resolve({ job: job() })]);
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 1); assert.equal(f.types().filter((t) => t === "debit" || t === "reservation_release").length, 1);
});

// ---------- text ----------
test("C2 text scope: one marker covers both provider calls; classification applies to each; finish never overrides a failure", async () => {
  const f = await billing(); const scope = createDispatchScope({ guard: { ledger: f.ledger }, job: job({ execution_class: "text.standard" }) });
  assert.equal(await scope.run(async () => "strategy"), "strategy"); assert.equal(await scope.run(async () => "draft"), "draft"); assert.equal((await marker(f)).state, "dispatching");
  await scope.finish(); await scope.finish(); assert.equal((await marker(f)).state, "accepted");
  const g = await billing(); const s2 = createDispatchScope({ guard: { ledger: g.ledger }, job: job() }); await s2.run(async () => 1);
  await assert.rejects(s2.run(async () => { throw new Error("timeout on second call"); }), code("GENERATION_RECONCILIATION_REQUIRED")); await s2.finish(); assert.equal((await marker(g)).state, "ambiguous");
  const h = await billing(); const s3 = createDispatchScope({ guard: { ledger: h.ledger }, job: job() }); await s3.run(async () => 1);
  await assert.rejects(s3.run(async () => { throw new SpendError("PROVIDER_ADMISSION_UNAVAILABLE"); }), code("GENERATION_RECONCILIATION_REQUIRED")); await s3.finish(); assert.equal((await marker(h)).state, "ambiguous", "refusal AFTER a returned stage is never a whole-job rejection");
  const i = await billing(); const s4 = createDispatchScope({ guard: { ledger: i.ledger }, job: job() });
  await assert.rejects(s4.run(async () => { throw new SpendError("PROVIDER_ADMISSION_UNAVAILABLE"); }), code("PROVIDER_ADMISSION_UNAVAILABLE")); await s4.finish(); assert.equal((await marker(i)).state, "rejected", "refusal before the first submission stays definitive");
});
function textHarness(f, scriptGenerator, { guard = { ledger: f.ledger } } = {}) {
  const calls = { n: 0 };
  const brain = approvedBrain();
  const service = new CampaignVariantGenerationService({
    repository: { async getCampaign() { return campaignFixture(); }, async executeCommand() { return { campaign_id: "campaign_1", campaign_version: 4, created_ids: { revision_ids: ["r1"] } }; } },
    brandBrainRepository: { async getByProjectAndBrand(p, b) { return p === "project_fonzo" && b === "brand_fonzo" ? brain : null; } },
    generationJobService: { async authorizeAndCreateJob() { return job({ tenant_id: "tenant_fonzo", project_id: "project_fonzo", execution_class: "text.standard" }); } },
    generationBillingOrchestrator: f.worker(), dispatchGuard: guard,
    scriptGenerator: async (...a) => { calls.n++; return scriptGenerator(...a); }, branding: { appName: "BizGenie" },
  });
  const request = { authorization: { actor: { kind: "customer", auth_user_id: AUTH }, tenant_id: "tenant_fonzo", project_id: "project_fonzo", brand_id: "brand_fonzo", membership_role: "owner", action: "generation:create" }, campaignId: "campaign_1", variantId: "variant_1", expectedCampaignVersion: 3, idempotencyKey: "campaign-generation-1" };
  const run = () => { service.generationBillingOrchestrator = f.worker(); return service.generate(request); };
  return { service, calls, run };
}
test("C2 text: an ambiguous provider failure keeps the reservation, returns reconciliation, and no restart calls the provider again", async () => {
  const f = await billing("tenant_fonzo","project_fonzo"); const h = textHarness(f, async () => { throw new Error("deadline exceeded"); });
  await assert.rejects(h.run(), (e) => e.code === "GENERATION_RECONCILIATION_REQUIRED" && e.generation_id === JOB); assert.equal(h.calls.n, 1); assert.deepEqual(f.types(), ["reservation"]); assert.equal((await marker(f)).state, "ambiguous");
  for (let i = 0; i < 3; i++) await assert.rejects(h.run(), code("GENERATION_RECONCILIATION_REQUIRED")); assert.equal(h.calls.n, 1);
});
test("C2 text: a refusal before any request releases; output that fails validation releases but a replay never calls the provider again", async () => {
  const f = await billing("tenant_fonzo","project_fonzo"); const h = textHarness(f, async () => { throw new SpendError("PROVIDER_COST_ESTIMATE_UNAPPROVED"); });
  await assert.rejects(h.run()); assert.equal(h.calls.n, 1); assert.deepEqual(f.types(), ["reservation", "reservation_release"]); assert.equal((await marker(f)).state, "rejected");
  const g = await billing("tenant_fonzo","project_fonzo"); const k = textHarness(g, async () => ({ text: "unusable", metadata: {} })); // provider answered, our own validation rejects it
  await assert.rejects(k.run()); assert.equal(k.calls.n, 1); assert.deepEqual(g.types(), ["reservation", "reservation_release"]); assert.equal((await marker(g)).state, "accepted");
  await assert.rejects(k.run(), code("GENERATION_RECONCILIATION_REQUIRED")); assert.equal(k.calls.n, 1);
});
test("C2 text: restart after reserve with no marker resumes once; a partial text configuration is refused at construction", async () => {
  const f = await billing("tenant_fonzo","project_fonzo"); const w0 = f.worker(); await w0.reserve(w0.stateFor(job({ tenant_id: "tenant_fonzo", project_id: "project_fonzo", execution_class: "text.standard" })));
  const h = textHarness(f, async () => ({ text: "unusable", metadata: {} })); await assert.rejects(h.run()); assert.equal(h.calls.n, 1);
  const g = await billing("tenant_fonzo","project_fonzo"); assert.throws(() => textHarness(g, async () => ({}), { guard: null }) && new CampaignVariantGenerationService({ repository: {}, brandBrainRepository: {}, generationJobService: {}, generationBillingOrchestrator: g.worker(), dispatchGuard: null, scriptGenerator: async () => ({}), branding: {} }), /DISPATCH_LEDGER_MISMATCH/);
});

// ---------- BG-ACC-04 text partial dispatch (stage-aware accounting) ----------
const DRAFT = ["Hook: Make the weekday lunch decision the story.", "Concept: Use an evidence-backed comparison relevant to the audience.", "Script: Introduce the approved product truth and connect it directly to the campaign objective.", "CTA: Explore the range.", "Caption: A concise evidence-backed campaign caption.", "Hashtags: #Campaign #Brand", "Filming instructions: Use a native platform execution grounded in the selected strategy."].join("\n");
function strategyMeta() {
  const context = compileBrandContext(approvedBrain(), { generationContext: { platform: "instagram", mediaType: "text" } }); const anchors = deriveAllowableEvidenceAnchors(objective, context);
  const idFor = (x) => anchors.find((a) => a.exact_text === x)?.id || "EA001"; const ids = ["EA001", idFor("Botanical flavour with a crisp finish"), idFor("Find a refreshing option for weekday lunches")];
  const c = [{ angle: "Audience-led low-sugar weekday choice", evidence_anchors: [ids[0]], specificity: "Uses supplied evidence", platform_execution: "Native short-form comparison" }, { angle: "Evidence-specific sensory contrast", evidence_anchors: [ids[1]], specificity: "Uses supplied evidence", platform_execution: "Reels sensory sequence" }, { angle: "Customer-context decision story", evidence_anchors: [ids[2]], specificity: "Uses supplied evidence", platform_execution: "Contextual Reels story" }];
  return { selected_strategy: c[0], strategy_candidates: c, selection_evidence: { selected_candidate_index: 0, criteria: ["audience_relevance", "differentiator", "platform_fit"], rationale: "Selected for the strongest supported audience and platform connection." } };
}
const twoCall = (second) => { let n = 0; return async () => { n++; if (n === 1) return { text: DRAFT, metadata: strategyMeta() }; return second(); }; };
test("C2 text partial dispatch: strategy returns, draft refused before submission -> job ambiguous, reservation held, no release, no redispatch across restarts", async () => {
  for (const refusal of [() => new SpendError("PROVIDER_ADMISSION_UNAVAILABLE"), () => new SpendError("PROVIDER_COST_ESTIMATE_UNAPPROVED"), () => new SpendError("PROVIDER_EXECUTION_AUTHORITY_STALE")]) {
    const f = await billing("tenant_fonzo", "project_fonzo"); const h = textHarness(f, twoCall(async () => { throw refusal(); }));
    await assert.rejects(h.run(), (e) => e.code === "GENERATION_RECONCILIATION_REQUIRED" && e.generation_id === JOB);
    assert.equal(h.calls.n, 2); assert.deepEqual(f.types(), ["reservation"], "earlier billable stage: nothing released"); assert.equal((await marker(f)).state, "ambiguous"); assert.equal((await marker(f)).tenant_id, "tenant_fonzo");
    for (let i = 0; i < 3; i++) await assert.rejects(h.run(), code("GENERATION_RECONCILIATION_REQUIRED")); // retry and fresh orchestrator each time
    assert.equal(h.calls.n, 2, "no provider call after restart"); assert.deepEqual(f.types(), ["reservation"]);
  }
});
test("C2 text partial dispatch: ambiguous second stage also holds; a refusal before the FIRST submission still releases safely", async () => {
  const f = await billing("tenant_fonzo", "project_fonzo"); const h = textHarness(f, twoCall(async () => { throw new Error("deadline exceeded"); }));
  await assert.rejects(h.run(), code("GENERATION_RECONCILIATION_REQUIRED")); assert.deepEqual(f.types(), ["reservation"]); assert.equal((await marker(f)).state, "ambiguous");
  const g = await billing("tenant_fonzo", "project_fonzo"); const k = textHarness(g, async () => { throw new SpendError("PROVIDER_ADMISSION_UNAVAILABLE"); });
  await assert.rejects(k.run()); assert.equal(k.calls.n, 1); assert.deepEqual(g.types(), ["reservation", "reservation_release"]); assert.equal((await marker(g)).state, "rejected");
});
test("C2 text partial dispatch: evidence stays bound to the original tenant and job (no other tenant sees or reuses the marker)", async () => {
  const f = await billing("tenant_fonzo", "project_fonzo"); const h = textHarness(f, twoCall(async () => { throw new SpendError("PROVIDER_ADMISSION_UNAVAILABLE"); }));
  await assert.rejects(h.run()); assert.equal(await f.ledger.get({ tenantId: "tenant_other", jobId: JOB }), null); assert.equal((await f.ledger.get({ tenantId: "tenant_fonzo", jobId: JOB })).job_id, JOB);
});
