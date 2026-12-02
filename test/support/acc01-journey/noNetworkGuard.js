'use strict';
// BG-ACCELERATION-01 lane H: local no-network guard for the offline founder harness (test support only).
// scripts/golden-journey/no-real-network.js was considered and does not fit: it refuses to load without a disposable PostgreSQL
// target (safety.target) and it never records attempts. This guard needs neither a database nor any env, DENIES every non-loopback
// socket, HTTP(S), fetch, DNS, UDP and child-process escape, and COUNTS each attempt so the evidence report can state networkAttempts.
// Loopback sockets are allowed because supertest talks to the in-process express app over 127.0.0.1; they are counted separately.
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const dgram = require('node:dgram');
const cp = require('node:child_process');
const path = require('node:path');

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const isLoopback = (h) => LOOPBACK.has(String(h).toLowerCase());
let installed = null;

function install() {
  if (installed) return installed;
  const state = { attempts: [], probes: [], loopback: 0, mode: 'journey' };
  const record = (kind, target) => {
    (state.mode === 'probe' ? state.probes : state.attempts).push({ kind, target: String(target).slice(0, 120) });
    const e = new Error('ACC01_JOURNEY_NETWORK_FORBIDDEN'); e.code = 'ACC01_JOURNEY_NETWORK_FORBIDDEN'; return e;
  };
  const originals = {};
  const connect = net.Socket.prototype.connect; originals.connect = connect;
  net.Socket.prototype.connect = function patched(...args) {
    let a = args[0]; if (Array.isArray(a)) a = a[0];
    const host = typeof a === 'object' && a !== null ? (a.host || 'localhost') : typeof args[1] === 'string' ? args[1] : 'localhost';
    if (typeof a === 'string' || (a && a.path) || !isLoopback(host)) throw record('socket', typeof a === 'string' ? a : (a && a.path) || host);
    state.loopback += 1; return connect.apply(this, args);
  };
  const hostOf = (input) => (typeof input === 'string' || input instanceof URL ? new URL(input).hostname : (input && (input.hostname || String(input.host || 'localhost').split(':')[0])) || 'localhost');
  for (const mod of [http, https]) for (const name of ['request', 'get']) {
    const original = mod[name]; originals[`${mod === http ? 'http' : 'https'}.${name}`] = original;
    mod[name] = function patched(...args) { const h = hostOf(args[0]); if (!isLoopback(h)) throw record('http', h); return original.apply(this, args); };
  }
  const realFetch = globalThis.fetch; originals.fetch = realFetch;
  globalThis.fetch = function patchedFetch(input, ...rest) {
    let h; try { h = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).hostname; } catch { h = String(input); }
    if (!isLoopback(h)) return Promise.reject(record('fetch', h));
    state.loopback += 1; return realFetch.call(this, input, ...rest);
  };
  const deny = (kind) => (...args) => { throw record(kind, String(args[0])); };
  originals.lookup = dns.lookup; originals.plookup = dns.promises.lookup;
  dns.lookup = function patchedLookup(host, opts, cb) {
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    if (!isLoopback(host)) { const e = record('dns', host); process.nextTick(() => cb(e)); return undefined; }
    const address = host === '::1' || host === '[::1]' ? '::1' : '127.0.0.1'; process.nextTick(() => (opts && opts.all ? cb(null, [{ address, family: address.includes(':') ? 6 : 4 }]) : cb(null, address, address.includes(':') ? 6 : 4))); return undefined;
  };
  dns.promises.lookup = async function patchedPLookup(host, opts = {}) { if (!isLoopback(host)) throw record('dns', host); const address = host === '::1' ? '::1' : '127.0.0.1'; return opts && opts.all ? [{ address, family: address.includes(':') ? 6 : 4 }] : { address, family: address.includes(':') ? 6 : 4 }; };
  originals.dgram = dgram.createSocket; dgram.createSocket = deny('udp');
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const original = cp[name]; originals[`cp.${name}`] = original;
    cp[name] = function patched(file, ...rest) { if (path.resolve(String(file)) !== process.execPath && !(name === 'fork')) throw record('child_process', file); return original.call(this, file, ...rest); };
  }
  installed = {
    state,
    get attempts() { return state.attempts.length; },
    get loopbackConnections() { return state.loopback; },
    // Deliberately attempt forbidden egress; these are recorded as probes (not journey attempts) to prove the guard is live.
    async probe() {
      state.mode = 'probe'; const results = {};
      try {
        try { await fetch('https://example.invalid/'); results.fetch = 'ALLOWED'; } catch (e) { results.fetch = e.code || 'ERR'; }
        try { https.request('https://example.invalid/'); results.https = 'ALLOWED'; } catch (e) { results.https = e.code || 'ERR'; }
        try { net.connect(443, '203.0.113.1'); results.socket = 'ALLOWED'; } catch (e) { results.socket = e.code || 'ERR'; }
        try { cp.spawnSync('/usr/bin/curl', ['https://example.invalid/']); results.curl = 'ALLOWED'; } catch (e) { results.curl = e.code || 'ERR'; }
        try { await dns.promises.lookup('example.invalid'); results.dns = 'ALLOWED'; } catch (e) { results.dns = e.code || 'ERR'; }
      } finally { state.mode = 'journey'; }
      return results;
    },
  };
  return installed;
}
module.exports = { install };
