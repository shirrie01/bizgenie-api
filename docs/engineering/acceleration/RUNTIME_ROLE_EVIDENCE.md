# Runtime role and privilege evidence (ACC-04 package C6)

Source tooling only. Nothing here creates a role, changes a grant, connects to a target, or proves a target is configured correctly.

## What exists
- `src/security/runtimeRoleEvidence.js`: `collectRuntimeRoleEvidence` (read-only catalog queries as the **connecting** role), `evaluateRuntimeRoleEvidence` (fails closed with specific finding codes), `probePoolIsolation` (a transaction-local claim must not survive on a reused pooled connection; a session-level claim is detected).
- `scripts/ops/runtime-role-evidence.js`: operator CLI. `node scripts/ops/runtime-role-evidence.js --url-env <ENV_VAR_NAME> --expect expectations.json`. The connection string is read from the named environment variable and is never printed; the session is `BEGIN READ ONLY`; output is JSON; exit 0 only if everything passes (2 = refused config, 1 = findings, 3 = error).
- `test/acc05-runtime-role-evidence.postgres.integration.test.js`: runs on a **disposable** database only (gated on `TEST_DATABASE_URL`); creates and drops throw-away roles.

## Findings it can raise
`ROLE_IS_SUPERUSER`, `ROLE_BYPASSES_RLS`, `ROLE_CANNOT_LOGIN`, `ROLE_CAN_CREATE_ROLES`, `ROLE_CAN_CREATE_DATABASES`, `ROLE_HAS_REPLICATION`, `ROLE_CAN_CREATE_IN_PUBLIC_SCHEMA`, `ROLE_CAN_CREATE_IN_DATABASE`, `SESSION_ROLE_DIFFERS_FROM_CURRENT_ROLE`, `ROLE_FORBIDDEN_MEMBERSHIP`, `TABLE_MISSING`, `TABLE_NOT_PLAIN`, `RLS_NOT_ENABLED`, `RLS_NOT_FORCED`, `TABLE_OWNED_BY_RUNTIME_ROLE`, `TRUNCATE_GRANTED`, `REFERENCES_GRANTED`, `TRIGGER_GRANTED`, `APPEND_ONLY_TABLE_MUTABLE`, `SELECT_NOT_GRANTED`, `REQUIRED_OBJECT_MISSING`, `MIGRATION_HISTORY_UNVERIFIABLE`, `MIGRATION_NOT_APPLIED`, `EVIDENCE_MISSING`.

## Expectations file (operator-supplied; the tool invents no names)
```json
{ "appendOnlyTables": ["creative_quality_records"], "mutableTables": [], "requiredObjects": ["creative_quality_records"],
  "forbidMemberships": [], "historyTable": "supabase_migrations.schema_migrations", "requiredMigrationVersions": ["20261204090000"] }
```

## Important distinctions
- `bizgenie_creative_quality_runtime` is created **NOLOGIN** by the migration. A NOLOGIN role is not a runtime identity and is not evidence of a working login. The test shows a separate least-privilege LOGIN role that is a member of it passes, and that the base role cannot log in.
- Server-selected tenant/project/brand scope and transaction-local claims are application behaviour (`set_config(..., true)` in the repositories); this tool verifies the **database side** (no BYPASSRLS, forced RLS, no ownership, no DELETE/TRUNCATE on append-only tables, pooled-connection hygiene), not application scope selection.
- Whether a migration is "applied" is read from a history table the operator names; if it is absent or unreadable the tool reports it unverifiable rather than guessing.

## For eventual A-03 / A-05 approval, the operator must attach
Output of this CLI for the actual runtime login (not the migration/owner role); the expectations file used; the applied-migration inventory (stage 3 of `FOUNDER_ACTIVATION_SEQUENCE.md`); the pool-size and connection-lifetime settings of the deployed service. Claude does not run this against any target, and has not.

## Readiness verdict (BG-ACC05 Day 3 correction of #326)
The CLI now returns a READINESS verdict and refuses to go green on missing evidence:
- **READY (exit 0)** only when the expectations document declares a `control_profile` (an operator-chosen name; none is invented here), at least one table (`appendOnlyTables`/`mutableTables`), a `historyTable` and non-empty `requiredMigrationVersions`, the pool-isolation probe is attested (`ok` and a reused connection observed), and the runtime role evidence has no findings.
- **INCOMPLETE (exit 4)** when any declaration or attestation is missing; an empty expectations document (`{}`), `[]`, `null` or a bare string can never be green (the exact reproducer is a regression test).
- **BLOCKED (exit 1)** when the evidence fails (superuser, BYPASSRLS, ownership, grants, missing table/policy/migration, unscoped policy, etc.).
- `--role-only` prints the partial role findings with `readiness: NOT_ASSESSED` and never exits 0.
New evidence: schema USAGE, and per-table policies (name, command, roles, whether the qualifier/with-check is the unscoped constant `true`); a table with no policy applicable to the login or to a role it is a member of is `NO_POLICY_FOR_RUNTIME_ROLE`; an unscoped policy is `POLICY_UNSCOPED` unless the operator lists the table in `allowUnscopedPolicyTables`.
The control profile content (which tables, which roles) is a founder/operator decision; this tool only refuses to certify an undeclared one. Disposable databases only until separately approved. Not run against any target.
