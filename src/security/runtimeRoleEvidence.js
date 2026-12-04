// BG-ACC05 C6: READ-ONLY runtime role/privilege evidence for the role the API actually connects as. Used against disposable PostgreSQL in tests and, only when an operator
// separately approves it, against a target database via scripts/ops/runtime-role-evidence.js. It never creates roles, changes grants or writes rows, and never returns a secret.
// Expectations (table lists, required objects) are INPUTS: this module does not invent role names, schemas or policy.
const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
const ident = (s) => typeof s === 'string' && /^[a-z_][a-z0-9_]{0,62}$/.test(s);

async function collectRuntimeRoleEvidence(client, { tables = [], requiredObjects = [], historyTable = null } = {}) {
  if (!client || typeof client.query !== 'function') throw new TypeError('RUNTIME_ROLE_CLIENT_REQUIRED');
  for (const t of [...tables, ...requiredObjects]) if (!ident(t)) throw new TypeError('RUNTIME_ROLE_IDENTIFIER_INVALID');
  const q = async (sql, params = []) => (await client.query(sql, params)).rows;
  const [who] = await q(`select current_user as current_user, session_user as session_user, current_database() as database, current_setting('server_version_num')::int as server_version_num,
    r.rolsuper, r.rolbypassrls, r.rolcanlogin, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolinherit,
    has_schema_privilege(current_user,'public','CREATE') as public_create, has_database_privilege(current_user,current_database(),'CREATE') as database_create
    from pg_roles r where r.rolname=current_user`);
  const memberships = await q(`select r.rolname from pg_auth_members m join pg_roles r on r.oid=m.roleid join pg_roles u on u.oid=m.member where u.rolname=current_user order by 1`);
  const tableRows = [];
  for (const name of tables) {
    const [row] = await q(`select c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) as owner,
      pg_get_userbyid(c.relowner)=current_user as owned_by_runtime,
      ${PRIVS.map((p) => `has_table_privilege(current_user,c.oid,'${p}') as "${p.toLowerCase()}"`).join(', ')}
      from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname=$1`, [name]);
    tableRows.push(row ? { name, present: true, ...row } : { name, present: false });
  }
  const objects = [];
  for (const name of requiredObjects) objects.push({ name, present: !!(await q('select to_regclass($1) as r', ['public.' + name]))[0].r });
  let history = null;
  if (historyTable) {
    const exists = (await q('select to_regclass($1) as r', [historyTable]))[0].r;
    if (!exists) history = { present: false, versions: [] };
    else { try { history = { present: true, versions: (await q(`select version::text as version from ${historyTable} order by 1`)).map((x) => x.version) }; } catch (_e) { history = { present: true, readable: false, versions: [] }; } }
  }
  return { who, memberships: memberships.map((m) => m.rolname), tables: tableRows, objects, history };
}

// expectations: { appendOnlyTables: [], mutableTables: [], forbidMemberships: [], requiredMigrationVersions: [] }. Returns { ok, findings:[{code, subject}] }. Anything unknown fails closed.
function evaluateRuntimeRoleEvidence(evidence, { appendOnlyTables = [], mutableTables = [], forbidMemberships = [], requiredMigrationVersions = [] } = {}) {
  const findings = []; const add = (code, subject = null) => findings.push({ code, subject });
  const w = evidence && evidence.who; if (!w) return { ok: false, findings: [{ code: 'EVIDENCE_MISSING', subject: null }] };
  if (w.rolsuper) add('ROLE_IS_SUPERUSER'); if (w.rolbypassrls) add('ROLE_BYPASSES_RLS'); if (!w.rolcanlogin) add('ROLE_CANNOT_LOGIN');
  if (w.rolcreaterole) add('ROLE_CAN_CREATE_ROLES'); if (w.rolcreatedb) add('ROLE_CAN_CREATE_DATABASES'); if (w.rolreplication) add('ROLE_HAS_REPLICATION');
  if (w.public_create) add('ROLE_CAN_CREATE_IN_PUBLIC_SCHEMA'); if (w.database_create) add('ROLE_CAN_CREATE_IN_DATABASE');
  if (w.current_user !== w.session_user) add('SESSION_ROLE_DIFFERS_FROM_CURRENT_ROLE');
  for (const m of evidence.memberships || []) if (forbidMemberships.includes(m) || ['pg_write_server_files', 'pg_read_server_files', 'pg_execute_server_program', 'pg_database_owner'].includes(m)) add('ROLE_FORBIDDEN_MEMBERSHIP', m);
  const byName = new Map((evidence.tables || []).map((t) => [t.name, t]));
  for (const name of [...appendOnlyTables, ...mutableTables]) {
    const t = byName.get(name);
    if (!t || !t.present) { add('TABLE_MISSING', name); continue; }
    if (t.relkind !== 'r') add('TABLE_NOT_PLAIN', name);
    if (!t.relrowsecurity) add('RLS_NOT_ENABLED', name); if (!t.relforcerowsecurity) add('RLS_NOT_FORCED', name);
    if (t.owned_by_runtime) add('TABLE_OWNED_BY_RUNTIME_ROLE', name);
    if (t.truncate) add('TRUNCATE_GRANTED', name); if (t.references) add('REFERENCES_GRANTED', name); if (t.trigger) add('TRIGGER_GRANTED', name);
    if (appendOnlyTables.includes(name) && (t.update || t.delete)) add('APPEND_ONLY_TABLE_MUTABLE', name);
    if (!t.select) add('SELECT_NOT_GRANTED', name);
  }
  for (const o of evidence.objects || []) if (!o.present) add('REQUIRED_OBJECT_MISSING', o.name);
  if (requiredMigrationVersions.length) {
    const h = evidence.history; if (!h || !h.present || h.readable === false) add('MIGRATION_HISTORY_UNVERIFIABLE');
    else for (const v of requiredMigrationVersions) if (!h.versions.includes(String(v))) add('MIGRATION_NOT_APPLIED', String(v));
  }
  return { ok: findings.length === 0, findings };
}

// Pool isolation probe: a transaction-local claim must be gone when ANOTHER request reuses the same physical connection, and a session-level (non-local) claim must be detected.
async function probePoolIsolation(pool, { claimName = 'bizgenie.runtime_probe', rounds = 20 } = {}) {
  if (!pool || typeof pool.connect !== 'function') throw new TypeError('RUNTIME_ROLE_POOL_REQUIRED');
  if (!/^[a-z_]+\.[a-z_]+$/.test(claimName)) throw new TypeError('RUNTIME_ROLE_CLAIM_NAME_INVALID');
  const leaks = []; let reused = false; const pids = new Set();
  for (let i = 0; i < rounds; i++) {
    const a = await pool.connect();
    try { await a.query('BEGIN'); await a.query('select set_config($1,$2,true)', [claimName, `tenant_${i}`]); await a.query('COMMIT'); pids.add((await a.query('select pg_backend_pid() pid')).rows[0].pid); } finally { a.release(); }
    const b = await pool.connect();
    try { const pid = (await b.query('select pg_backend_pid() pid')).rows[0].pid; if (pids.has(pid)) reused = true; const v = (await b.query('select nullif(current_setting($1,true),\'\') v', [claimName])).rows[0].v; if (v !== null) leaks.push({ round: i, value_present: true }); } finally { b.release(); }
  }
  return { ok: leaks.length === 0 && reused, reused_connection_observed: reused, leaks };
}

module.exports = { collectRuntimeRoleEvidence, evaluateRuntimeRoleEvidence, probePoolIsolation };
