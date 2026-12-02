'use strict';
// BG-CREATIVE-ACTIVATION-01: deterministic brand-consistency and claims check for customer-facing creative text (captions, voiceover scripts, on-screen text, post copy). Pure, provider-free.
// It never repairs or rewrites text: it returns issue CODES (never the offending text) so a job can be refused, or a human asked to review. Used as the compositor's textPolicy.
const clean = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const list = (v) => (Array.isArray(v) ? v.map(clean).filter(Boolean) : []);
const esc = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Claim categories that must be backed by an approved claim in the Brand Brain. A match is allowed only if the approved claims text itself contains the matched phrase.
const CLAIMS = Object.freeze([
  ['health', /\b(?:healthy|healthier|health benefits?|boosts? (?:your )?(?:immunity|energy|metabolism)|cures?|treats?|detox)\b/i],
  ['nutrition', /\b(?:low[- ]?calorie|zero calories?|sugar[- ]?free|no added sugar|low sugar|high protein|low fat|fat[- ]?free|gluten[- ]?free|vegan|vegetarian|organic|natural)\b/i],
  ['certification', /\b(?:certified|accredited|approved by|endorsed by|clinically (?:proven|tested)|award[- ]winning|winner of|best[- ]selling|number one|#1)\b/i],
  ['testimonial', /\b(?:customers? (?:love|say)|rated \d|five[- ]star|5[- ]star|reviews?|testimonial)\b/i],
  ['partnership', /\b(?:stocked (?:in|by|at)|available (?:in|at)|partner(?:ed|ship)? with|official (?:supplier|partner))\b/i],
  ['price', /(?:£|\$|€)\s?\d|\b\d+\s?%\s?off\b|\b(?:discount|free delivery|free shipping|money[- ]back|guarantee[sd]?)\b/i],
]);
function checkCreativeText(texts, brandBrain = {}) {
  if (!Array.isArray(texts)) throw new Error('TEXTS_REQUIRED');
  const commercial = brandBrain.commercial || {}, voice = brandBrain.voice || {};
  const approved = list(commercial.approved_claims).join(' | ').toLowerCase();
  const prohibited = [...list(commercial.prohibited_claims), ...list(voice.prohibited_terms)];
  const issues = [];
  texts.forEach((raw, index) => {
    const text = clean(raw); const lower = text.toLowerCase();
    if (!text) { issues.push({ index, code: 'EMPTY_TEXT' }); return; }
    for (const term of prohibited) if (new RegExp(`(?:^|[^\\p{L}\\p{N}])${esc(term.toLowerCase())}(?:$|[^\\p{L}\\p{N}])`, 'u').test(lower)) issues.push({ index, code: 'PROHIBITED_TERM' });
    for (const [category, pattern] of CLAIMS) { const m = pattern.exec(text); if (m && !approved.includes(m[0].toLowerCase())) issues.push({ index, code: 'UNAPPROVED_CLAIM', category }); }
    if (/(?:https?:\/\/|www\.)\S+|\b[\w.+-]+@[\w-]+\.[\w.]+\b|\+?\d[\d\s().-]{8,}\d/i.test(text)) issues.push({ index, code: 'UNVERIFIED_CONTACT_OR_LINK' });
  });
  return issues;
}
// A compositor-compatible policy: resolves to the issue list ([] = allowed).
const createTextPolicy = (brandBrain) => async (texts) => checkCreativeText(texts, brandBrain);
module.exports = { checkCreativeText, createTextPolicy, CLAIMS };
