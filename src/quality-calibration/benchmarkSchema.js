'use strict';
// ABSTRACT schema for tracking provisional benchmark scores. The registry of real private benchmark scores lives OUTSIDE this public repo (private Mission Control record).
// This module holds no ratings, names, media, hashes or file names. Entries reference private records only by an opaque `pvt:` ref.
const { getRubric } = require('./rubrics');
const STATUSES = Object.freeze(['provisional_manual', 'calibrated', 'retired']);
const RULE = 'rescore only where authorised media and sufficient evidence are available';
const KEYS = ['entry_ref', 'category', 'rubric_version', 'status', 'score_status', 'rater_count', 'rule_ack'];
function validateBenchmarkEntry(e) {
  const p = []; if (!e || typeof e !== 'object' || Array.isArray(e)) return ['SHAPE'];
  const extra = Object.keys(e).filter((k) => !KEYS.includes(k)); if (extra.length) p.push('UNEXPECTED_KEYS'); // no free-form fields: nowhere to put names, hashes, files or scores
  if (typeof e.entry_ref !== 'string' || !/^pvt:[A-Za-z0-9_-]{1,64}$/.test(e.entry_ref)) p.push('ENTRY_REF_OPAQUE_PVT_REQUIRED'); if (!getRubric(e.category)) p.push('CATEGORY'); if (!STATUSES.includes(e.status)) p.push('STATUS');
  if (!['scored_privately', 'unscored'].includes(e.score_status)) p.push('SCORE_STATUS'); if (!Number.isInteger(e.rater_count) || e.rater_count < 0) p.push('RATER_COUNT'); if (e.rule_ack !== RULE) p.push('RULE_ACK');
  return p;
}
module.exports = { STATUSES, RULE, KEYS, validateBenchmarkEntry };
