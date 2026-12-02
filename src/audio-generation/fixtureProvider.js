'use strict';
// FIXTURE ONLY (BG-ACC-01 C6): a deterministic, offline audio "provider" for tests and rehearsal. It makes NO network call, uses NO credentials and produces SYNTHETIC audio:
// narration = speech-like syllable-gated tones seeded from the text digest; music = a slow chord; sfx = a short decaying sweep. The output is never a real voice or real music.
// Real provider selection (and its licences) is UNRESOLVED; the licence record attached here has licence_type "fixture" and is refused by the licence validator unless fixtures are explicitly allowed.
const { createHash } = require('node:crypto');
const { AudioGenerationProvider, normalizePoll, normalizeSubmission } = require('./provider');
const { AudioGenerationRequestSchema } = require('./schema');
const { AudioRequestInvalidError, AudioGenerationError } = require('./errors');

const RATE = 48000;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
function seeded(seedHex) { let s = parseInt(seedHex.slice(0, 8), 16) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
function wav(samples) { // mono 16-bit PCM
  const data = Buffer.alloc(samples.length * 2); samples.forEach((v, i) => data.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), i * 2));
  const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
function synth(kind, text, seconds) {
  const n = Math.round(seconds * RATE); const out = new Float64Array(n); const rnd = seeded(sha256(`${kind}:${text || ''}:${seconds}`));
  if (kind === 'narration') { // syllable gating at roughly 4 Hz with per-syllable pitch drawn from the text digest
    const syl = Math.round(0.25 * RATE); let f = 140 + rnd() * 80;
    for (let i = 0; i < n; i++) { if (i % syl === 0) f = 120 + rnd() * 120; const p = (i % syl) / syl; const env = Math.sin(Math.PI * p) ** 2 * (p < 0.9 ? 1 : 0.2); const t = i / RATE; out[i] = 0.35 * env * (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(2 * Math.PI * 2 * f * t) + 0.25 * Math.sin(2 * Math.PI * 3 * f * t)) / 1.75; }
  } else if (kind === 'music') { const base = 110 * 2 ** (Math.floor(rnd() * 5) / 12); for (let i = 0; i < n; i++) { const t = i / RATE; const fade = Math.min(1, t / 0.2, (seconds - t) / 0.2); out[i] = 0.3 * fade * (Math.sin(2 * Math.PI * base * t) + Math.sin(2 * Math.PI * base * 1.25 * t) + Math.sin(2 * Math.PI * base * 1.5 * t)) / 3; } }
  else { for (let i = 0; i < n; i++) { const t = i / RATE; out[i] = 0.5 * Math.exp(-6 * t / seconds) * Math.sin(2 * Math.PI * (400 + 1200 * t / seconds) * t); } }
  return wav(out);
}

class FixtureAudioGenerationProvider extends AudioGenerationProvider {
  constructor({ maxJobs = 64, pollsBeforeComplete = 1 } = {}) { super(); this.id = 'fixture.audio.v1'; this.maxJobs = maxJobs; this.pollsBeforeComplete = pollsBeforeComplete; this.jobs = new Map(); }
  async submit(request) {
    const parsed = AudioGenerationRequestSchema.safeParse(request); if (!parsed.success) throw new AudioRequestInvalidError();
    const r = parsed.data; const jobId = `fixture-${sha256(JSON.stringify([r.user_id, r.project_id, r.execution_id, r.generation_id, r.kind, r.text || '', r.duration_seconds])).slice(0, 24)}`; // tenant-bound (review m-D6)
    if (!this.jobs.has(jobId)) { if (this.jobs.size >= this.maxJobs) throw new AudioGenerationError(429, 'AUDIO_FIXTURE_CAPACITY', 'Fixture provider capacity reached'); this.jobs.set(jobId, { request: r, polls: 0, owner: `${r.user_id}\u0000${r.project_id}` }); }
    return normalizeSubmission({ provider: this.id, provider_job_id: jobId, provider_model: r.provider_model || 'fixture-synth-1' });
  }
  // poll({ provider_job_id, user_id, project_id }): the caller's tenant must match the submitting tenant. A job that exists but belongs to another tenant answers EXACTLY like an unknown job (no oracle).
  async poll({ provider_job_id: jobId, user_id: userId, project_id: projectId } = {}) {
    let job = typeof jobId === 'string' && typeof userId === 'string' && typeof projectId === 'string' ? this.jobs.get(jobId) : undefined;
    if (job && job.owner !== `${userId}\u0000${projectId}`) job = undefined;
    if (!job) return normalizePoll({ provider: this.id, provider_job_id: String(jobId || 'unknown').slice(0, 200) || 'unknown', provider_model: 'fixture-synth-1', status: 'failed', error_code: 'AUDIO_PROVIDER_FAILED' });
    job.polls += 1; const base = { provider: this.id, provider_job_id: jobId, provider_model: job.request.provider_model || 'fixture-synth-1' };
    if (job.polls <= this.pollsBeforeComplete) return normalizePoll({ ...base, status: 'processing' });
    const bytes = synth(job.request.kind, job.request.text, job.request.duration_seconds);
    return normalizePoll({ ...base, status: 'completed', asset_source: { mime_type: 'audio/wav', bytes, sha256: sha256(bytes), duration_seconds: job.request.duration_seconds } });
  }
}
module.exports = { FixtureAudioGenerationProvider, synth, RATE };
