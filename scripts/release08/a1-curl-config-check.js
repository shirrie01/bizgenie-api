#!/usr/bin/env node
'use strict';
// BG-A1-CAMPAIGN-403: READ-ONLY offline check of a retained curl configuration file. It reproduces how curl unescapes a double-quoted value in a config file, extracts the request body
// (data / data-binary / data-raw), and reports whether that body, as curl would have SENT it, is valid JSON and hashes to the approved pin. It sends nothing and prints only booleans and fingerprints:
// never the configuration, headers (the bearer token lives there), name, goal or ids.   Usage: node a1-curl-config-check.js <config-file> <pinned-body-sha256 (64 hex)>
const fs = require('node:fs');
const { bodyHash } = require('./a1-campaign-create');
// curl (tool_parsecfg.c): inside double quotes \\ \" \t \n \r \v are escapes; for ANY other character after a backslash the backslash is DROPPED (so — arrives as u2014).
function unquote(s) { let out = ''; for (let i = 0; i < s.length; i++) { const c = s[i]; if (c !== '\\') { out += c; continue; } i++; const n = s[i]; if (n === undefined) break; out += n === 't' ? '\t' : n === 'n' ? '\n' : n === 'r' ? '\r' : n === 'v' ? '\v' : n; } return out; }
function parseValue(rest) { const m = /^\s*(?:=|:)?\s*"((?:[^"\\]|\\.)*)"/.exec(rest); if (m) return { quoted: true, value: unquote(m[1]) }; const u = /^\s*(?:=|:)?\s*(\S+)/.exec(rest); return u ? { quoted: false, value: u[1] } : null; }
function extractBodies(config) { const out = []; for (const line of config.split(/\r?\n/)) { const m = /^\s*(data-binary|data-raw|data|json)(?=[\s=:])(.*)$/.exec(line); if (m) { const v = parseValue(m[2]); if (v) out.push({ option: m[1], ...v }); } } return out; }
function check(config, pin) {
  const bodies = extractBodies(config); if (bodies.length !== 1) return { ok: false, reason: `expected exactly one data option, found ${bodies.length}` };
  const b = bodies[0]; if (b.value.startsWith('@')) return { ok: false, reason: 'the body is read from a file (@): hash that file directly' };
  let parsed; try { parsed = JSON.parse(b.value); } catch { return { ok: true, option: b.option, valid_json: false, matches_pin: false }; }
  let h; try { h = bodyHash(parsed); } catch { h = null; } return { ok: true, option: b.option, valid_json: true, matches_pin: h === pin, hash8: h ? h.slice(0, 8) : null, pin8: pin.slice(0, 8) };
}
if (require.main === module) {
  const [file, pin] = process.argv.slice(2); if (!file || !/^[a-f0-9]{64}$/.test(pin || '')) { console.error('usage: node a1-curl-config-check.js <config-file> <64-hex pin>'); process.exit(2); }
  let cfg; try { cfg = fs.readFileSync(file, 'utf8'); } catch { console.error('STOP: cannot read the file'); process.exit(1); }
  const r = check(cfg, pin); if (!r.ok) { console.log(`STOP: ${r.reason}`); process.exit(1); }
  console.log(`body option: ${r.option} | as curl would send it: valid JSON: ${r.valid_json ? 'yes' : 'NO'} | hash matches the pin: ${r.matches_pin ? 'yes' : 'NO'}${r.hash8 ? ` (body ${r.hash8}, pin ${r.pin8})` : ''}`); process.exit(r.matches_pin ? 0 : 1);
}
module.exports = { unquote, parseValue, extractBodies, check };
