'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CreativeFingerprintV1, ContinuityManifestV1, findForbiddenKey, MAX_FRAGMENT_CHARS } = require('../src/reference-studio/schemas');

const det = (value) => ({ value, method: 'deterministic', extractor_version: 'fp-t1.1', confidence: 1 });
const est = (value, confidence = 0.6) => ({ value, method: 'model_estimated', extractor_version: 'fp-t2.1', confidence });
const fp = (features = {}, over = {}) => ({ schema: 'creative-fingerprint.v1', asset_ref: { asset_id: '22222222-2222-4222-8222-222222222222', sha256: 'a'.repeat(64) }, scope: { tenant_id: 't', project_id: 'p', brand_id: 'b' }, extractor: { tier: 'T1', extractor_version: 'fp-t1.1', parameters: { scene_threshold: 0.3 } }, created_at: '2026-12-02T12:00:00Z', features: { duration_seconds: det(6), scene_count: det(3), cuts_per_minute: det(20), ...features }, ...over });
const scene = (i, o = {}) => ({ index: i, duration_seconds: 2, camera_tokens: ['static'], lens_tokens: ['35mm'], lighting_tokens: ['soft'], palette: ['#ff0000'], locations: ['kitchen'], props: [], product_reference_assets: [], character_descriptors: [{ descriptor_id: 'host', description: 'a fictional cheerful presenter in a green apron', fictional: true }], seed_or_prompt_sha256: 'b'.repeat(64), source: { kind: 'generated_clip', ref: 'clip1' }, inherits_constraints_from: i ? [i - 1] : [], ...o });
const man = (scenes = [scene(0), scene(1)], o = {}) => ({ schema: 'continuity-manifest.v1', scope: { tenant_id: 't', project_id: 'p', brand_id: 'b' }, revision_id: 'rev1', scenes, created_at: '2026-12-02T12:00:00Z', ...o });

test('a structure-only fingerprint validates, including model-estimated and human-confirmed features', () => {
  assert.equal(CreativeFingerprintV1.safeParse(fp()).success, true);
  assert.equal(CreativeFingerprintV1.safeParse(fp({ framing_mix: est('close'), hook_type: { value: 'shock', method: 'human_confirmed', extractor_version: 'ui.1', confidence: 1 }, quoted_fragment: est('buy one get one free') })).success, true);
});
test('method, extractor_version and confidence are mandatory and coherent on every feature', () => {
  for (const bad of [{ value: 6 }, { value: 6, method: 'guess', extractor_version: 'x', confidence: 1 }, { value: 6, method: 'deterministic', confidence: 1 }, { value: 6, method: 'deterministic', extractor_version: 'x' }, { value: 6, method: 'deterministic', extractor_version: 'x', confidence: 0.9 }, { value: 'close', method: 'model_estimated', extractor_version: 'x', confidence: 1 }, { value: 6, method: 'deterministic', extractor_version: 'x', confidence: 1, note: 'extra' }]) assert.equal(CreativeFingerprintV1.safeParse(fp({ duration_seconds: bad })).success, false, JSON.stringify(bad));
});
test('version literal, scope and asset reference are required and strict', () => {
  for (const o of [{ schema: 'creative-fingerprint.v2' }, { scope: undefined }, { asset_ref: { asset_id: 'x', sha256: 'a'.repeat(64) } }, { asset_ref: undefined }, { stray: 1 }]) assert.equal(CreativeFingerprintV1.safeParse({ ...fp(), ...o }).success, false, JSON.stringify(o));
});
test('biometric and media-bearing fields are forbidden at any depth, under any spelling', () => {
  const names = ['faces', 'face_embedding', 'voiceprint', 'voice_print', 'biometric_template', 'speaker_embedding', 'transcript', 'full_transcript', 'lyrics', 'media', 'thumbnail', 'keyframe_bytes', 'frame_data', 'image', 'raw_pixels', 'base64', 'data_uri', 'likeness', 'source_url', 'media_path'];
  for (const n of names) {
    assert.equal(CreativeFingerprintV1.safeParse(fp({}, { [n]: 'x' })).success, false, 'top-level ' + n);
    assert.equal(CreativeFingerprintV1.safeParse(fp({ [n]: det('x') })).success, false, 'feature ' + n);
    assert.equal(CreativeFingerprintV1.safeParse(fp({}, { extractor: { tier: 'T1', extractor_version: 'x', parameters: { [n]: 1 } } })).success, false, 'parameters ' + n);
    assert.equal(CreativeFingerprintV1.safeParse(fp({ palette: det({ dominant: [], mean_luma: 0.1, luma_contrast: 0.1, [n]: 1 }) })).success, false, 'nested ' + n);
    assert.ok(findForbiddenKey({ a: [{ b: { [n]: 1 } }] }), n);
  }
});
test('the only free text is one short single-line fragment', () => {
  const q = (s) => CreativeFingerprintV1.safeParse(fp({ quoted_fragment: est(s) })).success;
  assert.equal(q('x'.repeat(MAX_FRAGMENT_CHARS)), true); assert.equal(q('x'.repeat(MAX_FRAGMENT_CHARS + 1)), false); assert.equal(q('line1\nline2'), false); assert.equal(q(''), false);
  assert.equal(CreativeFingerprintV1.safeParse(fp({ narrative_arc: est('a long free text description of the story') })).success, false, 'enumerations only');
});
test('numeric bounds hold (no NaN/Infinity, no negative or absurd values)', () => {
  for (const v of [-1, NaN, Infinity, 1e9]) assert.equal(CreativeFingerprintV1.safeParse(fp({ duration_seconds: det(v) })).success, false, String(v));
  assert.equal(CreativeFingerprintV1.safeParse(fp({ palette: det({ dominant: Array(9).fill({ hex: '#000000', share: 0.1 }), mean_luma: 0.2, luma_contrast: 0.1 }) })).success, false);
  assert.equal(CreativeFingerprintV1.safeParse(fp({ palette: det({ dominant: [{ hex: 'red', share: 0.1 }], mean_luma: 0.2, luma_contrast: 0.1 }) })).success, false);
});

