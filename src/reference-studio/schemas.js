'use strict';
// BG-ACCELERATION-01 lane C: `creative-fingerprint.v1` and `continuity-manifest.v1` (docs/launch/BG_CREATIVE_INTELLIGENCE_02_ARCHITECTURE.md sections 2.2 and 2.4).
// A fingerprint describes STRUCTURE, not expression. It never carries media, frames, thumbnails, faces, voice prints, embeddings, biometric templates or transcripts
// beyond one short bounded fragment. Every schema is strict (unknown keys fail) AND a recursive key screen refuses biometric/media-bearing names at any depth,
// so a future field cannot smuggle them in under a nested object. Additive, default-off: nothing imports this module yet.
const { z } = require('zod');
const { identifier, uuid } = require('../campaigns/schema');

const METHODS = Object.freeze(['deterministic', 'model_estimated', 'human_confirmed']);
const FINGERPRINT_VERSION = 'creative-fingerprint.v1', MANIFEST_VERSION = 'continuity-manifest.v1';
const MAX_FRAGMENT_CHARS = 160;
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const hex = z.string().regex(/^#[0-9a-f]{6}$/);
const token = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/);
const num = (min, max) => z.number().finite().min(min).max(max);

// Names that may never appear as an object key anywhere inside a fingerprint or manifest.
const FORBIDDEN_KEY = /(^|_)(face|faces|facial|biometric|biometrics|voice|voiceprint|speaker|embedding|embeddings|template|transcript|transcripts|lyrics|caption_text|subtitle|subtitles|media|bytes|blob|base64|data_uri|image|images|frame|frames|thumbnail|thumbnails|keyframe|keyframes|audio_clip|video|raw|pixels|url|uri|path|likeness)(_|$)/i;
function findForbiddenKey(value, trail = '', depth = 0) {
  if (depth > 12) return trail || '(too deep)';
  if (Array.isArray(value)) { for (let i = 0; i < value.length; i++) { const r = findForbiddenKey(value[i], `${trail}[${i}]`, depth + 1); if (r) return r; } return null; }
  if (value && typeof value === 'object') { for (const [k, v] of Object.entries(value)) { if (FORBIDDEN_KEY.test(k)) return `${trail}.${k}`; const r = findForbiddenKey(v, `${trail}.${k}`, depth + 1); if (r) return r; } }
  return null;
}
const screenKeys = (v, ctx) => { const bad = findForbiddenKey(v); if (bad) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `forbidden biometric or media field: ${bad}` }); };

// A feature always states how it was obtained. Deterministic and human-confirmed values carry confidence 1; a model estimate must state less than certainty.
const feature = (valueSchema) => z.object({
  value: valueSchema, method: z.enum(METHODS), extractor_version: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/), confidence: num(0, 1),
}).strict().superRefine((f, ctx) => {
  if (f.method !== 'model_estimated' && f.confidence !== 1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['confidence'], message: 'deterministic and human_confirmed features carry confidence 1' });
  if (f.method === 'model_estimated' && f.confidence >= 1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['confidence'], message: 'a model estimate cannot claim certainty' });
});

const FRAMING = ['close', 'medium', 'wide', 'mixed', 'unknown'], MOTION = ['static', 'pan', 'push', 'handheld', 'mixed', 'unknown'];
const PERFORMANCE = ['product', 'performance', 'narrative', 'ugc', 'other', 'unknown'], ARC = ['hook_payoff', 'problem_solution', 'story', 'list', 'demonstration', 'other', 'unknown'];
const TEMPO = ['slow', 'medium', 'fast', 'none', 'unknown'];

