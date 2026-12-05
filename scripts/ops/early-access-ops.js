#!/usr/bin/env node
// Operator CLI for early-access retention, subject deletion and staged invitation records (BG-ACC07). SOURCE ONLY: nothing runs unless an operator is approved to.
// Connects with EARLY_ACCESS_OPS_DATABASE_URL and SET ROLE bizgenie_early_access_ops. Destructive actions are dry-run unless --execute is passed. Never sends mail.
const { Pool } = require("pg");
const ops = require("../../src/early-access/operations");
const { OPS_ROLE } = require("../../src/early-access/runtime");
const [cmd, ...rest] = process.argv.slice(2);
const flag = (n) => rest.includes(`--${n}`);
const val = (n) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
(async () => {
  const url = process.env.EARLY_ACCESS_OPS_DATABASE_URL;
  if (!url) { console.error(JSON.stringify({ ok: false, refused: "EARLY_ACCESS_OPS_DATABASE_URL is required" })); process.exit(2); }
  const pool = new Pool({ connectionString: url, options: `-c role=${OPS_ROLE}`, max: 2 });
  try {
    let out;
    if (cmd === "purge") out = await ops.purgeExpired(pool, { execute: flag("execute") });
    else if (cmd === "summary") out = await ops.signupSummary(pool);
    else if (cmd === "retention-health") { out = await ops.retentionHealth(pool, { maxLagHours: Number(val("max-lag-hours") || 48) }); if (out.status !== "OK") process.exitCode = 5; }
    else if (cmd === "request-deletion") out = await ops.requestDeletion(pool, { workEmail: val("email"), verifiedBy: val("verified-by"), verificationRef: val("verification-ref") });
    else if (cmd === "execute-deletion") out = await ops.executeDeletion(pool, { requestId: val("request-id"), execute: flag("execute") });
    else if (cmd === "propose-invitations") out = await ops.proposeInvitations(pool, { stage: Number(val("stage")), count: Number(val("count")) });
    else if (cmd === "approve-stage") out = await ops.recordStageApproval(pool, { stage: Number(val("stage")), approvalRef: val("approval-ref") });
    else { console.error("usage: summary|retention-health|purge|request-deletion --email E --verified-by L --verification-ref R|execute-deletion --request-id ID|propose-invitations --stage N --count N|approve-stage --stage N --approval-ref URL [--execute]"); process.exit(64); }
    console.log(JSON.stringify({ ok: true, ...out }));
  } catch (e) { console.error(JSON.stringify({ ok: false, error: e.message })); process.exitCode = 1; } finally { await pool.end(); }
})();
