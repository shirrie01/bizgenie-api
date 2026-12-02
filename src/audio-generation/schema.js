'use strict';
// Provider-neutral audio generation contract (C6), mirroring src/video-generation/schema.js. Asset kinds: narration, music, sfx.
const { z } = require('zod');
const identifier = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'Invalid identifier');
const AUDIO_KINDS = Object.freeze(['narration', 'music', 'sfx']);
const MAX_AUDIO_SECONDS = 60;
const AudioGenerationRequestSchema = z.object({
  execution_id: identifier,
  generation_id: identifier,
  user_id: identifier,
  project_id: identifier,
  kind: z.enum(AUDIO_KINDS),
  text: z.string().trim().min(1).max(2000).optional(),
  duration_seconds: z.number().finite().min(0.5).max(MAX_AUDIO_SECONDS),
  provider_model: z.string().trim().min(1).max(256).optional(),
}).strict().refine((r) => r.kind !== 'narration' || typeof r.text === 'string', { message: 'narration requires text' });
const AudioAssetSourceSchema = z.object({
  mime_type: z.enum(['audio/wav']),
  bytes: z.instanceof(Buffer).refine((b) => b.length > 44 && b.length <= 8 * 1024 * 1024),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  duration_seconds: z.number().finite().positive().max(MAX_AUDIO_SECONDS),
}).strict();
const AudioProviderSubmissionSchema = z.object({ provider: z.string().trim().min(1).max(100), provider_job_id: z.string().trim().min(1).max(1000), provider_model: z.string().trim().min(1).max(256) }).strict();
const AudioProviderPollSchema = z.object({
  provider: z.string().trim().min(1).max(100), provider_job_id: z.string().trim().min(1).max(1000), provider_model: z.string().trim().min(1).max(256),
  status: z.enum(['processing', 'completed', 'failed']), asset_source: AudioAssetSourceSchema.optional(), error_code: z.literal('AUDIO_PROVIDER_FAILED').optional(),
}).strict().superRefine((r, ctx) => {
  if (r.status === 'completed' && !r.asset_source) ctx.addIssue({ code: 'custom', path: ['asset_source'], message: 'required when completed' });
  if (r.status !== 'completed' && r.asset_source) ctx.addIssue({ code: 'custom', path: ['asset_source'], message: 'only when completed' });
  if (r.status === 'failed' && !r.error_code) ctx.addIssue({ code: 'custom', path: ['error_code'], message: 'required when failed' });
});
module.exports = { AUDIO_KINDS, MAX_AUDIO_SECONDS, AudioGenerationRequestSchema, AudioAssetSourceSchema, AudioProviderSubmissionSchema, AudioProviderPollSchema };
