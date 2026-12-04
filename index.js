const { PATH: earlyAccessPath, createEarlyAccessComposition } = require("./src/early-access");
const {
  BrandingConfigSchema,
  brandingConfig,
} = require("./src/config/branding");

console.log(`🚀 ${brandingConfig.marketingStrings.apiBooting}`);

const express = require("express");
const { privateResponse } = require("./src/authentication/privateResponse");
const { mountAssurance } = require("./src/assurance/mount");
const {
  AuthorizationService,
  InMemoryAuthorizationRepository,
  PostgresAuthorizationRepository,
} = require("./src/authorization");
const {
  UnconfiguredCustomerTokenVerifier,
  createCustomerBillingTenantResolver,
  createCustomerScopeProvisionerFromEnv,
  createCustomerGenerationBoundary,
  createCustomerVideoStatusBoundary,
  createSupabaseCustomerTokenVerifierFromEnv,
} = require("./src/authentication");
const {
  createCorsMiddleware,
  createMediaProductionComposition,
  createPremiumComposition,
  loadCorsConfig,
} = require("./src/activation");
const {
  InMemoryBrandBrainRepository,
  createPostgresBrandBrainRepositoryFromEnv,
  createBrandBrainRouter,
  resolveBrandBrainContext,
} = require("./src/brand-brain");
const {
  BrandBrainPersistenceError,
} = require("./src/brand-brain/errors");
const {
  InMemoryMissionControlRepository,
  createMissionControlRouter,
} = require("./src/mission-control");
const {
  ImageGenerationService,
  InMemoryImageGenerationRepository,
  UnconfiguredImageGenerationProvider,
  createImageGenerationRouter,
} = require("./src/image-generation");
const {
  InMemoryVideoGenerationRepository,
  PostgresVideoGenerationRepository,
  UnconfiguredVideoAssetStore,
  UnconfiguredVideoGenerationProvider,
  UnconfiguredVideoReferenceAssetLoader,
  VideoGenerationService,
  createVideoGenerationRouter,
} = require("./src/video-generation");
const {
  GENERATION_INCOMPLETE_CODE,
  GenerationIncompleteError,
  generateScriptWithVertex,
} = require("./src/generation");
const {
  GenerationJobService,
  InMemoryGenerationJobRepository,
  PostgresGenerationJobRepository,
  createGenerationJobRecorder,
} = require("./src/generation-jobs");
const {
  UnconfiguredGenerationBillingOrchestrator,
  sendGenerationBillingError,
} = require("./src/generation-billing");
const {
  UnconfiguredServiceCredentialVerifier,
  createServiceCredentialVerifierFromEnv,
} = require("./src/service-principal");
const {
  createServiceExecutionRouter,
} = require("./src/service-execution");
const {
  InMemoryCampaignRepository,
  PostgresCampaignRepository,
  createDefaultPreviewRegistry,
  PostgresPreviewRegistry,
  createDefaultGoalRecommendationRegistry,
  PostgresGoalRecommendationRegistry,
  createCustomerCampaignRecommendationRouter,
  createCustomerCampaignRouter,
  createCustomerWorkspaceCalendarRouter,
  CampaignVariantGenerationService,
  InMemoryCampaignMeasurementRegistry,
  PostgresCampaignMeasurementRegistry,
} = require("./src/campaigns");
const {
  createPaidBetaProductionComposition,
  createPaidBetaRouter,
} = require("./src/paid-beta");
const {
  CustomerWorkspaceService,
  InMemoryCustomerWorkspaceRepository,
  PostgresCustomerWorkspaceRepository,
  createCustomerWorkspaceRouter,
} = require("./src/customer-workspace");
const {
  InMemoryWorkspaceOnboardingRepository,
  PostgresWorkspaceOnboardingRepository,
  WorkspaceOnboardingService,
  createWorkspaceOnboardingRouter,
} = require("./src/workspace-onboarding");

// The single scope this task defines. A future task may add narrower,
// per-execution-class scopes; for now every generation job authorizes
// exactly this one bounded downstream capability.
const GENERATION_EXECUTE_SCOPE = "generation:execute";
const {
  createPostgresBillingProductionComposition,
  createStripeBillingRouter,
  createStripeProductionComposition,
  createPaidBetaLaunchProofRouter,
  createCustomerBillingRouter,
} = require("./src/billing");

