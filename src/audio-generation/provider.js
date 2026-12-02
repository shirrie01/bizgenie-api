'use strict';
const { AudioProviderResponseError, AudioProviderSelectionRequiredError } = require('./errors');
const { AudioProviderPollSchema, AudioProviderSubmissionSchema } = require('./schema');
class AudioGenerationProvider {
  async submit(_request) { throw new Error('AudioGenerationProvider.submit is not implemented'); }
  async poll(_request) { throw new Error('AudioGenerationProvider.poll is not implemented'); }
}
class UnconfiguredAudioGenerationProvider extends AudioGenerationProvider {
  async submit() { throw new AudioProviderSelectionRequiredError(); }
  async poll() { throw new AudioProviderSelectionRequiredError(); }
}
const normalizeSubmission = (v) => { const r = AudioProviderSubmissionSchema.safeParse(v); if (!r.success) throw new AudioProviderResponseError(); return r.data; };
const normalizePoll = (v) => { const r = AudioProviderPollSchema.safeParse(v); if (!r.success) throw new AudioProviderResponseError(); return r.data; };
module.exports = { AudioGenerationProvider, UnconfiguredAudioGenerationProvider, normalizePoll, normalizeSubmission };
