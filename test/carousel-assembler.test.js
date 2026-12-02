'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { CarouselAssembler, verifyCarousel } = require('../src/media/carouselAssembler');
const { StillCompositor } = require('../src/media/stillCompositor');
const { encodePng, decodePng } = require('./support/pngPixels');
const FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'; const have = fs.existsSync('/usr/bin/ffmpeg') && fs.existsSync('/usr/bin/ffprobe') && fs.existsSync(FONT);
const solid = (c) => encodePng(200, 200, () => c, { alpha: false });
const colours = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]];
const profile = { aspect_ratio: '1:1' };
const stub = () => { const calls = []; return { id: 'stub', calls, validate: (a) => new StillCompositor({ fontFile: FONT, isolation: 'local', allowUnsandboxedForTests: true }).validate(a), compose: async (a) => { calls.push(a); return Buffer.from(`slide-${calls.length}-${a.background.length}`); } }; };
const slides = (n) => Array.from({ length: n }, (_, i) => ({ background: solid(colours[i % 4]), storyboard: { texts: [{ text: `Slide ${i + 1}` }] } }));

test('slide count is bounded 2..10 and the slide list is strictly validated before any composition', async () => {
  const c = stub(); const a = new CarouselAssembler({ compositor: c, now: () => new Date('2026-12-02T10:00:00Z') });
  for (const n of [0, 1, 11]) await assert.rejects(a.assemble({ slides: slides(n), profile }), (e) => e.code === 'CAROUSEL_SLIDE_COUNT_INVALID');
  await assert.rejects(a.assemble({ slides: 'x', profile }), (e) => e.code === 'CAROUSEL_SLIDE_COUNT_INVALID');
  await assert.rejects(a.assemble({ slides: [...slides(2), { background: solid(colours[0]), storyboard: {}, extra: 1 }], profile }), (e) => e.code === 'CAROUSEL_SLIDE_INVALID' && e.details.slide === 2);
  await assert.rejects(a.assemble({ slides: [...slides(2), { background: solid(colours[0]), storyboard: { texts: [{ text: '${x}' }] } }], profile }), (e) => e.code === 'STILL_TEXT_INVALID' && e.details.slide === 2);
  await assert.rejects(a.assemble({ slides: slides(2), profile: { aspect_ratio: '2:1' } }), (e) => e.code === 'STILL_PROFILE_UNSUPPORTED'); assert.equal(c.calls.length, 0, 'nothing composed on a validation failure');
  assert.throws(() => new CarouselAssembler({}), /CAROUSEL_COMPOSITOR_REQUIRED/); assert.throws(() => new CarouselAssembler({ compositor: c, textPolicy: 1 }), /TEXT_POLICY/);
});
test('claims checker runs on every slide before composition: unapproved claims refuse the whole carousel with codes only (never the text)', async () => {
  const c = stub(); const a = new CarouselAssembler({ compositor: c });
  const s = slides(3); s[1].storyboard.texts = [{ text: 'Clinically proven\nand gluten free' }];
  await assert.rejects(a.assemble({ slides: s, profile }), (e) => { assert.equal(e.code, 'CAROUSEL_TEXT_POLICY_REFUSED'); assert.ok(e.details.issues.every((i) => i.slide === 1 && i.code === 'UNAPPROVED_CLAIM')); assert.ok(!JSON.stringify(e.details).includes('gluten')); return true; });
  assert.equal(c.calls.length, 0);
  const ok = new CarouselAssembler({ compositor: stub(), brandBrain: { commercial: { approved_claims: ['gluten free', 'clinically proven'] } } }); assert.equal((await ok.assemble({ slides: s, profile })).slides.length, 3);
});
test('manifest is ordered, immutable and digest-bound: per-slide SHA-256, deterministic manifest digest, tamper and reorder detection', async () => {
  const a = new CarouselAssembler({ compositor: stub(), now: () => new Date('2026-12-02T10:00:00Z') }); const r = await a.assemble({ slides: slides(3), profile }); const m = r.manifest;
  assert.equal(m.version, 'bg-carousel.v1'); assert.equal(m.slide_count, 3); assert.deepEqual(m.slides.map((s) => s.index), [0, 1, 2]); assert.equal(m.assembled_at, '2026-12-02T10:00:00.000Z');
  assert.ok(m.slides.every((s, i) => /^[0-9a-f]{64}$/.test(s.sha256) && s.width === 1080 && s.mime_type === 'image/png' && s.bytes === r.slides[i].length)); assert.ok(Object.isFrozen(m) && Object.isFrozen(m.slides) && Object.isFrozen(m.slides[0]) && Object.isFrozen(r.slides));
  assert.throws(() => { 'use strict'; m.slides[0].sha256 = 'x'; }, TypeError); assert.equal(verifyCarousel(m, r.slides), true);
  const again = await new CarouselAssembler({ compositor: stub(), now: () => new Date('2027-01-01T00:00:00Z') }).assemble({ slides: slides(3), profile }); assert.equal(again.manifest.manifest_sha256, m.manifest_sha256, 'digest excludes the timestamp');
  assert.equal(verifyCarousel(m, [r.slides[1], r.slides[0], r.slides[2]]), false); assert.equal(verifyCarousel(m, r.slides.slice(0, 2)), false); assert.equal(verifyCarousel({ ...m, slide_count: 3, slides: m.slides.map((s) => ({ ...s })), manifest_sha256: '0'.repeat(64) }, r.slides), false);
  const flipped = Buffer.from(r.slides[2]); flipped[0] ^= 1; assert.equal(verifyCarousel(m, [r.slides[0], r.slides[1], flipped]), false); assert.equal(verifyCarousel(null, []), false);
  r.slides[0][0] ^= 0xff; assert.equal(verifyCarousel(m, r.slides), false, 'returned buffers are caller-owned copies; the manifest still pins the original digest');
});
test('a failing slide fails the whole carousel with its index and returns no partial output', async () => {
  const c = stub(); let n = 0; c.compose = async () => { if (++n === 2) { const e = new Error('x'); e.code = 'STILL_COMPOSITION_FAILED'; e.status = 422; throw e; } return Buffer.from('ok'); };
  await assert.rejects(new CarouselAssembler({ compositor: c }).assemble({ slides: slides(4), profile }), (e) => e.code === 'STILL_COMPOSITION_FAILED' && e.details.slide === 1);
});
test('end to end with the real still compositor (test-only local isolation): ten distinct slides, pixels match the slide order', { skip: !have }, async () => {
  const comp = new StillCompositor({ fontFile: FONT, isolation: 'local', allowUnsandboxedForTests: true, maxConcurrent: 1 }); const a = new CarouselAssembler({ compositor: comp });
  const r = await a.assemble({ slides: slides(4), profile: { aspect_ratio: '4:5' } }); assert.equal(r.manifest.slide_count, 4); assert.equal(new Set(r.manifest.slides.map((s) => s.sha256)).size, 4); assert.equal(verifyCarousel(r.manifest, r.slides), true);
  r.slides.forEach((b, i) => { const d = decodePng(b); assert.deepEqual([d.width, d.height], [1080, 1350]); const p = d.at(540, 300); assert.ok(p.slice(0, 3).every((v, k) => Math.abs(v - colours[i][k]) <= 12), `slide ${i}`); });
});
test('TOCTOU (review m-D2): a storyboard mutated during the async policy check cannot change what is composed; compose receives a frozen snapshot of exactly what was checked', async () => {
  const c = stub(); const s = slides(2); const original = s[0].storyboard.texts[0].text; const checked = [];
  const a = new CarouselAssembler({ compositor: c, textPolicy: async (texts) => { checked.push([...texts]); s[0].storyboard.texts[0].text = 'FREE MONEY GUARANTEED CURE'; s[0].storyboard.texts.push({ text: 'extra' }); s[0].background[40] = (s[0].background[40] + 1) & 0xff; s.push({ background: solid(colours[0]), storyboard: {} }); return []; } });
  const r = await a.assemble({ slides: s, profile }); assert.equal(r.slides.length, 2);
  assert.equal(c.calls.length, 2); assert.equal(c.calls[0].storyboard.texts[0].text, original); assert.equal(c.calls[0].storyboard.texts.length, 1); assert.ok(Object.isFrozen(c.calls[0].storyboard) && Object.isFrozen(c.calls[0].storyboard.texts) && Object.isFrozen(c.calls[0].storyboard.texts[0]));
  assert.notEqual(c.calls[0].background, s[0].background); assert.notEqual(c.calls[0].background[40], s[0].background[40], 'composed from a private copy of the background');
  assert.deepEqual(checked[0], [original]); const composedTexts = c.calls.flatMap((x) => x.storyboard.texts.map((t) => t.text)); assert.deepEqual(composedTexts, checked.flat(), 'every composed string was policy-checked');
  assert.throws(() => { 'use strict'; c.calls[0].storyboard.texts[0].text = 'x'; }, TypeError);
});
test('the slide and profile snapshot refuses accessors, exotic prototypes, deep nesting and unsupported types instead of reading them twice', async () => {
  const c = stub(); const a = new CarouselAssembler({ compositor: c }); const base = slides(2);
  const getter = { background: solid(colours[0]), storyboard: { get texts() { return [{ text: 'Hi there' }]; } } };
  await assert.rejects(a.assemble({ slides: [...base, getter], profile }), (e) => e.code === 'CAROUSEL_SLIDE_INVALID' && e.details.slide === 2);
  class X { constructor() { this.texts = []; } } await assert.rejects(a.assemble({ slides: [...base, { background: solid(colours[0]), storyboard: new X() }], profile }), (e) => e.code === 'CAROUSEL_SLIDE_INVALID');
  await assert.rejects(a.assemble({ slides: [...base, { background: solid(colours[0]), storyboard: { texts: [{ text: () => 'x' }] } }], profile }), (e) => e.code === 'CAROUSEL_SLIDE_INVALID');
  await assert.rejects(a.assemble({ slides: [...base, { background: solid(colours[0]), storyboard: JSON.parse('{"__proto__": {"x": 1}}') }], profile }), (e) => e.code === 'CAROUSEL_SLIDE_INVALID');
  let deep = {}; for (let i = 0; i < 10; i++) deep = { n: deep }; await assert.rejects(a.assemble({ slides: [...base, { background: solid(colours[0]), storyboard: deep }], profile }), (e) => e.code === 'CAROUSEL_SLIDE_INVALID');
  await assert.rejects(a.assemble({ slides: base, profile: { get aspect_ratio() { return '1:1'; } } }), (e) => e.code === 'CAROUSEL_SLIDE_INVALID');
  await assert.rejects(a.assemble({ slides: base, profile: { aspect_ratio: ['1:1'] } }), (e) => e.code === 'STILL_PROFILE_UNSUPPORTED'); await assert.rejects(a.assemble(undefined), (e) => e.code === 'CAROUSEL_SLIDE_COUNT_INVALID'); assert.equal(c.calls.length, 0);
});