function requireAdmin(req, res, next) {
  const adminKey = process.env.ADMIN_KEY;
  const providedKey = req.header("x-admin-key");

  if (!adminKey || providedKey !== adminKey) {
    return res.status(403).json({ error: "Forbidden" });
  }

  next();
}

function createGenerateScriptHandler({
  brandBrainRepository,
  branding,
  generationBillingOrchestrator,
  scriptGenerator,
  logger,
}) {
  return async function generateScript(req, res) {
    const {
      execution_id,
      user_id,
      project_id,
      compiled_prompt,
      platform,
      script_type,
      audience,
      intent_stage,
      voice_style,
      brand_id,
    } = req.body;

    try {
      if (!execution_id || !user_id || !project_id || !compiled_prompt) {
        return res.status(400).json({
          status: "failed",
          error: "Missing required fields",
          script_body: ""
        });
      }

      const execute = async () => {
        const brandContext = await resolveBrandBrainContext({
          repository: brandBrainRepository,
          projectId: project_id,
          brandId: brand_id,
          generationContext: {
            platform,
            scriptType: script_type,
            audience,
            intent: intent_stage,
            voice: voice_style,
          },
        });

        return scriptGenerator(compiled_prompt, {
          branding,
          promptOptions: {
            platform,
            scriptType: script_type,
            audience,
            intent: intent_stage,
            voice: voice_style,
            brandContext,
          },
        });
      };

      const generation = res.locals.generationJob
        ? await generationBillingOrchestrator.execute({
            job: res.locals.generationJob,
            expectedExecutionClass: "text.standard",
            operation: execute,
          })
        : await execute();

      logger.info?.("generation completed", {
        execution_id,
        ...generation.metadata,
      });

      return res.json({
        status: "completed",
        execution_id,
        script_body: generation.text
      });

    } catch (err) {
      if (sendGenerationBillingError(err, res, { kind: "script" })) {
        return;
      }

      if (err instanceof BrandBrainPersistenceError) {
        logger.error?.("brand brain persistence unavailable", {
          execution_id,
          name: err.name,
          code: err.code,
        });

        return res.status(err.status).json({
          status: "failed",
          error: {
            code: err.code,
            message: err.message,
          },
          script_body: ""
        });
      }

      if (err instanceof GenerationIncompleteError) {
        logger.warn?.("generation incomplete", {
          execution_id,
          ...err.metadata,
          missing_sections: err.details.missing_sections,
          retryable: err.details.retryable,
        });

        return res.status(502).json({
          status: "failed",
          error: {
            code: GENERATION_INCOMPLETE_CODE,
            message: err.message,
            details: err.details,
          },
          script_body: ""
        });
      }

      logger.error?.("generate-script error", {
        name: err?.name || "Error",
        code: err?.code || null,
      });

      return res.status(500).json({
        status: "failed",
        error: "Internal execution error",
        script_body: ""
      });
    }
  };
}

