#!/usr/bin/env node
'use strict';
// BG-ACC-01-FD-20261202 FD-10: C5 COMPATIBILITY ACCEPTANCE tool (lane B-2). It does NOT change MEDIA_RELEASE_REQUIRE_C5 and never reads it from the process environment: it only answers
// "if the founder turned MEDIA_RELEASE_REQUIRE_C5=true on, how many EXISTING intake / asset rows would be denied, and why?", using the production release guard itself (decideRelease / decideNoIntakeRelease)
// with requireC5 forced true and, for comparison, forced false. Pure and offline: rows come from an INJECTED source or a JSON fixture file; the CLI refuses connection strings and URLs and never opens a
// database, network or cloud connection. Fail closed: an invalid row, an invalid clock, or an unreadable source is reported (and exits non-zero), never silently counted as allowed.
// The report is evidence for a founder decision; it does not approve anything. See docs/engineering/acceleration/lanes/B2.md (checklist).
const fs = require('node:fs'); const path = require('node:path');
const { decideRelease, decideNoIntakeRelease, GENERATE_REFERENCE_RIGHTS } = require('../src/reference-studio/referenceGuard');
const REPORT_VERSION = 'c5-compat-report.v1'; const MAX_ROWS = 1_000_000; const SAMPLE_LIMIT = 20;
const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const bump = (m, k) => { m[k] = (m[k] || 0) + 1; };
const sortObj = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

// rows: { now: ISO string | Date, intakes: [row], assets_without_intake?: [row], requiredRight?: string }. Returns the report (plain data, deterministic). Never throws for bad rows; throws TypeError for a bad envelope.
//   intake row: customer_media_intakes columns (intake_id | asset_id, tenant_id, state, use_scope, rights_basis, people_present, consent_ref, licence_ref, source_kind, retention_class, expires_at).
//   asset row without an intake: media_assets columns (asset_id, tenant_id, source_kind, internal_release_path); evaluated for the *.generate.reference right.
function buildCompatReport(input) {
  if (!isObj(input)) throw new TypeError('C5_COMPAT_INPUT_INVALID');
  const nowDate = input.now instanceof Date ? input.now : typeof input.now === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(input.now) ? new Date(input.now) : null;
  if (!nowDate || !Number.isFinite(nowDate.getTime())) throw new TypeError('C5_COMPAT_CLOCK_INVALID'); // no clock of our own: the evaluation instant is an explicit input
  const intakes = input.intakes === undefined ? [] : input.intakes; const orphans = input.assets_without_intake === undefined ? [] : input.assets_without_intake;
  if (!Array.isArray(intakes) || !Array.isArray(orphans) || intakes.length + orphans.length > MAX_ROWS) throw new TypeError('C5_COMPAT_INPUT_INVALID');
  const requiredRight = input.requiredRight === undefined ? GENERATE_REFERENCE_RIGHTS[0] : input.requiredRight;
  if (!GENERATE_REFERENCE_RIGHTS.includes(requiredRight)) throw new TypeError('C5_COMPAT_RIGHT_INVALID');
  const out = { total: 0, allowed_now_and_after: 0, newly_denied: 0, already_denied: 0, invalid_rows: 0 };
  const newlyByReason = {}, alreadyByReason = {}, invalidByReason = {}, diagnostics = {}, samples = { newly_denied: [], already_denied: [], invalid: [] };
  const keep = (list, v) => { if (list.length < SAMPLE_LIMIT) list.push(v); };
  const idOf = (r, i, kind) => `${kind}:${isObj(r) && typeof (r.intake_id || r.asset_id) === 'string' && ID.test(r.intake_id || r.asset_id) ? (r.intake_id || r.asset_id) : `#${i}`}`;
  intakes.forEach((row, i) => {
    out.total += 1; const ref = idOf(row, i, 'intake');
    if (!isObj(row)) { out.invalid_rows += 1; bump(invalidByReason, 'ROW_NOT_AN_OBJECT'); keep(samples.invalid, { ref, reason: 'ROW_NOT_AN_OBJECT' }); return; }
    // The guard evaluates the same row under both settings. The destination is the row's own tenant (the provider release on behalf of the owner), exactly as production binds it.
    const dest = { kind: 'generation_provider', tenant_id: row.tenant_id };
    const off = decideRelease({ asset: row, destination: dest, now: nowDate, requireC5: false }); const on = decideRelease({ asset: row, destination: dest, now: nowDate, requireC5: true });
    if (on.allowed) { out.allowed_now_and_after += 1; if (on.diagnostics) for (const d of on.diagnostics) bump(diagnostics, d); return; }
    if (off.allowed) { out.newly_denied += 1; bump(newlyByReason, on.reason); keep(samples.newly_denied, { ref, reason: on.reason }); return; }
    if (off.reason === 'ASSET_INVALID' || off.reason === 'DESTINATION_UNKNOWN' || off.reason === 'CLOCK_INVALID') { out.invalid_rows += 1; bump(invalidByReason, off.reason); keep(samples.invalid, { ref, reason: off.reason }); return; }
    out.already_denied += 1; bump(alreadyByReason, off.reason); keep(samples.already_denied, { ref, reason: off.reason });
  });
  orphans.forEach((row, i) => {
    out.total += 1; const ref = idOf(row, i, 'asset');
    const d = decideNoIntakeRelease({ asset: row, requiredRight }); // independent of MEDIA_RELEASE_REQUIRE_C5: reported separately so the founder sees the whole picture
    if (d.allowed) { out.allowed_now_and_after += 1; return; }
    if (d.reason === 'ASSET_INVALID') { out.invalid_rows += 1; bump(invalidByReason, d.reason); keep(samples.invalid, { ref, reason: d.reason }); return; }
    out.already_denied += 1; bump(alreadyByReason, `NO_INTAKE:${d.reason}`); keep(samples.already_denied, { ref, reason: `NO_INTAKE:${d.reason}` });
  });
  return {
    report_version: REPORT_VERSION, evaluated_at: nowDate.toISOString(), setting_evaluated: 'MEDIA_RELEASE_REQUIRE_C5=true', setting_changed: false, required_right: requiredRight,
    counts: out, newly_denied_by_reason: sortObj(newlyByReason), already_denied_by_reason: sortObj(alreadyByReason), invalid_by_reason: sortObj(invalidByReason), diagnostics_on_allowed: sortObj(diagnostics),
    samples, // row identifiers and reasons only: no tenant, customer or media content
    // A report is evidence, not an approval: acceptance is a founder decision recorded outside this tool, and invalid rows must be zero before any flag change is even considered.
    ready_for_founder_review: out.invalid_rows === 0, acceptance: 'NOT_GRANTED_BY_THIS_TOOL',
  };
}

