#!/usr/bin/env node
'use strict';
// Operator tool (NOT run by Claude against any target): read-only runtime role evidence for the role in the connection string held in the named environment variable.
//   node scripts/ops/runtime-role-evidence.js --url-env BIZGENIE_RUNTIME_DATABASE_URL --expect expectations.json
// The URL is read from the environment variable NAME you pass; it is never printed or logged. Output is JSON evidence + a READINESS verdict: READY (exit 0) only with a declared control_profile, declared tables, migration history, required versions and an attested pool-isolation probe, and no findings.
// INCOMPLETE (exit 4) when any declaration or attestation is missing (an empty expectations document is always INCOMPLETE); BLOCKED (exit 1) when evidence fails. `--role-only` prints the partial role findings with readiness NOT_ASSESSED (never exit 0).
const fs = require('node:fs');
const { Pool } = require('pg');
const { collectRuntimeRoleEvidence, evaluateReadiness, evaluateRuntimeRoleEvidence, probePoolIsolation } = require('../../src/security/runtimeRoleEvidence');
async function main(argv) {
  const get = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const urlEnv = get('--url-env'); const expectFile = get('--expect');
  if (!urlEnv || !/^[A-Z][A-Z0-9_]*$/.test(urlEnv) || !expectFile) { console.error('usage: --url-env <ENV_VAR_NAME> --expect <file.json>'); return 2; }
  const url = process.env[urlEnv]; if (!url) { console.error('REFUSED: environment variable ' + urlEnv + ' is not set'); return 2; }
  const exp = JSON.parse(fs.readFileSync(expectFile, 'utf8'));
  const pool = new Pool({ connectionString: url, max: 2, statement_timeout: 5000, connectionTimeoutMillis: 5000, application_name: 'bizgenie-runtime-role-evidence' });
  pool.on('error', () => {});
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      const evidence = await collectRuntimeRoleEvidence(client, { tables: [...(exp.appendOnlyTables || []), ...(exp.mutableTables || [])], requiredObjects: exp.requiredObjects || [], historyTable: exp.historyTable || null });
      await client.query('ROLLBACK');
      const isolation = await probePoolIsolation(pool, {});
      const roleOnly = argv.includes('--role-only'); const readiness = evaluateReadiness(evidence, isolation, exp); const verdict = evaluateRuntimeRoleEvidence(evidence, exp && typeof exp === 'object' ? exp : {});
      const code = roleOnly ? (verdict.ok && readiness.verdict !== 'BLOCKED' ? 4 : 1) : readiness.verdict === 'READY' ? 0 : readiness.verdict === 'BLOCKED' ? 1 : 4;
      const out = { generated_at: new Date().toISOString(), database: evidence.who.database, role: evidence.who.current_user, server_version_num: evidence.who.server_version_num, evidence, verdict, pool_isolation: isolation, readiness: roleOnly ? { verdict: 'NOT_ASSESSED', ready: false, incomplete: readiness.incomplete, findings: readiness.findings } : readiness, ok: code === 0 };
      process.stdout.write(JSON.stringify(out, null, 2) + '\n'); return code;
    } finally { client.release(); }
  } finally { await pool.end().catch(() => {}); }
}
main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error('ERROR: ' + (e && e.code ? e.code : 'FAILED')); process.exit(3); });
