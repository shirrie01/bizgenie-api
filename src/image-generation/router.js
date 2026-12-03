const express = require("express");
const { sendGenerationBillingError, assertSharedDispatchLedger } = require("../generation-billing");
const {
  ImageGenerationValidationError,
  formatZodIssues,
  sendImageGenerationError,
} = require("./errors");
const { ImageGenerationRequestSchema } = require("./schema");

function parseRequest(value) {
  const result = ImageGenerationRequestSchema.safeParse(value);
  if (!result.success) {
    throw new ImageGenerationValidationError(
      formatZodIssues(result.error.issues)
    );
  }
  return result.data;
}

function createImageGenerationRouter({
  service,
  generationBillingOrchestrator,
  logger = console,
}) {
  if (!service) {
    throw new Error("An image generation service is required");
  }
  // The billing orchestrator and the image provider guard must share ONE durable ledger (or neither): see generation-billing/dispatch.js.
  assertSharedDispatchLedger({ orchestrator: generationBillingOrchestrator, guard: service.dispatchGuard, path: "image" });

  const router = express.Router();

  router.post("/", async (req, res, next) => {
    let input;
    try {
      input = parseRequest(req.body);
      const operation = () => service.generate(input, {
        job: res.locals.generationJob,
      });
      const record = res.locals.generationJob
        ? await generationBillingOrchestrator.execute({
            job: res.locals.generationJob,
            expectedExecutionClass: "image.normal",
            operation,
            resumeIfNotDispatched: service.dispatchGuard && service.dispatchGuard.ledger,
            recover: () => service.recoverCompleted(input.generation_id, res.locals.generationJob),
          })
        : await operation();
      logger.info?.("image generation completed", {
        execution_id: record.execution_id,
        generation_id: record.generation_id,
        status: record.status,
        provider: record.provider,
      });

      return res.json({
        status: record.status,
        execution_id: record.execution_id,
        generation_id: record.generation_id,
        media: {
          provider: record.provider,
          provider_job_id: record.provider_job_id,
          asset: record.asset,
          aspect_ratio: record.aspect_ratio,
          approval_status: record.approval_status,
          created_at: record.created_at,
          completed_at: record.completed_at,
        },
      });
    } catch (error) {
      logger.warn?.("image generation failed", {
        execution_id: input?.execution_id,
        generation_id: input?.generation_id,
        code: error?.code || "IMAGE_GENERATION_INTERNAL_ERROR",
      });
      return next(error);
    }
  });

  router.use((error, _req, res, next) => {
    if (sendGenerationBillingError(error, res, { kind: "image" })) {
      return;
    }
    if (sendImageGenerationError(error, res)) {
      return;
    }
    next(error);
  });

  return router;
}

module.exports = { createImageGenerationRouter };
