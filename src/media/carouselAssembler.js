'use strict';
// BG-ACC-01 lane D (contract C6): carousel assembler. 2-10 slides, each composed by the sandboxed still compositor from a validated slide list.
// All slide text is checked FIRST, before any process starts, with the existing claims checker (src/campaigns/brandConsistency.js, reused unchanged); a refusal returns issue CODES only and
// nothing is composed. The result is an ordered, immutable (deep-frozen) manifest with a SHA-256 per slide plus a manifest digest, ready to be stored as one campaign revision by the
// captain's wiring. A failure on any slide fails the whole carousel: no partial output is ever returned.
const { createHash } = require('node:crypto');
const { createTextPolicy, checkCreativeText } = require('../campaigns/brandConsistency');
const { QuoteError } = require('../generation-quotes/service');

const MIN_SLIDES = 2, MAX_SLIDES = 10; const MANIFEST_VERSION = 'bg-carousel.v1';
const fail = (code, status = 422, details) => { const e = new QuoteError(code, status); if (details) e.details = details; throw e; };
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const deepFreeze = (o) => { if (o && typeof o === 'object' && !Buffer.isBuffer(o) && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v));

// D-2 (review m-D2, TOCTOU): the storyboard is SNAPSHOT before any await. Plain data only (own data properties, no accessors, no prototypes other than Object/Array), depth-bounded, Buffers copied;
// the result is deep-frozen (Buffers excepted: a private copy nobody else references). The policy check and the composition both use ONLY this snapshot, so a caller (or the policy itself)
// mutating the original objects during the async check cannot change what is composed.
const snapshot = (v, depth = 0) => {
  if (depth > 6) fail('CAROUSEL_SLIDE_INVALID');
  if (v === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof v)) return v;
  if (Buffer.isBuffer(v)) return Buffer.from(v);
  if (Array.isArray(v)) { if (Object.getPrototypeOf(v) !== Array.prototype || v.length > 64) fail('CAROUSEL_SLIDE_INVALID'); const out = []; for (let i = 0; i < v.length; i++) { const d = Object.getOwnPropertyDescriptor(v, i); if (!d || !('value' in d)) fail('CAROUSEL_SLIDE_INVALID'); out.push(snapshot(d.value, depth + 1)); } return out; }
  if (typeof v === 'object') { const proto = Object.getPrototypeOf(v); if (proto !== Object.prototype && proto !== null) fail('CAROUSEL_SLIDE_INVALID'); const out = {}; for (const k of Object.keys(v)) { if (k === '__proto__') fail('CAROUSEL_SLIDE_INVALID'); const d = Object.getOwnPropertyDescriptor(v, k); if (!d || !('value' in d)) fail('CAROUSEL_SLIDE_INVALID'); out[k] = snapshot(d.value, depth + 1); } return out; }
  return fail('CAROUSEL_SLIDE_INVALID');
};

class CarouselAssembler {
  // compositor: a StillCompositor (or compatible: validate/compose). brandBrain: optional Brand Brain record for the claims checker; textPolicy overrides it for tests.
  constructor({ compositor, brandBrain = {}, textPolicy = null, now = () => new Date() } = {}) {
    if (!compositor || typeof compositor.compose !== 'function' || typeof compositor.validate !== 'function') throw new TypeError('CAROUSEL_COMPOSITOR_REQUIRED');
    if (textPolicy !== null && typeof textPolicy !== 'function') throw new TypeError('CAROUSEL_TEXT_POLICY_INVALID');
    Object.assign(this, { compositor, textPolicy: textPolicy || createTextPolicy(brandBrain), now });
  }
  // slides: [{ background: Buffer, storyboard }]; profile: { aspect_ratio, format? } shared by every slide so the carousel is uniform.
  async assemble(input) {
    const { slides: rawSlides, profile: rawProfile } = input || {};
    if (!Array.isArray(rawSlides) || rawSlides.length < MIN_SLIDES || rawSlides.length > MAX_SLIDES) fail('CAROUSEL_SLIDE_COUNT_INVALID');
    const profile = deepFreeze(snapshot(rawProfile));
    const slides = rawSlides.map((s, i) => { if (!s || typeof s !== 'object' || Object.keys(s).some((k) => !['background', 'storyboard'].includes(k))) fail('CAROUSEL_SLIDE_INVALID', 422, { slide: i }); try { return deepFreeze({ background: snapshot(s.background), storyboard: snapshot(s.storyboard || {}) }); } catch (e) { if (e.code) fail(e.code, e.status || 422, { slide: i }); throw e; } });
    const plans = slides.map((s, i) => { try { return this.compositor.validate({ background: s.background, storyboard: s.storyboard, profile }); } catch (e) { if (e.code) fail(e.code, e.status || 422, { slide: i }); throw e; } });
    const issues = []; for (let i = 0; i < plans.length; i++) { const texts = plans[i].texts.map((t) => t.text); if (!texts.length) continue; const found = await this.textPolicy(texts); if (Array.isArray(found)) for (const f of found) issues.push({ slide: i, code: f.code, ...(f.category ? { category: f.category } : {}) }); }
    if (issues.length) fail('CAROUSEL_TEXT_POLICY_REFUSED', 422, { issues });
    const out = [];
    for (let i = 0; i < slides.length; i++) { try { out.push(await this.compositor.compose({ background: slides[i].background, storyboard: slides[i].storyboard, profile })); } catch (e) { fail(e.code || 'CAROUSEL_SLIDE_FAILED', e.status || 422, { slide: i }); } }
    const mime = plans[0].format === 'png' ? 'image/png' : 'image/jpeg';
    const entries = out.map((b, i) => ({ index: i, sha256: sha256(b), bytes: b.length, width: plans[i].W, height: plans[i].H, mime_type: mime, text_sha256: plans[i].texts.length ? sha256(canonical(plans[i].texts.map((t) => t.text))) : null }));
    const body = { version: MANIFEST_VERSION, kind: 'carousel', aspect_ratio: plans[0].ratio, format: plans[0].format, slide_count: out.length, compositor: this.compositor.id || 'unknown', slides: entries };
    const manifest = deepFreeze({ ...body, manifest_sha256: sha256(canonical(body)), assembled_at: this.now().toISOString() });
    return Object.freeze({ manifest, slides: Object.freeze(out.map((b) => Buffer.from(b))) });
  }
}
// Verifies a stored carousel against its manifest (order, count, per-slide digest and size). Pure.
function verifyCarousel(manifest, slides) {
  if (!manifest || !Array.isArray(manifest.slides) || !Array.isArray(slides) || slides.length !== manifest.slide_count || manifest.slides.length !== slides.length) return false;
  const { manifest_sha256: digest, assembled_at: _t, ...body } = manifest; if (sha256(canonical(body)) !== digest) return false;
  return manifest.slides.every((e, i) => e.index === i && Buffer.isBuffer(slides[i]) && slides[i].length === e.bytes && sha256(slides[i]) === e.sha256);
}
module.exports = { CarouselAssembler, verifyCarousel, MIN_SLIDES, MAX_SLIDES, MANIFEST_VERSION, checkCreativeText };
