'use strict';
// Lane H-2: deterministic, offline mutation check for the journey's guards. SIMULATED-evidence tooling, not a product feature.
// For each guard, a THROWAWAY COPY of the working tree (node_modules symlinked, .git excluded) is weakened by one exact text replacement,
// and the named tests must go RED. The real tree is never written to; the copy is deleted afterwards. A replacement that no longer matches
// exactly once fails the run (so a refactor cannot silently turn a mutation into a no-op). Unmutated baseline must be green first.
//   npm run journey:mutations            -> prints a markdown table, exits non-zero if any mutation survives or the baseline is red
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const J = 'test/acc01-founder-journey.test.js';
const GUARD = 'src/reference-studio/referenceGuard.js';
const MUTATIONS = [
  { id: 'M01', guard: 'reference_only branch of decideRelease', file: GUARD, edits: [["    if (referenceOnly) return deny('REFERENCE_ONLY');\n", '']], tests: [J] },
  { id: 'M02', guard: 'expiry denial (ASSET_EXPIRED)', file: GUARD, edits: [["|| t <= now.getTime()) return deny('ASSET_EXPIRED');", ") return deny('ASSET_EXPIRED');"]], tests: [J] },
  { id: 'M03', guard: 'consent denial (CONSENT_MISSING)', file: GUARD, edits: [["    if (asset.people_present === true && nil(asset.consent_ref)) return deny('CONSENT_MISSING');\n", '']], tests: [J] },
  { id: 'M04', guard: 'people_present undeclared denial (PEOPLE_UNDECLARED)', file: GUARD, edits: [["    if (nil(asset.people_present) && DECLARED_FIELDS.some((k) => !nil(asset[k]))) return deny('PEOPLE_UNDECLARED');\n", '']], tests: [J] },
  { id: 'M05', guard: 'evidence HMAC integrity check', file: 'src/quality/creativeAcceptance.js', edits: [["      if (!digestMatches(e.evidence_digest, evidenceDigest(c, e, fp, evidenceKey, binding))) { bad('EVIDENCE_INTEGRITY'); continue; } attested.push(c);\n", '']], tests: [J] },
  { id: 'M06', guard: 'evidence record cap (per revision)', file: 'src/quality/repository.js', edits: [['.length >= this.max) throw new Error(\'QUALITY_RECORD_LIMIT\');\n    this.rows.push', '.length >= Infinity) throw new Error(\'QUALITY_RECORD_LIMIT\');\n    this.rows.push']], tests: [J] },
  { id: 'M07', guard: 'audio licence <-> asset SHA-256 binding (not reachable from the journey)', file: 'src/media/audioLicence.js', edits: [["  if (expectedSha256 !== undefined && rec.asset_sha256 !== expectedSha256) return bad('AUDIO_LICENCE_ASSET_MISMATCH');\n", '']], tests: ['test/audio-pipeline.test.js'] },
  { id: 'M08', guard: 'carousel text policy refusal', file: 'src/media/carouselAssembler.js', edits: [["    if (issues.length) fail('CAROUSEL_TEXT_POLICY_REFUSED', 422, { issues });\n", '']], tests: [J] },
  { id: 'M09', guard: 'tenant isolation: trusted-scope pin (every scopeMismatch) AND membership check both removed', file: 'src/authorization/service.js', edits: [['function scopeMismatch(actor, expected = {}) {\n', 'function scopeMismatch(actor, expected = {}) {\n  if (actor) return false;\n'], ['    if (!profile || !tenant || !membership || !roleAllows(membership.role, action)) {', '    if (!profile || !tenant) {'], ['      membership_role: membership.role,', "      membership_role: membership ? membership.role : 'owner',"]], tests: [J] },
  { id: 'M09a', guard: 'tenant isolation: trusted-scope pin alone removed (membership check remains)', file: 'src/authorization/service.js', edits: [['function scopeMismatch(actor, expected = {}) {\n', 'function scopeMismatch(actor, expected = {}) {\n  if (actor) return false;\n']], tests: [J], expectSurvive: true },
  { id: 'M09b', guard: 'tenant isolation: membership check alone removed (trusted-scope pin remains)', file: 'src/authorization/service.js', edits: [['    if (!profile || !tenant || !membership || !roleAllows(membership.role, action)) {', '    if (!profile || !tenant) {'], ['      membership_role: membership.role,', "      membership_role: membership ? membership.role : 'owner',"]], tests: [J], expectSurvive: true },
  { id: 'M10', guard: 'idempotency replay / no double charge', file: 'src/billing/repository.js', edits: [['    if (!entryId) return null;\n    const entry = this.entriesById.get(entryId);', '    return null;\n    const entry = this.entriesById.get(entryId);']], tests: [J] },
  { id: 'M11', guard: 'calendar never presents a scheduled item as published', file: 'src/campaigns/workspaceCalendar.js', edits: [["occurrence_kind:publication?'published':schedule?'scheduled':'unscheduled'", "occurrence_kind:publication||schedule?'published':'unscheduled'"]], tests: [J] },
  { id: 'M12', guard: 'insert-time rights stripping (allowedUsesForIntake)', file: GUARD, edits: [['  return ok ? [...uses] : uses.filter((u) => !GENERATE_REFERENCE_RIGHTS.includes(u));', '  return [...uses];']], tests: [J] },
  { id: 'M13', guard: 'read-time release check in referenceForGeneration', file: 'src/media-intake/service.js', edits: [["   if(!decideRelease({asset:row,destination:{kind:'generation_provider',tenant_id:scope.tenant_id},now:this.now()}).allowed)throw new QuoteError('RESOURCE_NOT_AVAILABLE',404);", '']], tests: [J] },
  { id: 'M14', guard: 'loader-level intake release check (findAuthorizedReference)', file: 'src/media/repository.js', edits: [['    if (intake && !decideRelease({ asset: intake, destination: { kind: "generation_provider", tenant_id: tenantId }, now }).allowed) return null;\n', '']], tests: [J] },
];

