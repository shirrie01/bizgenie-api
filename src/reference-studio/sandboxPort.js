'use strict';
// BG-ACCELERATION-01 lane C: the ONLY door through which Reference Studio reaches the hardened sandbox helpers.
// Today it re-exports the functions of src/generation-quotes/ffmpegHybridCompositor.js (#275/#282). Lane A will provide src/media/hardenedSandbox.js
// (contract C1); the integration captain then swaps this single file to re-export from there. Nothing else in src/reference-studio may require the compositor.
// There is deliberately NO local, host or unsandboxed mode anywhere behind this port.
const { buildSandboxArgs, probeHardened, writeImmutableCopy, readRegularOutput } = require('../generation-quotes/ffmpegHybridCompositor');
module.exports = Object.freeze({ buildSandboxArgs, probeHardened, writeImmutableCopy, readRegularOutput });
