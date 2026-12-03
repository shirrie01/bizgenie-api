'use strict';
// Shared helpers for the PostgreSQL 17 rehearsal (BG-ACC-01-FD lane D). SOURCE ONLY: it only ever talks to a disposable loopback PostgreSQL named by TEST_DATABASE_URL,
// creates a throwaway database per run and drops it afterwards. Synthetic data only. It refuses anything that is not loopback or looks hosted.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');

const MIGRATIONS_DIR = path.join(__dirname, '../../supabase/migrations');
const LOOPBACK = ['127.0.0.1', 'localhost', '::1', '[::1]'];

function guardUrl(url) {
  if (!url) return { ok: false, code: 2, message: 'TEST_DATABASE_URL is required' };
  const target = new URL(url);
  if (!LOOPBACK.includes(target.hostname)) return { ok: false, code: 2, message: 'refusing: the rehearsal database must be on loopback (a disposable local PostgreSQL), not ' + target.hostname };
  if (/supabase|pooler|amazonaws|azure|googleapis|neon\.tech/i.test(url) || (/supabase/i.test(process.env.SUPABASE_URL || '') && target.hostname === new URL(process.env.SUPABASE_URL).hostname)) return { ok: false, code: 2, message: 'refusing: this looks like a hosted database' };
  return { ok: true, target };
}

// Every migration file, in apply order (lexicographic == timestamp order). Generic: lanes that add drafts later are picked up automatically.
function migrationFiles(dir = MIGRATIONS_DIR) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
}
function fileInfo(files, dir = MIGRATIONS_DIR) {
  return files.map((f) => ({ file: f, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex') }));
}
const readSql = (f, dir = MIGRATIONS_DIR) => fs.readFileSync(path.join(dir, f), 'utf8');

const SUPABASE_STUBS = "do $$ begin if not exists(select 1 from pg_roles where rolname='anon')then create role anon nologin;end if;if not exists(select 1 from pg_roles where rolname='authenticated')then create role authenticated nologin;end if;if not exists(select 1 from pg_roles where rolname='service_role')then create role service_role nologin;end if;end $$";
const AUTH_STUB = "create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable set search_path='' as 'select null::uuid'";

// Create a brand-new scratch database; returns { pool, url, db, drop }.
async function createScratch(url, prefix = 'pg17_') {
  const guard = guardUrl(url); if (!guard.ok) throw new Error(guard.message);
  const admin = new Pool({ connectionString: url, max: 1 }); admin.on('error', () => {});
  const db = prefix + crypto.randomUUID().replaceAll('-', '');
  await admin.query(`create database ${db}`);
  const u = new URL(url); u.pathname = '/' + db;
  const pool = new Pool({ connectionString: u.toString(), max: 4 }); pool.on('error', () => {});
  await pool.query(SUPABASE_STUBS); await pool.query(AUTH_STUB);
  return { pool, url: u.toString(), db, admin, async drop() { await pool.end().catch(() => {}); await admin.query(`drop database if exists ${db} with (force)`).catch(() => {}); await admin.end().catch(() => {}); } };
}
async function applyFiles(pool, files, dir = MIGRATIONS_DIR) { for (const f of files) await pool.query(readSql(f, dir)); }
async function serverVersion(url) { const p = new Pool({ connectionString: url, max: 1 }); try { const r = (await p.query("select current_setting('server_version_num')::int n, version() v")).rows[0]; return { num: r.n, string: r.v }; } finally { await p.end(); } }

module.exports = { MIGRATIONS_DIR, guardUrl, migrationFiles, fileInfo, readSql, createScratch, applyFiles, serverVersion, SUPABASE_STUBS, AUTH_STUB };