function copyTree(dest) {
  fs.cpSync(ROOT, dest, { recursive: true, filter: (src) => { const rel = path.relative(ROOT, src); return !(rel === 'node_modules' || rel === '.git' || rel.startsWith(`node_modules${path.sep}`) || rel.startsWith(`.git${path.sep}`)); } });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dest, 'node_modules'), 'dir');
}
function runTests(cwd, tests) {
  const r = spawnSync(process.execPath, ['--test', ...tests], { cwd, encoding: 'utf8', timeout: 240000, env: { ...process.env, NODE_ENV: 'test' } });
  const out = `${r.stdout || ''}${r.stderr || ''}`; const num = (k) => Number((out.match(new RegExp(`^# ${k} (\\d+)`, 'm')) || [0, 0])[1]);
  const failing = [...new Set([...out.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1].trim()))];
  return { status: r.status, pass: num('pass'), fail: num('fail'), failing };
}
function main() {
  const only = process.argv.slice(2).filter((a) => /^M\d+[a-z]?$/.test(a)); const list = only.length ? MUTATIONS.filter((m) => only.includes(m.id)) : MUTATIONS;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc01-mutations-')); const rows = []; let baselineOk = true;
  try {
    const work = path.join(tmp, 'tree'); copyTree(work);
    const baseline = runTests(work, [...new Set(list.flatMap((m) => m.tests))]); baselineOk = baseline.status === 0;
    process.stdout.write(`baseline (unmutated copy): ${baselineOk ? 'GREEN' : 'RED'} pass=${baseline.pass} fail=${baseline.fail}\n`);
    if (baselineOk) for (const m of list) {
      const file = path.join(work, m.file); const original = fs.readFileSync(file, 'utf8'); let mutated = original;
      for (const [from, to] of m.edits) { if (mutated.split(from).length !== 2) throw new Error(`${m.id}: edit does not match exactly once in ${m.file}: ${from.slice(0, 70)}`); mutated = mutated.replace(from, () => to); }
      fs.writeFileSync(file, mutated);
      try { const r = runTests(work, m.tests); rows.push({ ...m, red: r.status !== 0 && r.fail > 0, fail: r.fail, failing: r.failing }); } finally { fs.writeFileSync(file, original); }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  process.stdout.write('\n| ID | Guard disabled (throwaway copy) | Tests run | Result | Failing tests (first 3) |\n|---|---|---|---|---|\n');
  for (const r of rows) process.stdout.write(`| ${r.id} | ${r.guard} | ${r.tests.join(', ')} | ${r.red ? `RED (${r.fail} fail)` : r.expectSurvive ? 'survived (expected: redundant layer)' : 'SURVIVED'} | ${r.failing.slice(0, 3).join(' ; ').replace(/\|/g, '/')} |\n`);
  const survived = rows.filter((r) => (r.expectSurvive ? r.red : !r.red)); // an expected-redundant mutation that turns red is also reported (the layering changed)
  process.stdout.write(`\n${rows.length - survived.length}/${rows.length} mutations behaved as documented; ${survived.length} unexpected. The working tree was never modified.\n`);
  process.exit(baselineOk && survived.length === 0 && rows.length === list.length ? 0 : 1);
}
main();
