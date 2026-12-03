'use strict';
// Mandatory NON-OVERRIDABLE gates. There is no override, waiver or score-offset parameter: evaluateGates ignores everything except `gates`.
const { CONFIG } = require('./rubrics');
const GATES = CONFIG.gates; // frozen: rights, consent, factual_accuracy, approved_product_claims, security
const REF = /^[A-Za-z0-9_.:\/-]{1,160}$/;
function evaluateGates(input) {
  const given = input && typeof input === 'object' && input.gates && typeof input.gates === 'object' ? input.gates : {};
  const results = {}; const failed = []; const unevaluated = [];
  for (const g of GATES) {
    const e = Object.hasOwn(given, g) ? given[g] : null;
    const refs = e && Array.isArray(e.evidence_refs) ? e.evidence_refs.filter((r) => typeof r === 'string' && REF.test(r)) : [];
    if (e && e.status === 'fail') { results[g] = { status: 'fail', evidence_refs: refs }; failed.push(g); } // a fail needs no evidence to stand
    else if (e && e.status === 'pass' && refs.length > 0) results[g] = { status: 'pass', evidence_refs: refs };
    else { results[g] = { status: 'unknown', evidence_refs: refs }; unevaluated.push(g); } // pass without evidence is NOT a pass
  }
  const gate_status = failed.length ? 'fail' : unevaluated.length ? 'unknown' : 'pass';
  return { gate_status, results, failed, unevaluated };
}
module.exports = { GATES, evaluateGates };
