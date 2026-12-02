'use strict';
class AudioGenerationError extends Error {
  constructor(status, code, message) { super(message); this.name = this.constructor.name; this.status = status; this.code = code; }
}
class AudioProviderSelectionRequiredError extends AudioGenerationError { constructor() { super(503, 'AUDIO_PROVIDER_SELECTION_REQUIRED', 'No audio provider is configured'); } }
class AudioProviderResponseError extends AudioGenerationError { constructor() { super(502, 'AUDIO_PROVIDER_RESPONSE_INVALID', 'Audio provider returned an invalid response'); } }
class AudioRequestInvalidError extends AudioGenerationError { constructor() { super(400, 'AUDIO_REQUEST_INVALID', 'Audio generation request validation failed'); } }
module.exports = { AudioGenerationError, AudioProviderSelectionRequiredError, AudioProviderResponseError, AudioRequestInvalidError };
