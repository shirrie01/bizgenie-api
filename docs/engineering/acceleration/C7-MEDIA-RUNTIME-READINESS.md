# C7 media runtime readiness (source preparation only)

Status: PREPARED, NOT EXECUTED. No Cloud Run, cloud, network, secret, database or paid provider was touched. A0/A1 LOCKED; A2 HOLD; incremental spend GBP 0. This packet does not approve or start A-01 or A-07 (`approvals/A-01-runtime-approval-packet.md`, `approvals/A-07-real-host-sandbox-diagnostic-packet.md`); it states what source and tests already cover, what only a real host can show, and how failures are classified. It does not invent limits: every number below is read from source.

## 1. Coverage: requirement, source, test, what is still unobserved
| Requirement | Source | Local/CI test | Not yet observed on a real hosted runtime |
|---|---|---|---|
| Bubblewrap argv (user/pid/net namespaces, read-only system binds, clean env) | `src/media/hardenedSandbox.js` `buildArgs` | `hardened-sandbox-golden`, `hardened-sandbox` | Cloud Run gen1/gen2 user-namespace permission (A-01) |
| Real sandbox execution | same, `run` | `hardened-sandbox-real` (needs `REQUIRE_REAL_SANDBOX=1` to be non-skippable) | same |
| UID mapping of output dirs (0700 fingerprint dir, uid 65534) | `src/media/exactFs.js`, `src/reference-studio/fingerprintT1.js` | `acc01-c-fingerprint-t1`; real mapping only via A-07 diagnostic | A-07 |
| Umask independence (077/022/000/277) | `exactFs.js` sets exact modes, never changes process umask | `sandbox-fs-umask` | inherited umask of the host (A-07) |
| Fingerprinting | `src/reference-studio/fingerprintT1.js` | `acc01-c-fingerprint-t1` | A-07 |
| FFmpeg compositor, hybrid UGC | `src/media/stillCompositor.js`, `videoDecode.js`, `scopedVideoInspection.js` | `ffmpeg-compositor-clips`, `ffmpeg-hybrid-compositor`, `still-compositor`, `scoped-video-inspection` | bubblewrap-mode tests executed (not skipped) on host |
| Carousel assembly | `src/media/carouselAssembler.js` | `carousel-assembler` | none identified beyond host sandbox |
| Image/video/audio inspection | `imageInspection.js`, `videoInspection.js`, `audioInspection.js` | `image-inspection`, `video-inspection` | host toolchain versions (`toolchainSelfTest.js`) |
| Malware inspection | `src/media-intake/uploadInspector.js` requires a `malwareScanner` unless `allowUnscanned` is passed. **Composition (`src/activation/premiumComposition.js` ~132-142):** with `MALWARE_SCANNER=clamd` (+ `MALWARE_SCANNER_HOST`) the `clamd` adapter is built; without a scanner the unscanned path is accepted ONLY when `BIZGENIE_ENVIRONMENT=staging` AND `MEDIA_INTAKE_ALLOW_UNSCANNED=true` (otherwise composition refuses to start). That staging exception passes `allowUnscanned: true` to the inspector and the intake service. **It is a deliberately gated isolated-staging exception, not production behaviour and not evidence of a scan.** | `upload-inspector` with `test/helpers/fake-clamd.js` (fake scanner only), composition gating tests where present | **no real scanner engine/service is provisioned or evidenced.** Structural inspection is not a malware scan. Whether a given deployment ran scanned or unscanned cannot be inferred from missing output; it requires the explicit configuration and runtime capability flag (`unscannedAccepted`), which must be read, not assumed. Release authority is never inferred from an absent scanner result. |
| Temp cleanup | `videoDecode.js` removes its directory in `finally`; `exactFs` / diagnostic removes its own root | `sandbox-hardened-failure-behaviour` | cleanup under host kill/OOM |
| Resource limits | `DEFAULT_LIMITS` address space 1 GiB, CPU 10 s, 64 fds, 1 MiB file size, core 0; optional `nproc` 1..4096; `tmpfsBytes` 1..64 MiB; output watcher (<=1024 entries, 200 ms poll, not a quota); decode concurrency cap 2 (`DECODE_BUSY`) | `hardened-sandbox`, `sandbox-hardened-failure-behaviour` | container pid/memory limits and disk quota are host requirements (`HOST_REQUIREMENTS`) the helper does not provide; no bwrap seccomp filter is passed |
| Fail closed when sandbox unavailable | `run` never starts a host process instead of the sandbox; `VIDEO_INSPECTION_ISOLATION=local` is refused outside `BIZGENIE_ENVIRONMENT=staging` (`productionComposition.js`) | `sandbox-capability-probe`, `hardened-sandbox` | a valid hosted result is "unavailable" (A-01/A-07 treat it as evidence, not a defect) |

## 2. Failure classes (from `run`)
| Status | Meaning | Customer-facing handling required |
|---|---|---|
| `unavailable` | spawn failure, bwrap/prlimit missing (exit 127), namespace denial on stderr, or `DECODE_BUSY` | fail closed, retryable later, no debit, nothing weakened |
| `limit` | timeout (exit 124), stdout/output over cap, killed by signal | job failed for a bounded reason; no debit; do not retry automatically with larger limits |
| `invalid` | other non-zero exit or non-JSON when JSON expected | input rejected |
| `ok` | exit 0 (and JSON object when expected) | proceed |
Filesystem helpers throw `SANDBOX_COPY_INVALID` / `SANDBOX_FILE_INVALID` on link, special-file, size or inode mismatches. Any of these must map to a non-charge outcome via the existing C3 reconciliation (no output persisted, reservation released only on a definitive refusal).

## 3. Gaps that are NOT closed by this packet
1. Real hosted namespace/UID/umask behaviour (A-01/A-07; needs founder approval and an approved build).
2. A real malware scanner. Only a fake test double exists; "clean" must not be read as virus-free. The staging-only `allowUnscanned` exception exists in composition and must stay out of any release path; a missing scanner result must never be read as permission to release.
3. Container-level pid/memory/disk-quota and seccomp: host configuration, not source.
4. Hosted CI must show `REQUIRE_REAL_SANDBOX=1` tests executed (not skipped) on the exact head.

## 4. Fallback hosting comparison (comparison only; nothing implemented, no vendor claim verified)
If Cloud Run gen1/gen2 denies user namespaces, the isolation design (not the limits) must change; no weakening is proposed. Options to evaluate by the same A-07 acceptance script, each unverified here:
| Option | Needed property to verify | Unknown from source |
|---|---|---|
| Cloud Run job / service on a different execution environment | unprivileged user namespaces, writable tmp quota | actual platform behaviour |
| VM / container host the operator controls (Compute-type or equivalent) | can grant `systempaths`/userns as CI does, pid/memory/disk limits, no inbound exposure | cost, patching ownership, whether it is within the founder's infrastructure approvals |
| Dedicated worker with a different sandbox (for example gVisor- or microVM-based) | would replace bubblewrap argv and golden tests | whether FFmpeg/ffprobe behaviour is unchanged; requires a new design and independent review |
Cost and availability for each are unknown and are not estimated. Any option needs its own founder approval before use; A2 stays on HOLD.

## 5. Next actions (none run here)
1. Independent review of this packet against A-01/A-07.
2. Founder decision on A-01/A-07 and a real malware scanner (gated, separate).
3. After approval only: run the existing A-07 script; record `uid_inside`, modes per umask, exit codes.
