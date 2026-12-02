'use strict';
// BG-ACCELERATION-01 lane H: `npm run journey:offline`. Runs the deterministic offline synthetic founder journey and prints ONE JSON evidence report.
// Evidence class SIMULATED: in-memory repositories and fakes behind the real express app; no database, network, Stripe, provider or publication.
// Exit code 0 only when every step passes, no non-loopback network attempt was recorded, and nothing was published.
const { execFileSync } = require('node:child_process');
const path = require('node:path');
// Read the source SHA BEFORE the guard goes live (the guard forbids every non-node child process, including git).
let sourceSha = 'UNKNOWN';
try { sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* not a git checkout */ }
const guard = require('../../test/support/acc01-journey/noNetworkGuard').install(); // before any journey module opens a socket or process

// index.js prints a boot banner on load; keep stdout a single JSON document.
const log = console.log; console.log = () => {};
let journey; try { journey = require('../../test/support/acc01-journey/journey'); } finally { console.log = log; }

(async () => {
  const { report } = await journey.runFounderJourney({ guard });
  report.probes = await guard.probe(); // proves the guard is live: each forbidden egress attempt is refused (recorded apart from journey attempts)
  report.sourceSha = sourceSha; report.workingTreeNote = 'sourceSha is the checkout HEAD at run time; uncommitted changes are not reflected';
  report.networkAttempts = guard.attempts; report.publishedItems = report.publishedItems || 0;
  const clean = report.status === 'PASS' && report.networkAttempts === 0 && report.publishedItems === 0 && Object.values(report.probes).every((v) => v === 'ACC01_JOURNEY_NETWORK_FORBIDDEN');
  if (!clean) report.status = 'FAIL';
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = clean ? 0 : 1;
})().catch((error) => { process.stdout.write(`${JSON.stringify({ schema: journey ? journey.SCHEMA : 'acc01-offline-journey.v1', status: 'FAIL', evidenceClass: 'SIMULATED', networkAttempts: guard.attempts, publishedItems: 0, failure: String(error && error.message || error) })}\n`); process.exitCode = 1; });
