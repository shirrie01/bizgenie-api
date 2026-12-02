'use strict';
// BG-ACCELERATION-01 CD-3 (review MINOR-1, audio/still part): read a caller-supplied input ONCE at the module boundary.
// snapshotInput(value, fail) walks the value synchronously and returns a plain copy: own DATA properties only (an accessor, a Proxy trap that is not a plain data read, a non-plain prototype,
// a `__proto__` key, a class instance or anything deeper than 6 levels / longer than 64 array items is refused through `fail(code)`), Buffers are copied. Every later size / kind / hash check and the
// use of the bytes read ONLY the snapshot, so a getter on `audio` (or on any nested field) cannot return different values for the check and for the use.
const MAX_DEPTH = 6, MAX_ITEMS = 64;
function snapshotInput(value, fail) {
  const bad = () => fail();
  const walk = (v, depth) => {
    if (depth > MAX_DEPTH) return bad();
    if (v === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof v)) return v;
    if (Buffer.isBuffer(v)) return Buffer.from(v);
    if (Array.isArray(v)) {
      if (Object.getPrototypeOf(v) !== Array.prototype || v.length > MAX_ITEMS) return bad();
      const out = []; for (let i = 0; i < v.length; i++) { const d = Object.getOwnPropertyDescriptor(v, i); if (!d || !('value' in d)) return bad(); out.push(walk(d.value, depth + 1)); } return out;
    }
    if (typeof v === 'object') {
      const proto = Object.getPrototypeOf(v); if (proto !== Object.prototype && proto !== null) return bad();
      const out = {}; for (const k of Object.keys(v)) { if (k === '__proto__') return bad(); const d = Object.getOwnPropertyDescriptor(v, k); if (!d || !('value' in d)) return bad(); out[k] = walk(d.value, depth + 1); } return out;
    }
    return bad();
  };
  return walk(value, 0);
}
module.exports = { snapshotInput };
