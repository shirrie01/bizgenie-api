'use strict';
// npm run migrations:rehearse:pg17 — SOURCE-ONLY helper. Starts a THROWAWAY official postgres:17 container bound to 127.0.0.1 only (tmpfs data directory, random port, random password),
// runs scripts/rehearse-migrations.js against it with synthetic data, then removes the container. Needs a reachable Docker daemon and the postgres:17 image; makes no cloud call and spends nothing.
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const net = require('node:net');
const name = 'bg-pg17-rehearsal-' + crypto.randomBytes(4).toString('hex'), password = crypto.randomBytes(12).toString('hex');
const docker = (...a) => spawnSync('docker', a, { encoding: 'utf8' });
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
(async () => {
  if (docker('info').status !== 0) { console.error(JSON.stringify({ ok: false, refused: 'docker daemon not reachable; use the hosted CI "PostgreSQL 17 migration rehearsal" job instead' })); process.exit(5); }
  const port = await freePort();
  const run = docker('run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${port}:5432`, '-e', `POSTGRES_PASSWORD=${password}`, '--tmpfs', '/var/lib/postgresql/data', 'postgres:17');
  if (run.status !== 0) { console.error(run.stderr); process.exit(5); }
  let code = 1;
  try {
    for (let i = 0; i < 60; i++) { if (docker('exec', name, 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1').status === 0 && docker('exec', name, 'psql', '-U', 'postgres', '-h', '127.0.0.1', '-tAc', 'select 1').status === 0) break; await new Promise((r) => setTimeout(r, 1000)); }
    const r = spawnSync(process.execPath, [require('node:path').join(__dirname, '../rehearse-migrations.js'), ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:${port}/postgres` } });
    code = r.status === null ? 1 : r.status;
  } finally { docker('rm', '-f', name); }
  process.exit(code);
})();
