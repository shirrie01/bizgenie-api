const { resolveBrandBrainContext } = require("../brand-brain");
const {
  ImageContextUnavailableError,
  ImageGenerationConflictError,
  ImageGenerationError,
  ImageGenerationInternalError,
  ImageProviderUnavailableError,
} = require("./errors");
const { GenerationReconciliationRequiredError, GenerationBillingUnavailableError } = require("../generation-billing/errors");
const { classifyProviderOutcome, guardedDispatch } = require("../generation-billing/dispatch");
const { compileImagePrompt } = require("./promptCompiler");
const { normalizeProviderResult } = require("./provider");
const { ImageGenerationRequestSchema } = require("./schema");

const IMAGE_REFERENCE_RIGHT = "image.generate.reference";

class ImageGenerationService {
  constructor({
    repository,
    provider,
    brandBrainRepository,
    dispatchGuard = null,
    now = () => new Date(),
  }) {
    if (!repository || !provider || !brandBrainRepository) {
      throw new Error(
        "Image generation requires repository, provider, and Brand Brain repository dependencies"
      );
    }
    this.repository = repository;
    this.provider = provider;
    this.brandBrainRepository = brandBrainRepository;
    this.dispatchGuard = dispatchGuard;
    this.now = now;
  }

  timestamp() {
    return this.now().toISOString();
  }

  markFailed(generationId, code) {
    const completedAt = this.timestamp();
    try {
      this.repository.update(generationId, {
        status: "failed",
        error_code: code,
        updated_at: completedAt,
        completed_at: completedAt,
      });
    } catch (_error) {
      // Never replace the safe generation error with persistence diagnostics.
    }
  }

  async resolveContext(request) {
    try {
      return await resolveBrandBrainContext({
        repository: this.brandBrainRepository,
        projectId: request.project_id,
        brandId: request.brand_id,
        generationContext: {
          platform: request.platform,
          mediaType: "image",
        },
      });
    } catch (_error) {
      throw new ImageContextUnavailableError();
    }
  }

  async callProvider(providerRequest) {
    try {
      return normalizeProviderResult(await this.provider.generate(providerRequest));
    } catch (error) {
      if (error instanceof ImageGenerationError) {
        throw error;
      }
      // A refusal raised before any request was sent (spend admission/authority) is definitive; anything else from the provider boundary stays ambiguous.
      const mapped = new ImageProviderUnavailableError();
      if (classifyProviderOutcome(error) === "definitive") mapped.dispatchOutcome = "rejected";
      throw mapped;
    }
  }

  // Original result of a dispatch that was accepted and persisted: only a completed record of THIS job is returned; anything else needs reconciliation.
  async recoverCompleted(generationId, job) {
    const record = await this.repository.getByGenerationId(generationId);
    if (!record || record.status !== "completed" || !job || record.generation_job_id !== job.job_id) throw new GenerationReconciliationRequiredError({ jobId: job && job.job_id, generationId });
    return record;
  }

  async generate(value, { job } = {}) {
    const request = ImageGenerationRequestSchema.parse(value);
    if (
      job &&
      (job.project_id !== request.project_id ||
        job.actor_correlation?.auth_user_id !== request.user_id)
    ) {
      throw new ImageGenerationInternalError();
    }
    const createdAt = this.timestamp();
    const initialRecord = {
      generation_id: request.generation_id,
      parent_generation_id: request.parent_generation_id,
      execution_id: request.execution_id,
      user_id: request.user_id,
      ...(job ? { tenant_id: job.tenant_id, generation_job_id: job.job_id } : {}),
      project_id: request.project_id,
      brand_id: request.brand_id,
      campaign_id: request.campaign_id,
      content_item_id: request.content_item_id,
      image_purpose: request.image_purpose,
      aspect_ratio: request.aspect_ratio,
      status: "queued",
      created_at: createdAt,
      updated_at: createdAt,
    };
    try {
      this.repository.create(initialRecord);
    } catch (createError) {
      // A resumed reservation whose first attempt never reached the provider leaves its own unfinished record; the dispatch marker (not this record) proves no call was made.
      if (!job || !(createError instanceof ImageGenerationConflictError)) throw createError;
      const existing = await this.repository.getByGenerationId(request.generation_id);
      if (!existing || !["queued", "processing"].includes(existing.status) || existing.generation_job_id !== job.job_id) throw createError;
    }

    try {
      const brandContext = await this.resolveContext(request);
      const prompt = compileImagePrompt(request, { brandContext });
      this.repository.update(request.generation_id, {
        status: "processing",
        updated_at: this.timestamp(),
      });

      const referenceBrandId = job ? job.brand_id : request.brand_id;
      const referenceAssets = (request.reference_assets || []).map((asset) => ({
        asset_id: asset.asset_id,
        ...(referenceBrandId ? { brand_id: referenceBrandId } : {}),
        ...(job ? { tenant_id: job.tenant_id } : {}),
        project_id: request.project_id,
        requested_by_user_id: request.user_id,
        required_right: IMAGE_REFERENCE_RIGHT,
        generation_id: request.generation_id,
        execution_id: request.execution_id,
      }));
      const providerCall = () => this.callProvider({
        prompt,
        aspect_ratio: request.aspect_ratio,
        reference_assets: referenceAssets,
        metadata: {
          generation_id: request.generation_id,
          execution_id: request.execution_id,
          user_id: request.user_id,
          ...(job ? {
            tenant_id: job.tenant_id,
            generation_job_id: job.job_id,
          } : {}),
          project_id: request.project_id,
          brand_id: request.brand_id,
          campaign_id: request.campaign_id,
          content_item_id: request.content_item_id,
        },
      });
      // BG-ACC-04 C2: with a billed job the provider call runs behind the durable dispatch marker and outcome classification (same contract as video).
      const result = job
        ? await guardedDispatch({ guard: this.dispatchGuard, job, generationId: request.generation_id, call: providerCall })
        : await providerCall();
      const completedAt = this.timestamp();

      try {
        return await this.repository.update(request.generation_id, {
          status: "completed",
          approval_status: "pending",
          provider: result.provider,
          provider_job_id: result.provider_job_id,
          asset: result.asset,
          updated_at: completedAt,
          completed_at: completedAt,
        });
      } catch (persistError) {
        // The provider produced an output we could not record: it may exist and be billed, so credits stay reserved for reconciliation.
        if (job) throw new GenerationReconciliationRequiredError({ jobId: job.job_id, generationId: request.generation_id });
        throw persistError;
      }
    } catch (error) {
      if (error instanceof GenerationReconciliationRequiredError) throw error;
      if (error instanceof GenerationBillingUnavailableError) {
        // The dispatch marker could not be written, so no provider call was made.
        this.markFailed(request.generation_id, error.code);
        throw error;
      }
      const safeError =
        error instanceof ImageGenerationError
          ? error
          : new ImageGenerationInternalError();
      this.markFailed(request.generation_id, safeError.code);
      throw safeError;
    }
  }
}

module.exports = { ImageGenerationService };
