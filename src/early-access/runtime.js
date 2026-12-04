// Dedicated least-privilege pool for the public early-access route (BG-ACC07). Never reuses the application pool and never provisions secrets or roles.
// The login named in EARLY_ACCESS_DATABASE_URL must be separately approved to SET ROLE bizgenie_early_access_runtime (no membership is granted by the migration).
const RUNTIME_ROLE = "bizgenie_early_access_runtime";
const OPS_ROLE = "bizgenie_early_access_ops";
const sameDatabase = (a, b) => ["protocol", "hostname", "port", "pathname"].every((k) => a[k] === b[k]);
function createEarlyAccessPool({ env, Pool = require("pg").Pool } = {}) {
  const raw = env.EARLY_ACCESS_DATABASE_URL, app = env.BRAND_BRAIN_DATABASE_URL;
  let u, a;
  try { u = new URL(raw); a = new URL(app); } catch { throw new Error("EARLY_ACCESS_DATABASE_URL and BRAND_BRAIN_DATABASE_URL must be valid database URLs"); }
  if (!["postgres:", "postgresql:"].includes(u.protocol) || !u.hostname || !sameDatabase(u, a)) throw new Error("EARLY_ACCESS_DATABASE_URL must target the same database as BRAND_BRAIN_DATABASE_URL");
  if (raw === app || (u.username === a.username && u.password === a.password)) throw new Error("EARLY_ACCESS_DATABASE_URL must use a different login from the application pool");
  return new Pool({ connectionString: raw, options: `-c role=${RUNTIME_ROLE}`, max: 3 });
}
module.exports = { RUNTIME_ROLE, OPS_ROLE, createEarlyAccessPool };
