// Premium application composition (BG-LAUNCH-001). createApp() already mounts quote/confirm generation, creative jobs, customer media intake, social publishing, learning
// and staged strategy workflows, but every one of them is null (503 SERVICE_UNAVAILABLE) unless a caller composes it, and createProductionApp() composed none of them.
// This module composes the EXISTING services from the environment, behind explicit activation flags, and fails closed:
//   * every flag defaults to false; enabling any of them requires BIZGENIE_ENVIRONMENT=staging|production (src/activation/config.js);
//   * a capability whose dependency is missing throws ActivationConfigurationError at startup instead of starting half-configured;
//   * no secret is read here except through the existing provider/storage compositions; nothing is logged but names and booleans.
// It adds no business rule. Credits, idempotency, fencing, tenancy and authority checks stay in the services it wires.
//
//   QUOTED_GENERATION_ENABLED     durable quote/confirm + creative jobs + the execution worker's services
//                                 (text needs TEXT_GENERATION_MODEL; image and video follow IMAGE_/VIDEO_GENERATION_ENABLED of the media composition)
//   MEDIA_INTAKE_ENABLED          customer media intake (needs MEDIA_RIGHTS_POLICY_VERSION + MEDIA_RIGHTS_POLICY_STATEMENT and a real inspector passed in `mediaInspector`)
//   SOCIAL_PUBLISHING_ENABLED     social OAuth, connections and the dispatch outbox (SOCIAL_PLATFORMS=comma list; each needs a registered connector AND reviewed configuration)
//   LEARNING_ENABLED              persisted performance evidence and recommendations (needs SOCIAL_PUBLISHING_ENABLED and LEARNING_EVIDENCE_MAX_AGE_HOURS)
//   STRATEGY_WORKFLOWS_ENABLED    staged strategy -> draft workflows (needs QUOTED_GENERATION_ENABLED, STRATEGY_WORKFLOW_POLICY_VERSION,
//                                 STRATEGY_WORKFLOW_PRICE_POLICY_ID; no approved workflow pricing exists yet, so this stays off until a founder-approved policy is supplied)
const { ActivationConfigurationError, activationFlag, requireActivationEnvironment } = require("./config");

const FLAGS = ["QUOTED_GENERATION_ENABLED", "MEDIA_INTAKE_ENABLED", "SOCIAL_PUBLISHING_ENABLED", "LEARNING_ENABLED", "STRATEGY_WORKFLOWS_ENABLED"];
const need = (cond, message) => { if (!cond) throw new ActivationConfigurationError(message); };
const positiveInt = (env, name, fallback = null) => {
  const raw = env[name];
  if (raw === undefined || raw === "") { need(fallback !== null, `${name} is required`); return fallback; }
  const n = Number(raw); need(Number.isSafeInteger(n) && n > 0, `${name} must be a positive integer`); return n;
};

