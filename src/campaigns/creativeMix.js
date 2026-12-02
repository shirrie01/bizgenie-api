'use strict';
// BG-CREATIVE-ACTIVATION-01: deterministic creative-mix selection ("Genie picks the format"). Pure and provider-free: no model, network, credit or ledger access.
// Chooses text / image / video / hybrid-UGC per content slot from the slot's purpose and audience lane, the brand objective, what the platform can actually preview, what the account may generate
// and what the credit balance can afford. Every downgrade is explained; nothing is invented, reserved or spent. The result feeds buildContentPlan({ mix }) and the recommendation text.
const { PREVIEW_TUPLES, CLASS_BY_FORMAT } = require('./contentPlan');

// Preferred format by purpose. Motion fits discovery and positioning; a still fits identity, product and trade clarity; trade how-tos benefit from a short explainer.
const PURPOSE = Object.freeze({
  key_visual: { prefer: 'image', weight: { awareness: 3, consideration: 1, trade_enquiry: 1 } },
  brand_intro: { prefer: 'image', weight: { awareness: 3, consideration: 2, trade_enquiry: 1 } },
  motion: { prefer: 'video', ugc: true, weight: { awareness: 3, consideration: 2, trade_enquiry: 0 } },
  trade_enquiry: { prefer: 'image', weight: { awareness: 0, consideration: 1, trade_enquiry: 3 } },
  positioning: { prefer: 'video', ugc: true, weight: { awareness: 1, consideration: 3, trade_enquiry: 1 } },
  product: { prefer: 'image', weight: { awareness: 2, consideration: 3, trade_enquiry: 1 } },
  trade_howto: { prefer: 'video', ugc: false, weight: { awareness: 0, consideration: 1, trade_enquiry: 3 } },
  recap: { prefer: 'image', weight: { awareness: 1, consideration: 2, trade_enquiry: 2 } },
});
const PLATFORMS = Object.freeze(['instagram', 'facebook', 'linkedin', 'tiktok', 'email']);
const ALTERNATIVES = Object.freeze({ consumer: ['instagram', 'facebook'], trade: ['linkedin', 'facebook'], both: ['facebook', 'instagram', 'linkedin'] });
const FALLBACK = Object.freeze({ video: ['image', 'text'], image: ['text'], text: [] });
const OBJECTIVES = Object.freeze(['awareness', 'consideration', 'trade_enquiry']);
const supported = (format, platform, placement) => (PREVIEW_TUPLES[format] || []).includes(`${platform}.${placement}`);

// slots: [{ key, lane: consumer|trade|both, platform, placement, purpose }]   caps: { image, video, hybrid, hybridSourceAssetAvailable }
// budget: { credits (number|null = unlimited), prices: { 'text.standard', 'image.normal', 'video.normal' } }
function selectCreativeMix({ slots, objective = 'awareness', caps = {}, budget = {} } = {}) {
  if (!Array.isArray(slots) || !slots.length || slots.length > 40) throw new Error('MIX_SLOTS_INVALID');
  if (!OBJECTIVES.includes(objective)) throw new Error('MIX_OBJECTIVE_INVALID');
  const prices = budget.prices || {};
  const priceOf = (format) => { const p = prices[CLASS_BY_FORMAT[format]]; return typeof p === 'number' && Number.isFinite(p) && p >= 0 ? p : null; };
  const credits = budget.credits === undefined || budget.credits === null ? null : budget.credits;
  if (credits !== null && !(typeof credits === 'number' && Number.isFinite(credits) && credits >= 0)) throw new Error('MIX_BUDGET_INVALID');
  const can = { text: true, image: caps.image !== false, video: caps.video !== false };
  const chosen = slots.map((s, index) => {
    const rule = PURPOSE[s.purpose]; if (!rule || !['consumer', 'trade', 'both'].includes(s.lane)) throw new Error('MIX_SLOT_INVALID');
    if (!PLATFORMS.includes(s.platform) || typeof s.placement !== 'string') throw new Error('MIX_SLOT_INVALID');
    const reasons = []; let format = rule.prefer; let platform = s.platform, placement = s.placement; let moved = false;
    const original = format;
    // Preferred platform first; if no format can be produced AND previewed there (for example TikTok accepts video only), move the slot to the next platform for the same audience lane.
    const attempt = (plat, place, note) => {
      for (const candidate of [rule.prefer, ...FALLBACK[rule.prefer]]) {
        if (!can[candidate]) { if (note) reasons.push(`${candidate} generation is not available for this account`); continue; }
        if (!supported(candidate, plat, place)) { if (note) reasons.push(`no approved ${candidate} preview profile for ${plat} ${place}`); continue; }
        return candidate;
      }
      return null;
    };
    let picked = attempt(platform, placement, true);
    if (!picked) {
      for (const alt of ALTERNATIVES[s.lane]) { if (alt === s.platform) continue; const f = attempt(alt, 'feed', false); if (f) { picked = f; reasons.push(`moved from ${s.platform} to ${alt} because ${s.platform} cannot preview any format available to this account`); platform = alt; placement = 'feed'; moved = true; break; } }
    }
    if (!picked) throw new Error('MIX_NO_FORMAT_AVAILABLE');
    format = picked;
    let mode = format === 'video' ? 'ai' : null;
    if (format === 'video' && rule.ugc === true && s.lane !== 'trade' && caps.hybrid === true) {
      if (caps.hybridSourceAssetAvailable === true) { mode = 'hybrid'; reasons.push('customer-supplied footage is available and rights-attested: hybrid UGC composition recommended'); }
      else reasons.push('hybrid UGC would suit this slot but needs a customer clip with a rights attestation: AI video recommended until one is supplied');
    }
    return { index, key: s.key, lane: s.lane, platform, placement, platform_changed_from: moved ? s.platform : null, purpose: s.purpose, format, execution_mode: mode, preferred_format: original, weight: rule.weight[objective], reasons };
  });
  // Budget: price the mix with server prices; refuse unknown prices rather than guess; downgrade the lowest-weight, most expensive slots first.
  let downgraded = []; let estimate = null;
  if (credits !== null) {
    const price = (f) => priceOf(f);
    if (['text', 'image', 'video'].some((f) => chosen.some((c) => c.format === f) && price(f) === null)) throw new Error('MIX_PRICE_UNKNOWN');
    const total = () => chosen.reduce((sum, c) => sum + price(c.format), 0);
    while (total() > credits) {
      const candidates = chosen.filter((c) => FALLBACK[c.format].some((f) => can[f] && supported(f, c.platform, c.placement) && price(f) !== null)).sort((a, b) => a.weight - b.weight || price(b.format) - price(a.format) || b.index - a.index);
      if (!candidates.length) throw new Error('MIX_OVER_BUDGET');
      const c = candidates[0]; const next = FALLBACK[c.format].find((f) => can[f] && supported(f, c.platform, c.placement) && price(f) !== null);
      downgraded.push({ key: c.key, from: c.format, to: next }); c.reasons.push(`downgraded from ${c.format} to ${next} to fit the available credits`); c.format = next; c.execution_mode = null;
    }
    estimate = total();
  }
  const count = (f) => chosen.filter((c) => c.format === f).length;
  return { contract_version: 'creative-mix.v1', objective, slots: chosen.map(({ index, weight, ...rest }) => rest), totals: { text: count('text'), image: count('image'), video: count('video'), hybrid_ugc: chosen.filter((c) => c.execution_mode === 'hybrid').length }, estimated_credits: estimate, downgraded, spends_credits: false };
}
module.exports = { selectCreativeMix, PURPOSE, OBJECTIVES };