const features = z.object({
  duration_seconds: feature(num(0, 7200)).optional(),
  resolution: feature(z.object({ width: z.number().int().min(1).max(16384), height: z.number().int().min(1).max(16384) }).strict()).optional(),
  fps: feature(num(0, 240)).optional(),
  scene_count: feature(z.number().int().min(0).max(2000)).optional(),
  scene_durations_seconds: feature(z.array(num(0, 7200)).max(500)).optional(),
  average_shot_length_seconds: feature(num(0, 7200)).optional(),
  cuts_per_minute: feature(num(0, 6000)).optional(),
  hook_window: feature(z.object({ window_seconds: num(0.5, 30), cuts_in_window: z.number().int().min(0).max(500), first_cut_seconds: num(0, 7200).nullable(), mean_luma: num(0, 1).nullable() }).strict()).optional(),
  palette: feature(z.object({ dominant: z.array(z.object({ hex, share: num(0, 1) }).strict()).max(8), mean_luma: num(0, 1), luma_contrast: num(0, 1) }).strict()).optional(),
  audio: feature(z.object({ has_audio: z.boolean(), integrated_loudness_lufs: num(-100, 10).nullable() }).strict()).optional(),
  audio_speech_music_silence_ratio: feature(z.object({ speech: num(0, 1), music: num(0, 1), silence: num(0, 1) }).strict()).optional(),
  tempo_band: feature(z.enum(TEMPO)).optional(),
  framing_mix: feature(z.enum(FRAMING)).optional(),
  camera_motion: feature(z.enum(MOTION)).optional(),
  text_overlay_present: feature(z.boolean()).optional(),
  hook_type: feature(z.enum(['curiosity', 'shock', 'problem', 'authority', 'list', 'unknown'])).optional(),
  narrative_arc: feature(z.enum(ARC)).optional(),
  performance_type: feature(z.enum(PERFORMANCE)).optional(),
  cta_present: feature(z.boolean()).optional(),
  // The ONLY free-text allowance: a short quoted-length fragment for analysis, bounded, single line, never a transcript.
  quoted_fragment: feature(z.string().min(1).max(MAX_FRAGMENT_CHARS).regex(/^[^\n\r\u0000-\u001f]*$/)).optional(),
}).strict();

const CreativeFingerprintV1 = z.object({
  schema: z.literal(FINGERPRINT_VERSION),
  asset_ref: z.object({ asset_id: uuid, sha256 }).strict(),
  scope: z.object({ tenant_id: identifier, project_id: identifier, brand_id: identifier }).strict(),
  extractor: z.object({ tier: z.enum(['T1', 'T2', 'T3']), extractor_version: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/), parameters: z.record(z.string().max(64), z.union([z.number().finite(), z.string().max(64), z.boolean()])).refine((o) => Object.keys(o).length <= 16) }).strict(),
  created_at: z.string().datetime({ offset: true }),
  features,
}).strict().superRefine(screenKeys);

const sceneSource = z.object({ kind: z.enum(['generated_clip', 'composited', 'supplied']), ref: identifier }).strict();
const Scene = z.object({
  index: z.number().int().min(0).max(199),
  duration_seconds: num(0.1, 3600),
  camera_tokens: z.array(token).max(12), lens_tokens: z.array(token).max(8), lighting_tokens: z.array(token).max(12),
  palette: z.array(hex).max(8), locations: z.array(token).max(8), props: z.array(token).max(16),
  product_reference_assets: z.array(z.object({ asset_id: uuid, rights_checked: z.literal(true) }).strict()).max(3),
  character_descriptors: z.array(z.object({ descriptor_id: token, description: z.string().min(1).max(200).regex(/^[^\n\r]*$/), fictional: z.literal(true) }).strict()).max(8),
  seed_or_prompt_sha256: sha256.nullable(),
  source: sceneSource,
  inherits_constraints_from: z.array(z.number().int().min(0).max(199)).max(199),
}).strict();

const ContinuityManifestV1 = z.object({
  schema: z.literal(MANIFEST_VERSION),
  scope: z.object({ tenant_id: identifier, project_id: identifier, brand_id: identifier }).strict(),
  revision_id: identifier,
  fingerprint_ref: z.object({ sha256 }).strict().optional(),
  scenes: z.array(Scene).min(1).max(200),
  created_at: z.string().datetime({ offset: true }),
}).strict().superRefine((m, ctx) => {
  screenKeys(m, ctx);
  m.scenes.forEach((s, i) => {
    if (s.index !== i) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['scenes', i, 'index'], message: 'scene indexes must be contiguous from 0' });
    for (const p of s.inherits_constraints_from) if (p >= i) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['scenes', i, 'inherits_constraints_from'], message: 'constraints are inherited only from earlier scenes' });
  });
});

module.exports = { FINGERPRINT_VERSION, MANIFEST_VERSION, METHODS, MAX_FRAGMENT_CHARS, CreativeFingerprintV1, ContinuityManifestV1, findForbiddenKey };