async function createPremiumComposition({
  pool, billing, media, brandBrainRepository, videoGenerationRepository, scriptGenerator, branding,
  env = process.env, logger = console, now = () => new Date(),
  toolchainCheck = require("../media/toolchainSelfTest").runToolchainSelfTest, // test seam only; not reachable from the environment
  mediaInspector = null, connectors = null, workflowStageHandlerFactory = null,
  socialKeyProvider = null, socialFetch = undefined,
  founderVideoSpendPool = null, dispatchGuard = null,
  providerSpend = null, providerSpendOperations = null, // Server-owned only; never loaded from customer input or enabled by a daily budget.
} = {}) {
  const founderConfig=require('../provider-spend/founderVideoConfig').apiVideoConfig(env);
  let unscannedAccepted = false;
  const flags = Object.fromEntries(FLAGS.map((name) => [name, activationFlag(env, name)]));
  const enabled = Object.values(flags).some(Boolean);
  const off = Object.freeze({
    enabled: false, flags, capabilities: Object.freeze({}), generationQuoteService: null, generationExecutionPolicy: null, mediaIntakeService: null,
    socialPublishingService: null, learningService: null, strategyWorkflowService: null, generationWorker: null, jobs: null, describe: () => ({ enabled: false, flags }),
  });
  if(founderConfig)need(flags.QUOTED_GENERATION_ENABLED&&!providerSpend&&!providerSpendOperations,'Founder video requires isolated quoted composition');
  if (!enabled) return off;
  requireActivationEnvironment(env);
  need(pool && billing?.billingRepository && brandBrainRepository, "Premium composition requires the database pool, billing and Brand Brain");
  const billingRepository = billing.billingRepository;
  if(founderConfig)need(media?.videoEnabled===true&&!media?.imageEnabled&&media?.mediaEnabled===true,'Founder video requires isolated durable video media');
  const founderAcceptance=await require('../provider-spend/founderVideoRuntime').createFounderVideoRuntime({config:founderConfig,applicationPool:pool,spendPool:founderVideoSpendPool});

  const { GenerationExecutionPolicy } = require("../generation-quotes/executionPolicy");
  const { PostgresGenerationQuoteService } = require("../generation-quotes/service");
  const { PostgresGenerationJobRepository } = require("../generation-jobs");
  const jobs = new PostgresGenerationJobRepository({ pool });

  let generationQuoteService = null; let generationExecutionPolicy = null; let generationWorker = null; let strategyWorkflowService = null;
  let mediaIntakeService = null; let socialPublishingService = null; let learningService = null;
  const capabilities = {};

  if (flags.QUOTED_GENERATION_ENABLED) {
    const profiles = {};
    if (env.TEXT_GENERATION_MODEL) { need(typeof scriptGenerator === "function", "TEXT_GENERATION_MODEL needs the script generator"); profiles["text.standard"] = { id: "vertex.text", version: 1, provider_model: env.TEXT_GENERATION_MODEL }; }
    if (media?.imageEnabled) profiles["image.normal"] = { id: "openai.image", version: 1, provider_model: media.imageProvider.model, aspect_ratio: env.IMAGE_ASPECT_RATIO || "1:1" };
    if (media?.videoEnabled) {
      const { modelForQuality } = require("../video-generation");
      const duration = positiveInt(env, "VIDEO_DURATION_SECONDS", 4); need([4, 6, 8].includes(duration), "VIDEO_DURATION_SECONDS must be 4, 6 or 8");
      const aspect = env.VIDEO_ASPECT_RATIO || "9:16"; need(["9:16", "16:9"].includes(aspect), "VIDEO_ASPECT_RATIO must be 9:16 or 16:9");
      profiles["video.normal"] = { id: "veo.normal", version: 1, provider_model: modelForQuality("normal"), aspect_ratio: aspect, duration_seconds: duration };
      if(!founderAcceptance)profiles["video.premium"] = { id: "veo.premium", version: 1, provider_model: modelForQuality("premium"), aspect_ratio: aspect, duration_seconds: duration };
    }
    need(Object.keys(profiles).length > 0, "QUOTED_GENERATION_ENABLED needs at least one generation capability (TEXT_GENERATION_MODEL, IMAGE_GENERATION_ENABLED or VIDEO_GENERATION_ENABLED)");
    generationQuoteService = new PostgresGenerationQuoteService({ billingRepository, profiles, now, ...(founderAcceptance?.quoteOptions||{}) });
    generationExecutionPolicy = new GenerationExecutionPolicy({ mode: "quoted_v1", quoteService: generationQuoteService });

    const { ExistingTextGenerationAdapter } = require("../generation-quotes/textAdapter");
    const { ExistingCreativeServicesAdapter } = require("../generation-quotes/creativeAdapter");
    const { QuotedExecutionRouter } = require("../generation-quotes/executionRouter");
    const { FencedGenerationWorker } = require("../generation-quotes/worker");
    let stageHandler = null;
    if (flags.STRATEGY_WORKFLOWS_ENABLED) {
      need(profiles["text.standard"], "STRATEGY_WORKFLOWS_ENABLED needs text generation (TEXT_GENERATION_MODEL)");
      const version = env.STRATEGY_WORKFLOW_POLICY_VERSION; const priceId = env.STRATEGY_WORKFLOW_PRICE_POLICY_ID; const source = env.STRATEGY_WORKFLOW_POLICY_SOURCE;
      need(version && priceId && source, "STRATEGY_WORKFLOWS_ENABLED needs STRATEGY_WORKFLOW_POLICY_VERSION, STRATEGY_WORKFLOW_POLICY_SOURCE and STRATEGY_WORKFLOW_PRICE_POLICY_ID (a founder-approved workflow price policy)");
      Object.assign(profiles["text.standard"], { workflow_policy_version: version, workflow_policy_source: source, workflow_price_policy_id: priceId });
      generationQuoteService.profiles["text.standard"] = profiles["text.standard"];
      const { StrategyWorkflowService } = require("../strategy-workflows/service");
      strategyWorkflowService = new StrategyWorkflowService({ quoteService: generationQuoteService, policyVersion: version, enabled: true });
      generationQuoteService.strategyWorkflowService = strategyWorkflowService;
      const { StrategyStageHandler } = require("../strategy-workflows/stageHandler");
      stageHandler = (workflowStageHandlerFactory || (() => new StrategyStageHandler()))();
    }
    const text = profiles["text.standard"] ? new ExistingTextGenerationAdapter({ jobs, generator: scriptGenerator, branding, executionPolicy: generationExecutionPolicy, stageHandler, dispatchGuard }) : null;
    let creative = null;
    if (media?.imageEnabled || media?.videoEnabled) {
      const { ImageGenerationService, InMemoryImageGenerationRepository } = require("../image-generation");
      const { VideoGenerationService } = require("../video-generation");
      // The same services createApp builds, over the same repositories, so a job executed by the worker and one inspected through a route agree.
      const imageService = media.imageEnabled ? new ImageGenerationService({ repository: new InMemoryImageGenerationRepository(), provider: media.imageProvider, brandBrainRepository, dispatchGuard }) : null;
      const videoService = media.videoEnabled ? new VideoGenerationService({ repository: videoGenerationRepository, provider: media.videoProvider, assetStore: media.videoAssetStore, referenceAssetLoader: media.videoReferenceAssetLoader, brandBrainRepository, dispatchGuard, assetProof: (media.mediaAssetRepository && media.mediaPreviewStorage ? require("../video-generation/assetProof").createVideoAssetProof({ mediaAssets: media.mediaAssetRepository, storage: media.mediaPreviewStorage }) : null), now }) : null;
      need(!media.videoEnabled || videoGenerationRepository, "VIDEO_GENERATION_ENABLED needs the video generation repository");
      creative = new ExistingCreativeServicesAdapter({ jobs, mediaAssets: media.mediaAssetRepository, imageService, videoService, executionPolicy: generationExecutionPolicy });
    }
    // Fail closed: with a dispatch ledger, every provider-calling service of the quoted worker must carry the shared guard (a missing guard would be an unguarded alternate path).
    if (dispatchGuard) { for (const [name, svc] of [["text", text], ["image", creative && creative.imageService], ["video", creative && creative.videoService]]) { if (svc && (svc.dispatchGuard !== dispatchGuard)) throw new Error(`DISPATCH_GUARD_MISSING_ON_QUOTED_${name.toUpperCase()}`); } }
    const router = new QuotedExecutionRouter({ jobs, executionPolicy: generationExecutionPolicy, text, creative });
    generationWorker = new FencedGenerationWorker({ quoteService: generationQuoteService, provider: router, executionPolicy: generationExecutionPolicy });
    if (creative && typeof creative.fenceVideoSettlement === "function") generationWorker.assetSettlementFence = (arg) => creative.fenceVideoSettlement(arg);
    if(founderAcceptance)generationWorker.providerScope=founderAcceptance.providerScopeFor(generationWorker,founderAcceptance.operationsForRow);
    else if (providerSpend || providerSpendOperations) {
      need(providerSpend && typeof providerSpendOperations === 'function', 'Monthly provider spend requires both approved durable ledger and operation authority');
      generationWorker.providerScope = require('../provider-spend/fencedWorkerScope').createFencedWorkerScope({worker:generationWorker,spend:providerSpend,operationsForRow:providerSpendOperations});
    }
    // Without this explicit scope every concrete real SDK/fetch still defaults deny; synthetic providers stay independent.
    Object.assign(capabilities, { text: Boolean(text), image: Boolean(media?.imageEnabled), video: Boolean(media?.videoEnabled), strategyWorkflows: Boolean(strategyWorkflowService) });
  } else if (flags.STRATEGY_WORKFLOWS_ENABLED) need(false, "STRATEGY_WORKFLOWS_ENABLED requires QUOTED_GENERATION_ENABLED");

  if (flags.MEDIA_INTAKE_ENABLED) {
    need(media?.mediaEnabled && media.mediaPreviewStorage && typeof media.mediaPreviewStorage.putImmutableObject === "function", "MEDIA_INTAKE_ENABLED requires durable media storage (MEDIA_STORAGE_ENABLED)");
    // Upload inspection = real structural checks (byte-level image checks, ffprobe + full decode for video) PLUS a malware scan. Three ways to get an inspector:
    //   1. inject `mediaInspector` (tests, or a future managed scanner);
    //   2. MALWARE_SCANNER=clamd with MALWARE_SCANNER_HOST/PORT: a ClamAV daemon running outside this process (allowed in staging and production);
    //   3. isolated staging only: MEDIA_INTAKE_STRUCTURAL_INSPECTION=true + MEDIA_INTAKE_ALLOW_UNSCANNED=true. Such assets are labelled UNSCANNED and the intake service refuses
    //      them unless it was explicitly told to accept them, which only this staging branch does. Production can never take path 3.
    if (!mediaInspector && (env.MALWARE_SCANNER || env.MEDIA_INTAKE_STRUCTURAL_INSPECTION === "true")) {
      const local = env.VIDEO_INSPECTION_ISOLATION === "local";
      need(!local || env.BIZGENIE_ENVIRONMENT === "staging", "VIDEO_INSPECTION_ISOLATION=local is only allowed in disposable isolated staging; production requires hardened (bubblewrap) isolation");
      const { createHardenedVideoInspector, createVideoInspector } = require("../media/videoInspection");
      const { createVideoDecodeCheck } = require("../media/videoDecode");
      const { createUploadInspector } = require("../media-intake/uploadInspector");
      const ready = await toolchainCheck({ isolation: local ? "local" : "bubblewrap" });
      need(ready?.ok, `Customer uploads are enabled but media inspection is not ready (${local ? "local" : "bubblewrap"}): ${ready?.failure || "UNKNOWN"}`);
      const parts = { videoInspector: local ? createVideoInspector({ isolation: "local" }) : createHardenedVideoInspector(), videoDecode: createVideoDecodeCheck({ isolation: local ? "local" : "bubblewrap" }) };
      if (env.MALWARE_SCANNER) {
        need(env.MALWARE_SCANNER === "clamd", "MALWARE_SCANNER must be clamd (the only supported scanner adapter)");
        need(env.MALWARE_SCANNER_HOST, "MALWARE_SCANNER=clamd requires MALWARE_SCANNER_HOST (and optionally MALWARE_SCANNER_PORT, default 3310)");
        const { createClamdScanner } = require("../media-intake/clamdScanner");
        let scanner; try { scanner = createClamdScanner({ host: env.MALWARE_SCANNER_HOST, port: positiveInt(env, "MALWARE_SCANNER_PORT", 3310), timeoutMs: positiveInt(env, "MALWARE_SCANNER_TIMEOUT_MS", 8000), maxSignatureAgeHours: positiveInt(env, "MALWARE_SCANNER_MAX_SIGNATURE_AGE_HOURS", 72), now }); } catch (error) { need(false, error.message); }
        mediaInspector = createUploadInspector({ ...parts, malwareScanner: scanner });
      } else {
        need(env.BIZGENIE_ENVIRONMENT === "staging" && env.MEDIA_INTAKE_ALLOW_UNSCANNED === "true", "MEDIA_INTAKE_STRUCTURAL_INSPECTION without a malware scanner is only allowed in staging with MEDIA_INTAKE_ALLOW_UNSCANNED=true");
        mediaInspector = createUploadInspector({ ...parts, allowUnscanned: true });
        unscannedAccepted = true;
      }
    }
    need(mediaInspector && typeof mediaInspector.inspect === "function", "MEDIA_INTAKE_ENABLED requires a malware scanner: set MALWARE_SCANNER=clamd with MALWARE_SCANNER_HOST (or, in isolated staging only, MEDIA_INTAKE_STRUCTURAL_INSPECTION=true with MEDIA_INTAKE_ALLOW_UNSCANNED=true)");
    need(env.MEDIA_RIGHTS_POLICY_VERSION && env.MEDIA_RIGHTS_POLICY_STATEMENT, "MEDIA_INTAKE_ENABLED requires MEDIA_RIGHTS_POLICY_VERSION and MEDIA_RIGHTS_POLICY_STATEMENT (reviewed rights wording)");
    const { CustomerMediaIntakeService } = require("../media-intake/service");
    mediaIntakeService = new CustomerMediaIntakeService({
      billingRepository, storage: media.mediaPreviewStorage, inspector: mediaInspector, enabled: true, allowUnscanned: unscannedAccepted, now,
      rightsPolicy: { version: env.MEDIA_RIGHTS_POLICY_VERSION, statement: env.MEDIA_RIGHTS_POLICY_STATEMENT, allowed_uses: ["campaign.preview", "image.generate.reference", "video.generate.reference"] },
    });
    capabilities.mediaIntake = true;
  }

  if (flags.SOCIAL_PUBLISHING_ENABLED) {
    const wanted = String(env.SOCIAL_PLATFORMS || "").split(",").map((s) => s.trim()).filter(Boolean);
    need(wanted.length > 0, "SOCIAL_PUBLISHING_ENABLED requires SOCIAL_PLATFORMS (for example tiktok,linkedin)");
    const registry = connectors || require("../social-connectors").registry;
    // Credential persistence is shared; TikTok's media/upload prerequisites are not OAuth prerequisites for LinkedIn.
    let runtime = null, videoRuntime = null;
    const connectorRuntime = async (name) => {
      if (!runtime) {
        let keyProvider = socialKeyProvider;
        if (!keyProvider) { try { keyProvider = require("../social-connectors/envKeyProvider").createEnvKeyProvider({ env }); } catch (error) { need(false, `Social token vault key: ${error.message}`); } }
        need(typeof keyProvider?.getKey === "function" && typeof keyProvider.keyId === "string" && keyProvider.keyId, "The social token key provider must expose keyId and getKey");
        const { PostgresSocialRuntime } = require("../social-connectors/postgresRuntime");
        const { SocialTokenVault } = require("../social-connectors/tokenVault");
        const operations = new PostgresSocialRuntime({ billingRepository, keyProvider, keyId: keyProvider.keyId, now });
        runtime = { vault: new SocialTokenVault({ driver: operations, now }), operations };
      }
      if (name !== "tiktok") return runtime;
      if (videoRuntime) return videoRuntime;
      need(media?.videoEnabled && typeof media.videoAssetStore?.videoInspector === "function" && typeof media.mediaPreviewStorage?.statPreview === "function",
        "A TikTok draft upload needs validated video generation (VIDEO_GENERATION_ENABLED with durable media storage and a working video inspector)");
      const origins = String(env.TIKTOK_UPLOAD_ORIGINS || "").split(",").map((o) => o.trim()).filter(Boolean);
      need(env.TIKTOK_UPLOAD_REVIEW_REF && origins.length, "TikTok draft upload needs TIKTOK_UPLOAD_REVIEW_REF and TIKTOK_UPLOAD_ORIGINS (the reviewed HTTPS upload origins)");
      const chunkBytes = positiveInt(env, "TIKTOK_UPLOAD_CHUNK_BYTES"); need(chunkBytes <= 33554432, "TIKTOK_UPLOAD_CHUNK_BYTES must not exceed 33554432");
      const { createApprovedVideoSource } = require("../social-connectors/approvedVideoSource");
      videoRuntime = { ...runtime,
        mediaSource: createApprovedVideoSource({ pool, storage: media.mediaPreviewStorage, videoInspector: media.videoAssetStore.videoInspector, now }),
        uploadPolicy: { reviewRef: env.TIKTOK_UPLOAD_REVIEW_REF, chunkBytes, uploadOrigins: origins } };
      return videoRuntime;
    };
    const NEEDS_RUNTIME = new Set(["tiktok", "linkedin"]);
    const platforms = {};
    for (const name of wanted) {
      const factory = registry[name];
      need(typeof factory === "function", `No connector is registered for ${name}; it cannot be enabled`);
      const extra = NEEDS_RUNTIME.has(name) && !connectors ? { ...(await connectorRuntime(name)), fetchImpl: socialFetch } : {};
      platforms[name] = await factory({ env, pool, logger, now, ...extra }); // a factory throws unless its reviewed configuration and credentials are present
    }
    const { DurableSocialPublishing } = require("../social-publishing/service");
    socialPublishingService = new DurableSocialPublishing({ billingRepository, platforms, enabled: true, now });
    capabilities.social = wanted;
  }

  if (flags.LEARNING_ENABLED) {
    need(socialPublishingService, "LEARNING_ENABLED requires SOCIAL_PUBLISHING_ENABLED");
    const hours = positiveInt(env, "LEARNING_EVIDENCE_MAX_AGE_HOURS");
    const { DurableLearningService } = require("../learning-persistence/service");
    const analytics = {};
    for (const [name, platform] of Object.entries(socialPublishingService.platforms)) if (platform.analytics) analytics[name] = platform.analytics;
    learningService = new DurableLearningService({ billingRepository, socialService: socialPublishingService, connectors: analytics, maxAgeMs: hours * 3600000, enabled: true, now });
    capabilities.learning = Object.keys(analytics);
  }

  const result = {
    enabled: true, flags, capabilities, generationQuoteService, generationExecutionPolicy, generationWorker, jobs, mediaIntakeService, socialPublishingService, learningService, strategyWorkflowService,
    describe: () => ({ enabled: true, flags, capabilities }),
  };
  logger.log?.("Premium composition", JSON.stringify(result.describe()));
  return Object.freeze(result);
}

module.exports = { FLAGS, createPremiumComposition };
