'use strict';
// Test support (lane H): deterministic clock and id factories so two runs of the journey produce identical ids and hashes.
const { createHash } = require('node:crypto');
const FIXED_NOW = '2026-12-03T10:00:00.000Z';
const sha256 = (v) => createHash('sha256').update(Buffer.isBuffer(v) ? v : typeof v === 'string' ? v : canonical(v)).digest('hex');
function canonical(v) { return Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v === undefined ? null : v); }
function uuidSequence(prefix = 0xacc01) { let n = 0; return () => { n += 1; return `${(prefix * 0x1000 + n).toString(16).padStart(8, '0').slice(-8)}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`; }; }
const clock = (iso = FIXED_NOW) => () => new Date(iso);
module.exports = { FIXED_NOW, sha256, canonical, uuidSequence, clock };
