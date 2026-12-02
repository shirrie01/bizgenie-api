'use strict';
// BG-ACCELERATION-01 lane C: the ONLY door through which Reference Studio reaches the hardened sandbox helpers.
// CD-3: every function now comes from the C1 helper src/media/hardenedSandbox.js (run() with its argv[0] guard, output-directory watcher and anchored setup-failure classification;
// buildArgs(); writeImmutableCopy(); readRegularFile()). The only thing still borrowed from the video compositor is probeHardened(), which is itself a thin wrapper over sandbox.run().
// There is deliberately NO local, host or unsandboxed mode anywhere behind this port.
const sandbox = require('../media/hardenedSandbox');
const { probeHardened } = require('../generation-quotes/ffmpegHybridCompositor');

const MiB = 1024 * 1024;
// Read-only /in binds, ONE writable /out directory, 4 MiB tmpfs /tmp, chdir /out. Same hardening argv as the previous compositor-backed port (pinned literally by test).
function buildSandboxArgs({ inputs, outputDir, command, bwrap }) {
  if (!Array.isArray(inputs)) throw new TypeError('SANDBOX_ARGS_INVALID:inputs');
  return sandbox.buildArgs({ ...(bwrap === undefined ? {} : { bwrap }), dirs: ['/in', '/out'], binds: inputs.map(([host, inner]) => ({ host, inner })), writable: [{ host: outputDir, inner: '/out' }], tmpfsBytes: 4 * MiB, chdir: '/out', command });
}
const writeImmutableCopy = (parentDir, bytes, maxBytes) => sandbox.writeImmutableCopy(parentDir, bytes, maxBytes);
const readRegularOutput = (file, maxBytes) => sandbox.readRegularFile(file, maxBytes);
// run({ argv, limits, timeoutMs, watch, ... }) -> { status: 'ok'|'unavailable'|'invalid'|'limit', code }. Rejects (never runs a host process) when argv[0] is not the bubblewrap binary.
const run = (opts) => sandbox.run(opts);

module.exports = Object.freeze({ buildSandboxArgs, probeHardened, writeImmutableCopy, readRegularOutput, run });