function createApp({
  missionControlRepository = new InMemoryMissionControlRepository(),
  brandBrainRepository = new InMemoryBrandBrainRepository(),
  imageGenerationRepository = new InMemoryImageGenerationRepository(),
  imageProvider = new UnconfiguredImageGenerationProvider(),
  videoGenerationRepository = new InMemoryVideoGenerationRepository(),
  videoProvider = new UnconfiguredVideoGenerationProvider(),
  videoAssetStore = new UnconfiguredVideoAssetStore(),
  videoReferenceAssetLoader = new UnconfiguredVideoReferenceAssetLoader(),
  previewRegistry = createDefaultPreviewRegistry(),
  goalRecommendationRegistry = createDefaultGoalRecommendationRegistry(),
  campaignMeasurementRegistry = new InMemoryCampaignMeasurementRegistry(),
  campaignRepository = new InMemoryCampaignRepository({
    resolvePreviewReceipt: (...args) => previewRegistry.resolvePreviewReceipt(...args),
    validatePreview: (...args) => previewRegistry.validatePreview(...args),
  }),
  branding = brandingConfig,
  scriptGenerator = generateScriptWithVertex,
  authorizationRepository = new InMemoryAuthorizationRepository(),
  authorizationService,
  customerWorkspaceRepository = new InMemoryCustomerWorkspaceRepository(),
  customerWorkspaceService,
  workspaceOnboardingRepository = new InMemoryWorkspaceOnboardingRepository(),
  workspaceOnboardingService,
  customerScopeProvisioner,
  customerTokenVerifier = new UnconfiguredCustomerTokenVerifier(),
  runtimeDatabaseEvidencePool = null,
  generationJobRepository = new InMemoryGenerationJobRepository(),
  mediaAssetRepository = null,
  mediaIntakeService = null,
  socialPublishingService = null,
  learningService = null,
  creativeIntelligenceService = null,
  dispatchGuard = null,
  growthReadModel = null,
  productIntelligenceService = null,
  strategyWorkflowService = null,
  mediaPreviewStorage = null,
  runtimeDeliveryLimits = null,
  generationJobService,
  generationBillingOrchestrator = new UnconfiguredGenerationBillingOrchestrator(),
  campaignGenerationService,
  servicePrincipalVerifier = new UnconfiguredServiceCredentialVerifier(),
  stripeSubscriptionService,
  paidBetaCaptureService,
  earlyAccessRouter,
  billing,
  billingRepository,
  commercialCatalog = null,
  generationQuoteService = null,
  generationExecutionPolicy = null,
  env = process.env,
  corsConfig = { enabled: false, allowedOrigins: [] },
  logger = console,
} = {}) {
  const {GenerationExecutionPolicy}=require('./src/generation-quotes/executionPolicy');
  const executionPolicy=generationExecutionPolicy||new GenerationExecutionPolicy();
  if(!(executionPolicy instanceof GenerationExecutionPolicy)||executionPolicy.mode==='quoted_v1'&&executionPolicy.quotes!==generationQuoteService)throw new TypeError('Incompatible durable generation composition');
  scriptGenerator=executionPolicy.guard(scriptGenerator);
  imageProvider=executionPolicy.provider(imageProvider,'generate');
  videoProvider=executionPolicy.provider(videoProvider,'submit');
  const resolvedBranding = BrandingConfigSchema.parse(branding);
  const resolvedAuthorizationService =
    authorizationService || new AuthorizationService({
      repository: authorizationRepository,
    });
  const resolvedCustomerWorkspaceService =
    customerWorkspaceService ||
    new CustomerWorkspaceService({
      repository: customerWorkspaceRepository,
      brandBrainRepository,
      scopeProvisioner: customerScopeProvisioner,
    });
  const resolvedWorkspaceOnboardingService =
    workspaceOnboardingService ||
    new WorkspaceOnboardingService({
      repository: workspaceOnboardingRepository,
      workspaceRepository: customerWorkspaceRepository,
      brandBrainRepository,
    });
  const resolvedGenerationJobService =
    generationJobService ||
    new GenerationJobService({ repository: generationJobRepository });
  const resolvedCampaignGenerationService = campaignGenerationService || new CampaignVariantGenerationService({
    repository: campaignRepository,
    brandBrainRepository,
    mediaAssetRepository,
    generationJobService: resolvedGenerationJobService,
    generationBillingOrchestrator,
    scriptGenerator,
    branding: resolvedBranding,
    dispatchGuard,
  });
  const imageGenerationService = new ImageGenerationService({
    repository: imageGenerationRepository,
    provider: imageProvider,
    brandBrainRepository,
    dispatchGuard,
  });
  const videoAssetProof = mediaAssetRepository && mediaPreviewStorage ? require("./src/video-generation/assetProof").createVideoAssetProof({ mediaAssets: mediaAssetRepository, storage: mediaPreviewStorage }) : null;
  const videoGenerationService = new VideoGenerationService({
    assetProof: videoAssetProof,
    repository: videoGenerationRepository,
    provider: videoProvider,
    assetStore: videoAssetStore,
    referenceAssetLoader: videoReferenceAssetLoader,
    brandBrainRepository,
    dispatchGuard,
  });
  const app = express();
  require("./src/staging/runtimeDatabaseEvidence").registerRuntimeDatabaseEvidence(app, {
    env, pool: runtimeDatabaseEvidencePool, tokenVerifier: customerTokenVerifier,
  });
  app.use("/customer", privateResponse);
  app.use("/billing/stripe/checkout", privateResponse);
  if (earlyAccessRouter) app.use(earlyAccessPath, earlyAccessRouter);
  app.use(createCorsMiddleware({ config: corsConfig }));

  // Stripe signature verification must see the exact request bytes. Mount
  // this isolated router before the normal JSON parser; its Checkout handler
  // installs its own bounded parser after the raw webhook route.
  if (stripeSubscriptionService) {
    app.use(
      "/billing/stripe",
      createStripeBillingRouter({
        service: stripeSubscriptionService,
        authorizeTenantRequest: createCustomerBillingTenantResolver({
          tokenVerifier: customerTokenVerifier,
          authorizationService: resolvedAuthorizationService,
        }),
        logger,
      })
    );
  }

  // The public capture boundary owns its bounded parser and durable abuse
  // check, so mount it before the application's general JSON parser.
  if (paidBetaCaptureService) {
    app.use(
      "/public/paid-beta-interest",
      createPaidBetaRouter({ service: paidBetaCaptureService, logger })
    );
  }

  app.use(express.json());
  app.use(executionPolicy.legacyBoundary({tokenVerifier:customerTokenVerifier,requireAdmin}));
  if (billing) app.use("/internal/launch-proof/paid-beta", createPaidBetaLaunchProofRouter({ billing, env, logger }));
  const scriptHandler = createGenerateScriptHandler({
    brandBrainRepository,
    branding: resolvedBranding,
    generationBillingOrchestrator,
    scriptGenerator,
    logger,
  });
  const customerScriptBoundary = createCustomerGenerationBoundary({
    tokenVerifier: customerTokenVerifier,
    authorizationService: resolvedAuthorizationService,
    kind: "script",
    logger,
  });
  const customerImageBoundary = createCustomerGenerationBoundary({
    tokenVerifier: customerTokenVerifier,
    authorizationService: resolvedAuthorizationService,
    kind: "image",
    logger,
  });
  const customerVideoBoundary = createCustomerGenerationBoundary({
    tokenVerifier: customerTokenVerifier,
    authorizationService: resolvedAuthorizationService,
    kind: "video",
    logger,
  });
  const customerVideoStatusBoundary = createCustomerVideoStatusBoundary({
    tokenVerifier: customerTokenVerifier,
    authorizationService: resolvedAuthorizationService,
    videoGenerationService,
    generationJobRepository,
    logger,
  });
  const recordScriptGenerationJob = createGenerationJobRecorder({
    generationJobService: resolvedGenerationJobService,
    executionClass: "text.standard",
    allowedScopes: [GENERATION_EXECUTE_SCOPE],
    kind: "script",
    logger,
  });
  const recordImageGenerationJob = createGenerationJobRecorder({
    generationJobService: resolvedGenerationJobService,
    executionClass: "image.normal",
    allowedScopes: [GENERATION_EXECUTE_SCOPE],
    kind: "image",
    logger,
  });
  const recordVideoGenerationJob = createGenerationJobRecorder({
    generationJobService: resolvedGenerationJobService,
    executionClass: (body) => `video.${body?.quality}`,
    allowedScopes: [GENERATION_EXECUTE_SCOPE],
    kind: "video",
    logger,
  });

  app.get("/", (_req, res) => {
    res.send(resolvedBranding.marketingStrings.serviceStatus);
  });

  app.get("/_admin/ping", requireAdmin, (_req, res) => {
    res.json({ status: "ok" });
  });

  app.use(
    "/_admin/mission-control",
    requireAdmin,
    createMissionControlRouter({ repository: missionControlRepository })
  );

  app.use(
    "/_admin/brand-brains",
    requireAdmin,
    createBrandBrainRouter({ repository: brandBrainRepository })
  );

  app.use(
    "/generate-image",
    requireAdmin,
    createImageGenerationRouter({
      service: imageGenerationService,
      generationBillingOrchestrator,
      logger,
    })
  );

  app.use(
    "/generate-video",
    requireAdmin,
    createVideoGenerationRouter({
      service: videoGenerationService,
      generationBillingOrchestrator,
      logger,
    })
  );

  app.post("/generate-script", requireAdmin, scriptHandler);

  app.post(
    "/customer/generate-script",
    customerScriptBoundary,
    recordScriptGenerationJob,
    scriptHandler
  );

  app.use(
    "/customer/generate-image",
    customerImageBoundary,
    recordImageGenerationJob,
    createImageGenerationRouter({
      service: imageGenerationService,
      generationBillingOrchestrator,
      logger,
    })
  );

  const customerVideoRouter = createVideoGenerationRouter({
    service: videoGenerationService,
    generationBillingOrchestrator,
    logger,
  });
  app.use(
    "/customer/generate-video",
    (req, res, next) =>
      req.method === "POST" && req.path === "/"
        ? customerVideoBoundary(req, res, next)
        : next(),
    (req, res, next) =>
      req.method === "POST" && req.path === "/"
        ? recordVideoGenerationJob(req, res, next)
        : next(),
    (req, res, next) =>
      req.path !== "/"
        ? customerVideoStatusBoundary(req, res, next)
        : next(),
    customerVideoRouter
  );

  if(strategyWorkflowService&&strategyWorkflowService.quotes!==generationQuoteService)throw new TypeError('Strategy workflow must share generation quote service');
  app.use('/customer/strategy-workflows',require('./src/strategy-workflows/router').createStrategyRouter({service:strategyWorkflowService,tokenVerifier:customerTokenVerifier}));

  app.use('/customer/product-intelligence',require('./src/product-intelligence/router').createProductRouter({service:productIntelligenceService,tokenVerifier:customerTokenVerifier}));

  app.use('/customer/intelligence',require('./src/creative-intelligence/router').createCreativeIntelligenceRouter({service:creativeIntelligenceService,growth:growthReadModel,tokenVerifier:customerTokenVerifier}));

  app.use('/customer/insights',require('./src/learning-persistence/router').createLearningRouter({service:learningService,tokenVerifier:customerTokenVerifier}));

  app.use('/customer/social',require('./src/social-publishing/router').createSocialRouter({service:socialPublishingService,tokenVerifier:customerTokenVerifier}));

  app.use('/customer/assets',require('./src/media-intake/router').createMediaIntakeRouter({service:mediaIntakeService,tokenVerifier:customerTokenVerifier}));

  app.use('/customer/creative-jobs',require('./src/generation-quotes/jobsRouter').createCreativeJobsRouter({service:generationQuoteService?new(require('./src/generation-quotes/jobs').CreativeJobService)({quoteService:generationQuoteService,campaignRepository}):null,tokenVerifier:customerTokenVerifier}));

  app.use('/customer/generation-quotes',require('./src/generation-quotes/router').createGenerationQuoteRouter({service:generationQuoteService,tokenVerifier:customerTokenVerifier}));

  app.use('/customer/calendar', createCustomerWorkspaceCalendarRouter({
    repository:campaignRepository,tokenVerifier:customerTokenVerifier,
    authorizationService:resolvedAuthorizationService,logger,
  }));

  app.use(
    "/customer/campaigns",
    createCustomerCampaignRouter({
      repository: campaignRepository,
      previewRegistry,
      tokenVerifier: customerTokenVerifier,
      authorizationService: resolvedAuthorizationService,
      campaignGenerationService: resolvedCampaignGenerationService,
      measurementRegistry: campaignMeasurementRegistry,
      mediaPreviewStorage,
      runtimeDeliveryLimits,
      brandBrainRepository,
      logger,
    })
  );

  app.use(
    "/customer/campaign-recommendations",
    createCustomerCampaignRecommendationRouter({
      recommendationRegistry: goalRecommendationRegistry,
      measurementRegistry: campaignMeasurementRegistry,
      brandBrainRepository,
      onboardingRepository: workspaceOnboardingRepository,
      tokenVerifier: customerTokenVerifier,
      authorizationService: resolvedAuthorizationService,
      logger,
    })
  );

  app.use(
    "/customer/workspace/onboarding",
    createWorkspaceOnboardingRouter({
      service: resolvedWorkspaceOnboardingService,
      tokenVerifier: customerTokenVerifier,
      logger,
    })
  );

  app.use(
    "/customer/workspace",
    createCustomerWorkspaceRouter({
      service: resolvedCustomerWorkspaceService,
      tokenVerifier: customerTokenVerifier,
      logger,
    })
  );


  if (billingRepository) {
    app.use(
      "/customer/billing",
      createCustomerBillingRouter({
        repository: billingRepository,
        commercialCatalog,
        tokenVerifier: customerTokenVerifier,
        authorizationService: resolvedAuthorizationService,
        logger,
      })
    );
  }

  // Future bounded server-to-server execution seam. Customer generation is
  // currently executed in-process only after the mandatory job recorder
  // above succeeds; this route does not dispatch to Make or a provider.
  app.use(
    "/_service/generation-jobs",
    createServiceExecutionRouter({
      jobRepository: generationJobRepository,
      servicePrincipalVerifier,
      requiredScope: GENERATION_EXECUTE_SCOPE,
      logger,
    })
  );

  app.use((error, req, res, next) => {
    if (
      (req.path.startsWith("/_admin/mission-control") ||
        req.path.startsWith("/_admin/brand-brains") ||
        req.path.startsWith("/generate-image") ||
        req.path.startsWith("/generate-video") ||
        req.path.startsWith("/customer/generate-image") ||
        req.path.startsWith("/customer/generate-video") ||
        req.path.startsWith("/customer/generate-script") ||
        req.path.startsWith("/customer/campaign-recommendations") ||
        req.path.startsWith("/customer/campaigns") ||
        req.path.startsWith("/customer/workspace")) &&
      error instanceof SyntaxError &&
      error.status === 400 &&
      Object.hasOwn(error, "body")
    ) {
      if (
        req.path.startsWith("/generate-image") ||
        req.path.startsWith("/customer/generate-image")
      ) {
        return res.status(400).json({
          status: "failed",
          error: {
            code: "VALIDATION_ERROR",
            message: "Request validation failed",
            details: [
              {
                path: "",
                code: "invalid_json",
                message: "Malformed JSON request body",
              },
            ],
          },
          media: null,
        });
      }

      if (
        req.path.startsWith("/generate-video") ||
        req.path.startsWith("/customer/generate-video")
      ) {
        return res.status(400).json({
          status: "failed",
          error: {
            code: "VALIDATION_ERROR",
            message: "Request validation failed",
            details: [{ path: "", code: "invalid_json", message: "Malformed JSON request body" }],
          },
          video: null,
        });
      }

      if (req.path.startsWith("/customer/generate-script")) {
        return res.status(400).json({
          status: "failed",
          error: {
            code: "VALIDATION_ERROR",
            message: "Malformed JSON request body",
          },
          script_body: "",
        });
      }

      if (req.path.startsWith("/customer/campaigns") || req.path.startsWith("/customer/campaign-recommendations")) {
        return res.status(400).json({
          error: {
            code: "VALIDATION_ERROR",
            message: "Malformed JSON request body",
          },
        });
      }

      if (req.path.startsWith("/customer/workspace")) {
        return res.status(400).json({
          status: "failed",
          error: {
            code: "WORKSPACE_VALIDATION_ERROR",
            message: "Malformed JSON request body",
          },
        });
      }

      return res.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          details: [
            {
              path: "",
              code: "invalid_json",
              message: "Malformed JSON request body",
            },
          ],
        },
      });
    }

    return next(error);
  });

  return app;
}

