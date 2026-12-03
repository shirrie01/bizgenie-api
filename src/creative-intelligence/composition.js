"use strict";
// BG-ACC-04 C4: production composition of the creative-intelligence service. CLOSED BY DEFAULT.
// Enabled only by BIZGENIE_CREATIVE_INTELLIGENCE_ENABLED=true. Any other non-empty, non-"false" value is a misconfiguration and fails startup (never silently open or silently closed).
// Reuses the existing factory and the already-composed scoped services; adds no provider call, scraping or publication. Tenant/project/brand scope is derived server-side by the router and service.
const { createCreativeIntelligenceService } = require("./service");

function composeCreativeIntelligence({ env = process.env, billingRepository, socialService, learningService, now } = {}) {
  const flag = env.BIZGENIE_CREATIVE_INTELLIGENCE_ENABLED;
  if (flag === undefined || flag === "" || flag === "false") return null;
  if (flag !== "true") throw new Error("CREATIVE_INTELLIGENCE_FLAG_INVALID");
  if (!billingRepository || !socialService || !learningService) throw new Error("CREATIVE_INTELLIGENCE_DEPENDENCIES_MISSING");
  return createCreativeIntelligenceService({ enabled: true, billingRepository, socialService, learningService, ...(now ? { now } : {}) });
}

module.exports = { composeCreativeIntelligence };
