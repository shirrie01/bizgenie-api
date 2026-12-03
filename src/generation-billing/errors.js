class GenerationBillingError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.code = code;
  }
}

class GenerationCreditsUnavailableError extends GenerationBillingError {
  constructor() {
    super(
      402,
      "GENERATION_CREDITS_UNAVAILABLE",
      "There are not enough credits to run this generation"
    );
  }
}

class GenerationBillingUnavailableError extends GenerationBillingError {
  constructor() {
    super(
      503,
      "GENERATION_BILLING_UNAVAILABLE",
      "Generation billing is temporarily unavailable"
    );
  }
}

class GenerationBillingAuthorityError extends GenerationBillingError {
  constructor() {
    super(
      503,
      "GENERATION_BILLING_UNAVAILABLE",
      "Generation billing is temporarily unavailable"
    );
  }
}

// The generation may already have been dispatched (or its outcome is unknown). Credits stay reserved and a retry must not dispatch again.
// `jobId` is the billing/generation-job id; `generationId` is the provider-facing generation id when it differs (e.g. the video generation record the client can GET).
class GenerationReconciliationRequiredError extends GenerationBillingError {
  constructor({ jobId = null, generationId = null } = {}) {
    super(409, "GENERATION_RECONCILIATION_REQUIRED", "Check the original generation before retrying");
    this.job_id = typeof jobId === "string" ? jobId : null;
    this.generation_id = typeof generationId === "string" ? generationId : this.job_id;
  }
}

function responseBody(error, kind) {
  const body = {
    status: "failed",
    error: {
      code: error.code,
      message: error.message,
    },
  };

  if (error instanceof GenerationReconciliationRequiredError && error.generation_id) {
    body.error.generation_id = error.generation_id;
    if (error.job_id && error.job_id !== error.generation_id) body.error.job_id = error.job_id;
  }
  if (kind === "script") body.script_body = "";
  if (kind === "image") body.media = null;
  if (kind === "video") body.video = null;
  return body;
}

function sendGenerationBillingError(error, res, { kind }) {
  if (!(error instanceof GenerationBillingError)) return false;
  res.status(error.status).json(responseBody(error, kind));
  return true;
}

module.exports = {
  GenerationBillingAuthorityError,
  GenerationBillingError,
  GenerationReconciliationRequiredError,
  GenerationBillingUnavailableError,
  GenerationCreditsUnavailableError,
  sendGenerationBillingError,
};
