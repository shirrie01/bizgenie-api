'use strict';
// Umask-independent creation helpers for sandbox I/O. mkdir/mkdtemp/open modes are AND-ed with ~umask by the kernel (umask 022 turns a 0777 output dir into 0755, which the sandbox uid
// cannot write; umask 077/277 can leave a 0700 dir unusable or a 0444 copy at 0400), so every helper sets the EXACT intended mode on the created object afterwards (fchmod on the
// descriptor / chmod on the object we just created exclusively). The process umask is never changed (it is process-global and unsafe under concurrency).
const FS = require('node:fs'); const { mkdir, mkdtemp, chmod, open } = require('node:fs/promises');
async function mkdirExact(dir, mode) { await mkdir(dir, { mode }); await chmod(dir, mode); return dir; } // non-recursive, fails if it exists
async function mkdtempExact(prefix, mode = 0o700) { const dir = await mkdtemp(prefix); await chmod(dir, mode); return dir; }
async function writeFileExact(file, data, mode, encoding) { // exclusive create, no symlink follow, exact final mode
  const fh = await open(file, FS.constants.O_WRONLY | FS.constants.O_CREAT | FS.constants.O_EXCL | FS.constants.O_NOFOLLOW, mode);
  try { await fh.chmod(mode); if (typeof data === 'string') await fh.writeFile(data, encoding || 'utf8'); else await fh.writeFile(data); } finally { await fh.close(); }
}
module.exports = { mkdirExact, mkdtempExact, writeFileExact };
