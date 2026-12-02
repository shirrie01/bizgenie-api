# Lane A (Media / sandbox) — BG-ACCELERATION-01 evidence record

Branch `acc01-a-media`, cut from `integration/acc-01` at `c8c10675`. Draft PR base is `integration/acc-01`. Source only: nothing merged to a shared branch, nothing deployed, no migration, no secret, no cloud resource, no provider call, synthetic ffmpeg media only. The exact source SHA, PR and CI run are reported in the PR description and the lane report (a document cannot name its own commit).

## Deliverables

1. **Contract C1: `src/media/hardenedSandbox.js` (new).**
   - `buildArgs({ binds, writable, dirs, tmpfsBytes, command, chdir, uid, gid, bwrap })` returns the bubblewrap argv with the exact hardening set (unshare-all/net/user, disable-userns, assert-userns-disabled, die-with-parent, new-session, cap-drop ALL, uid/gid 65534, clearenv, LANG/LC_ALL=C) and read-only `/usr /lib /lib64 /etc/alternatives`. There is no writable bind unless `writable` is passed. `dirs` and `chdir` were added to the C1 signature because the three existing callers need them to stay byte-identical; the captain should fold this into CONTRACTS.md.
   - `run({ argv, limits, timeoutMs, stdoutCap, expectJson, bwrap, prlimit })` returns `{ status: ok | unavailable | invalid | limit, code, stdout, stderr[, json] }`. Namespace denial, missing tool and spawn failure are `unavailable`; timeout, over-cap output and kill signals are `limit`; other bad exits and non-object JSON are `invalid`. It **rejects** any argv whose program is not the bubblewrap binary, so there is no local or unsandboxed mode in the helper.
   - `writeImmutableCopy(dir, bytes, max[, names])` and `readRegularFile(path, max)` (the #275 logic, now throwing `HardenedSandboxError`).
2. **Golden-tested refactor.** Before any change, `test/fixtures/sandbox-args.golden.json` captured the argv of the compositor main run (`buildSandboxArgs`), the probe (`buildProbeSandboxArgs`, default and custom tool paths), and the actual spawn argv of `videoInspection` and `videoDecode` (spawn stubbed, nothing executed). After the refactor the compositor, inspection and decode all use `buildArgs` and the golden test passes: **all lists are byte-identical**. The compositor's production run and probe go through `sandbox.run`; its error codes (`COMPOSITION_OUTPUT_INVALID`, `COMPOSITOR_SANDBOX_UNAVAILABLE`) are unchanged.
3. **Scene replacement in the compositor.** Storyboard key `clips` (1-6 MP4 buffers, each gated like `source` and at most 64 MiB, 96 MiB in total) and per-shot `clip` (integer index, default 0). Rules: unknown keys, non-integer, negative or out-of-range index, wrong types, oversize, and more than six clips are refused; without `clips`, only index 0 is accepted. With `clips`, a separate `source` is refused as ambiguous (the clips are the sources). Only referenced clips are written and bound read-only into the sandbox; unreferenced ones are validated and dropped. Same hardened ffmpeg arguments per input, same verified output (codec, size, duration, no extra streams). Without `clips` the ffmpeg argv is unchanged.

## Tests added

- `test/hardened-sandbox-golden.test.js` (2): golden byte-identity, fixture sanity. Helper `test/helpers/sandboxArgCapture.js`, fixture `test/fixtures/sandbox-args.golden.json`.
- `test/hardened-sandbox.test.js` (12): argv shape and order, no writable bind by default, malformed input, no local mode, run status classification with stub bwrap/prlimit (ok, unavailable, invalid, limit, JSON handling, fixed environment, prlimit flags), refusal of non-bwrap argv, immutable copy and regular-file reader negatives (symlink, hardlink, FIFO, directory, empty, oversize).
- `test/ffmpeg-compositor-clips.test.js` (9): strict validation and negatives, source/clips exclusivity, filter graph and input order, pixel evidence that each shot comes from the right clip (red/green/blue/yellow, mixed sizes and lengths, repeated and default indices), replacement of one clip leaves the others unchanged, captions/accent/all aspect ratios, short-clip fail-closed, bubblewrap-mode clips, no-sandbox refusal.
- All pre-existing compositor tests (hero packshot, hardened verification, probe, sandbox failure behaviour) pass unchanged.

## Skipped tests

Locally (this build container has no `/usr/bin/bwrap`): the bubblewrap-mode compositor tests (existing ones and the new clips one) are skipped by their own guards; the "refuses without a sandbox" tests run instead. They run in hosted CI where bubblewrap is usable. Skips are reported in the PR.

## Remaining deficiencies (candid)

- Real bubblewrap execution of the refactored helper is evidenced only by hosted CI and by byte-identical argv; it has not been run under bubblewrap on a Cloud Run-like runtime (no cloud action permitted, #281 plan not executed).
- The compositor still contains a small test-only local runner and local probe path (reachable only with `isolation: 'local'` plus `allowUnsandboxedForTests`, refused by the constructor otherwise). The helper has none, but the file is not fully free of unsandboxed code. Removing it would require rewriting many existing tests (out of scope).
- `videoInspection` and `videoDecode` share only the argument builder. Their runners have different result vocabularies (reason codes, cancellation, cleanup flag) and were deliberately not unified, so there are still three process runners (helper, inspection, decode).
- `run()` returns stderr (capped, 4 KiB) to callers; callers must not expose it to customers.
- Clips: audio in clips is dropped (`-an` as before); mixed frame rates are normalised to 30 fps per shot; a clip too short for a shot fails closed after ffmpeg runs rather than being pre-checked; the 96 MiB total lives in a tmp directory on the worker, whose memory cost on Cloud Run is unmeasured; unreferenced clips are silently dropped. Nothing calls the new mode yet (default off; wiring is captain / caller work), and no quota or credit pricing for scene replacement is defined.
- `Dockerfile`, `runtime/*` and `scripts/staging/*` were not touched.
- No independent review has happened; R1 security and Codex review are separate lanes.