const port = process.env.PORT || 8080;

async function createProductionApp({ env = process.env, logger = console } = {}) {
  require('./src/provider-spend/founderVideoConfig').apiVideoConfig(env); // Fail before opening any pool if the opt-in is incomplete.
  const brandBrainRepository = createPostgresBrandBrainRepositoryFromEnv({
    env,
  });
  await brandBrainRepository.initialize();
  // BG-ACC-04 C3: ONE durable dispatch ledger (closed unless BIZGENIE_DISPATCH_LEDGER_ENABLED=true) shared by the billing orchestrator and every image/text/video guard.
  const dispatchLedger = await require('./src/generation-billing/composition').composeDispatchLedger({ env, pool: brandBrainRepository.pool });
  const dispatchGuard = dispatchLedger ? { ledger: dispatchLedger } : null;
  const authorizationRepository = new PostgresAuthorizationRepository({
    pool: brandBrainRepository.pool,
  });
  const customerWorkspaceRepository = new PostgresCustomerWorkspaceRepository({
    pool: brandBrainRepository.pool,
  });
  const workspaceOnboardingRepository = new PostgresWorkspaceOnboardingRepository({
    pool: brandBrainRepository.pool,
  });
  const customerScopeProvisioner = createCustomerScopeProvisionerFromEnv({
    env,
  });
  const customerTokenVerifier = createSupabaseCustomerTokenVerifierFromEnv({
    env,
  });
  const generationJobRepository = new PostgresGenerationJobRepository({
    pool: brandBrainRepository.pool,
  });
  const videoGenerationRepository = new PostgresVideoGenerationRepository({
    pool: brandBrainRepository.pool,
  });
  await videoGenerationRepository.initialize();
  const previewRegistry = new PostgresPreviewRegistry({
    pool: brandBrainRepository.pool,
  });
  await previewRegistry.initialize();
  const campaignRepository = new PostgresCampaignRepository({
    pool: brandBrainRepository.pool,
    resolvePreviewReceipt: (...args) => previewRegistry.resolvePreviewReceipt(...args),
    validatePreview: (...args) => previewRegistry.validatePreview(...args),
  });
  await campaignRepository.initialize();
  const goalRecommendationRegistry = new PostgresGoalRecommendationRegistry({
    pool: brandBrainRepository.pool,
  });
  await goalRecommendationRegistry.initialize();
  const campaignMeasurementRegistry = new PostgresCampaignMeasurementRegistry({
    pool: brandBrainRepository.pool,
  });
  await campaignMeasurementRegistry.initialize();
  const billing = await createPostgresBillingProductionComposition({
    pool: brandBrainRepository.pool,
    env,
    logger,
    dispatchLedger,
  });
  const media = await createMediaProductionComposition({
    pool: brandBrainRepository.pool,
    env,
  });
  const founderVideoSpendPool=require('./src/provider-spend/founderVideoRuntime').createFounderSpendPool({env});
  let premium;try{premium = await createPremiumComposition({
    pool: brandBrainRepository.pool,
    billing,
    media,
    brandBrainRepository,
    videoGenerationRepository,
    founderVideoSpendPool,
    dispatchGuard,
    scriptGenerator: generateScriptWithVertex,
    branding: brandingConfig,
    env,
    logger,
  });
  }catch(error){await founderVideoSpendPool?.end();throw error;}
  // Closed unless BIZGENIE_RECONCILIATION_ENABLED=true (needs the ledger and a trusted Veo evidence adapter). Server-internal: no route is mounted for it.
  const reconciliation = require('./src/generation-billing/composition').createProductionReconciliation({ env, ledger: dispatchLedger, orchestrator: billing.generationBillingOrchestrator, jobRepository: generationJobRepository, videoProvider: media.videoProvider, videoRepository: videoGenerationRepository, verifyVideoAsset: media.mediaAssetRepository && media.mediaPreviewStorage ? require("./src/video-generation/assetProof").createVideoAssetProof({ mediaAssets: media.mediaAssetRepository, storage: media.mediaPreviewStorage }) : null });
  const stripe = createStripeProductionComposition({
    billingRepository: billing.billingRepository,
    billingService: billing.billingService,
    env,
  });
  const earlyAccess = await createEarlyAccessComposition({
    env,
    // Dedicated least-privilege pool (bizgenie_early_access_runtime); only built when the route is explicitly enabled.
    pool: require("./src/activation/config").activationFlag(env, "EARLY_ACCESS_CAPTURE_ENABLED") ? require("./src/early-access/runtime").createEarlyAccessPool({ env }) : null,
  });
  const paidBeta = await createPaidBetaProductionComposition({
    pool: brandBrainRepository.pool,
    env,
  });
  const servicePrincipalVerifier = createServiceCredentialVerifierFromEnv({
    env,
  });
  // BG-ACC-02: compose (never enable) the assurance safeguards; no deps are injected, so every unapproved component stays closed. Not passed to createApp.
  const assurance = mountAssurance({ env, logger });
  // BG-ACC-04 C4: closed unless BIZGENIE_CREATIVE_INTELLIGENCE_ENABLED=true; reuses the composed billing, social-publishing and learning services.
  const creativeIntelligenceService = require('./src/creative-intelligence/composition').composeCreativeIntelligence({ env, billingRepository: billing.billingRepository, socialService: premium.socialPublishingService, learningService: premium.learningService });
  return {
    app: createApp({
      dispatchGuard,
      authorizationRepository,
      brandBrainRepository,
      customerWorkspaceRepository,
      workspaceOnboardingRepository,
      customerScopeProvisioner,
      customerTokenVerifier,
      runtimeDatabaseEvidencePool: brandBrainRepository.pool,
      generationJobRepository,
      mediaAssetRepository: media.mediaAssetRepository,
      mediaPreviewStorage: media.mediaPreviewStorage,
      generationBillingOrchestrator: billing.generationBillingOrchestrator,
      imageProvider: media.imageProvider,
      videoGenerationRepository,
      campaignRepository,
      previewRegistry,
      goalRecommendationRegistry,
      campaignMeasurementRegistry,
      servicePrincipalVerifier,
      stripeSubscriptionService: stripe.stripeSubscriptionService,
      paidBetaCaptureService: paidBeta.service,
      earlyAccessRouter: earlyAccess?.router,
      billing,
      billingRepository: billing.billingRepository,
      env,
      videoProvider: media.videoProvider,
      videoAssetStore: media.videoAssetStore,
      videoReferenceAssetLoader: media.videoReferenceAssetLoader,
      generationQuoteService: premium.generationQuoteService,
      generationExecutionPolicy: premium.generationExecutionPolicy,
      mediaIntakeService: premium.mediaIntakeService,
      socialPublishingService: premium.socialPublishingService,
      learningService: premium.learningService,
      creativeIntelligenceService,
      strategyWorkflowService: premium.strategyWorkflowService,
      corsConfig: loadCorsConfig({ env }),
      logger,
    }),
    authorizationRepository,
    brandBrainRepository,
    customerWorkspaceRepository,
    workspaceOnboardingRepository,
    customerScopeProvisioner,
    customerTokenVerifier,
    generationJobRepository,
    videoGenerationRepository,
    campaignRepository,
    previewRegistry,
    goalRecommendationRegistry,
    campaignMeasurementRegistry,
    billingRepository: billing.billingRepository,
    billingService: billing.billingService,
    generationBillingOrchestrator: billing.generationBillingOrchestrator,
    mediaAssetRepository: media.mediaAssetRepository,
    media,
    premium,
    creativeIntelligenceService,
    servicePrincipalVerifier,
    assurance,
    stripeSubscriptionService: stripe.stripeSubscriptionService,
    stripe,
    paidBetaCaptureRepository: paidBeta.repository,
    paidBetaCaptureService: paidBeta.service,
    paidBeta,
    dispatchLedger,
    reconciliation,
  };
}

async function startServer({ env = process.env, logger = console } = {}) {
  const production = await createProductionApp({ env, logger });
  const server = production.app.listen(env.PORT || port, () => {
    logger.log?.("Listening on", env.PORT || port);
  });
  return { ...production, server };
}

const app = require.main === module ? null : createApp();

function describeStartupError(error) {
  return {
    name: error?.name || "Error",
    code: error?.code || "STARTUP_ERROR",
    message: error?.message || null,
    stack: error?.stack || null,
    cause: error?.cause
      ? {
          name: error.cause?.name || "Error",
          code: error.cause?.code || null,
          message: error.cause?.message || null,
          stack: error.cause?.stack || null,
        }
      : null,
  };
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error("Startup failed", describeStartupError(error));
    process.exitCode = 1;
  });
}

module.exports = {
  app,
  createApp,
  createGenerateScriptHandler,
  createProductionApp,
  generateScriptWithVertex,
  requireAdmin,
  startServer,
};