// source: { async fetchRows() -> { now, intakes, assets_without_intake } } supplied by the caller (a read-only export, a fixture loader, a test double). Source failure fails closed.
async function evaluateCompat({ source } = {}) {
  if (!source || typeof source.fetchRows !== 'function') throw new TypeError('C5_COMPAT_SOURCE_REQUIRED');
  let rows; try { rows = await source.fetchRows(); } catch { throw new TypeError('C5_COMPAT_SOURCE_UNAVAILABLE'); }
  return buildCompatReport(rows);
}
const fixtureSource = (file, readFile = (p) => fs.readFileSync(p, 'utf8')) => ({ async fetchRows() { return JSON.parse(readFile(file)); } });

function formatText(r) {
  const c = r.counts; const lines = [`C5 compatibility report (${r.report_version}) evaluated at ${r.evaluated_at}`, `setting evaluated: ${r.setting_evaluated} (NOT changed by this tool)`, `rows: ${c.total}  allowed: ${c.allowed_now_and_after}  NEWLY DENIED: ${c.newly_denied}  already denied: ${c.already_denied}  invalid: ${c.invalid_rows}`];
  for (const [title, m] of [['newly denied by reason', r.newly_denied_by_reason], ['already denied by reason', r.already_denied_by_reason], ['invalid rows by reason', r.invalid_by_reason], ['diagnostics on allowed rows', r.diagnostics_on_allowed]]) { lines.push(`${title}:`); const ks = Object.keys(m); if (!ks.length) lines.push('  (none)'); for (const k of ks) lines.push(`  ${k}: ${m[k]}`); }
  lines.push(`ready for founder review: ${r.ready_for_founder_review}  acceptance: ${r.acceptance}`); return `${lines.join('\n')}\n`;
}

// CLI: node scripts/c5-compat-report.js --fixture rows.json [--format json|text]. Exit 0 report produced, 2 usage/source error. Exit code never encodes approval.
function runCli(argv, { readFile, stdout = (s) => process.stdout.write(s), stderr = (s) => process.stderr.write(s) } = {}) {
  const args = argv.slice(); let fixture = null, format = 'json';
  while (args.length) { const a = args.shift(); if (a === '--fixture') fixture = args.shift(); else if (a === '--format') format = args.shift(); else { stderr(`unknown argument: ${String(a).slice(0, 40)}\n`); return 2; } }
  if (typeof fixture !== 'string' || !fixture || !['json', 'text'].includes(format)) { stderr('usage: c5-compat-report.js --fixture <rows.json> [--format json|text]\n'); return 2; }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(fixture) || /^(postgres|postgresql|mysql|redis|mongodb)(ql)?:/i.test(fixture)) { stderr('refused: only a local JSON fixture file is accepted; this tool never connects to a database, network or cloud\n'); return 2; }
  let report; try { report = buildCompatReport(JSON.parse((readFile || ((p) => fs.readFileSync(path.resolve(p), 'utf8')))(fixture))); } catch (e) { stderr(`cannot build report: ${e instanceof TypeError ? e.message : 'FIXTURE_UNREADABLE_OR_INVALID'}\n`); return 2; }
  stdout(format === 'text' ? formatText(report) : `${JSON.stringify(report, null, 2)}\n`); return 0;
}
if (require.main === module) process.exitCode = runCli(process.argv.slice(2));
module.exports = { REPORT_VERSION, buildCompatReport, evaluateCompat, fixtureSource, formatText, runCli };