test('a continuity manifest validates; scenes are contiguous and inherit only from earlier scenes', () => {
  assert.equal(ContinuityManifestV1.safeParse(man()).success, true);
  assert.equal(ContinuityManifestV1.safeParse(man([scene(1)])).success, false, 'indexes start at 0');
  assert.equal(ContinuityManifestV1.safeParse(man([scene(0, { inherits_constraints_from: [0] })])).success, false, 'self inheritance');
  assert.equal(ContinuityManifestV1.safeParse(man([scene(0), scene(1, { inherits_constraints_from: [2] })])).success, false);
  assert.equal(ContinuityManifestV1.safeParse(man([])).success, false);
});
test('manifest characters must be fictional, product references rights-checked and capped at three, tokens bounded', () => {
  const m = (o) => ContinuityManifestV1.safeParse(man([scene(0, o)])).success;
  assert.equal(m({ character_descriptors: [{ descriptor_id: 'real', description: 'Jane Doe from the photo', fictional: false }] }), false);
  const ref = { asset_id: '22222222-2222-4222-8222-222222222222', rights_checked: true };
  assert.equal(m({ product_reference_assets: [ref] }), true); assert.equal(m({ product_reference_assets: [{ ...ref, rights_checked: false }] }), false); assert.equal(m({ product_reference_assets: [ref, ref, ref, ref] }), false);
  assert.equal(m({ camera_tokens: ['Not A Token'] }), false); assert.equal(m({ seed_or_prompt_sha256: 'short' }), false);
});
test('manifest forbids biometric and media fields too (including the voice/face on a character)', () => {
  for (const n of ['face_embedding', 'voiceprint', 'transcript', 'media', 'thumbnail', 'image', 'source_url']) {
    assert.equal(ContinuityManifestV1.safeParse(man([scene(0, { [n]: 'x' })])).success, false, n);
    assert.equal(ContinuityManifestV1.safeParse(man([scene(0, { character_descriptors: [{ descriptor_id: 'h', description: 'd', fictional: true, [n]: 'x' }] })])).success, false, n);
    assert.equal(ContinuityManifestV1.safeParse(man(undefined, { [n]: 'x' })).success, false, n);
  }
});
