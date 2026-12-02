# Lane D: creative stills and audio (BG-ACCELERATION-01)

Branch `acc01-d-creative`, cut from `integration/acc-01` at `c8c10675`. Source-only: no provider call, no network, no secret, no migration, no deployment. Contract C6 (and C1 through the port).

Note: `docs/launch/BG_PRELAUNCH_NARRATION_AUDIO_STILLS_PROPOSAL.md` does not exist on this base, so the design follows CONTRACTS.md C6 and the existing compositor patterns only.

## Deliverables (all new files)
| File | Purpose |
|---|---|
| `src/media/stillSandboxPort.js` | The single sandbox seam. Re-exports `buildSandboxArgs`, `probeHardened`, `writeImmutableCopy`, `readRegularOutput`, `PROBE_LIMITS`, `FONT_ROOTS` from `ffmpegHybridCompositor.js` (unchanged), plus small generalisations the video primitives cannot do: `buildReadOnlySandboxArgs` (no writable bind), `runHardened` (prlimit, injectable `spawn`), `inspectFileHardened`, `probeFileHardened` (caller-chosen demuxer whitelist for PNG/JPEG/WAV/MP3). |
| `src/media/stillCompositor.js` | `StillCompositor.compose({ background, storyboard, profile })` image in, image out. Allow-listed storyboard keys, presets 9:16 / 1:1 / 4:5 / 16:9 (1080 wide or 1920x1080), PNG or JPEG output, real product PNG and logo PNG (alpha required), text through files with `expansion=none`, brand font only under reviewed font roots (realpath check), header-level dimension limits before any decoder runs, output through `readRegularOutput` then a separate hardened probe. |
| `src/media/carouselAssembler.js` | 2-10 slides, claims check on all slide text first (`brandConsistency.createTextPolicy`, reused), ordered deep-frozen manifest `bg-carousel.v1` with SHA-256 per slide and a manifest digest (timestamp excluded), `verifyCarousel`, no partial output on failure. |
| `src/audio-generation/*` | Provider-neutral `submit/poll` (zod schemas, `normalizePoll/normalizeSubmission`, unconfigured provider) mirroring `src/video-generation`; `FixtureAudioGenerationProvider` is FIXTURE ONLY: deterministic synthetic tone/speech-like WAV produced in-process, no external call. |
| `src/media/audioLicence.js` | C6 licence record `{ licence_type, licensor, term, territory, proof_ref }` validator; refuses missing, unknown type, expired, not yet valid, uncovered territory, missing proof; `fixture` type accepted only with `allowFixture: true`. |
| `src/media/audioInspection.js` | `AudioInspector.inspect(bytes, checks)`: ffprobe (duration, codec, rate, channels) and ffmpeg `ebur128` (integrated LUFS, LRA, true peak) in the read-only sandbox; stable failure codes. |
| `src/media/audioMix.js` | `AudioMixer.mix({ narration, music, sfx[], duration_seconds })`: licence check per input, bounded inputs, music ducked by sidechain, `loudnorm` to -16 LUFS / -1.5 dBTP, 48 kHz stereo PCM WAV, output re-inspected before return. |

## Tests added (all offline, synthetic media generated in-process)
- `test/still-compositor.test.js` (14): port identity with the compositor primitives, read-only sandbox argv, validation matrix (about 40 negative cases: hostile text, bad numbers, oversize, non-alpha or JPEG product, wrong presets), filter graph shape, probe verification, spawn fakes (spawn throw, error event, 127, bwrap denial, non-zero exit, timeout, missing/garbage/oversize output, probe deny/fail/garbage/mismatch, text policy, concurrency), real-ffmpeg pixel evidence (centred alpha product, transparent half shows background, logo corner, accent bar, text band only), all four presets, JPEG output.
- `test/carousel-assembler.test.js` (5): bounds, claims refusal with codes only, manifest immutability and tamper/reorder detection, failure with slide index, end-to-end with the real compositor.
- `test/audio-pipeline.test.js` (9): fixture provider, licence matrix, pure inspection helpers, mix validation, spawn fakes, real ffprobe/ffmpeg inspection and mix (loudness within 3 LU of -16, duration, ducking path).
- `test/support/pngPixels.js`: test-only PNG encoder/decoder.

## Skipped tests
Three real-sandbox tests (one per file) skip when `/usr/bin/bwrap` is not usable (the `sandboxUsable` pattern); they run on hosted CI where bubblewrap works. Real-ffmpeg tests run in explicit test-only `local` isolation (needs `allowUnsandboxedForTests: true`); there is no `local` production mode in any new tool.

## Remaining deficiencies
- Real-sandbox paths for stills and audio were not executed in the authoring container (no bubblewrap); evidence is hosted CI only. Argv equality with the hardened set is covered by shared `buildSandboxArgs` and the read-only builder tests.
- Loudness uses single-pass `loudnorm`; the window is +/-3 LU around -16 LUFS. Very short (<1 s) or very quiet inputs may be refused rather than corrected. A two-pass measure-then-apply is a follow-up.
- Text width is an estimate (0.68 em per character) not a rendered measurement; long text is refused, not auto-shrunk.
- No audio file is bound into the video compositor (its `voiceover` input is Lane A's); the mixed WAV can be passed to it by the captain's wiring.
- Licence-type roster, provider selection, quote classes and credit prices remain UNRESOLVED (C6/Section 10); nothing here prices or bills.
- Not independently reviewed.

## Wiring notes for the captain
- Swap `stillSandboxPort.js` for the Lane A `hardenedSandbox.js` mapping once available; `StillCompositor`, `AudioInspector` and `AudioMixer` use only the port. The generalised helpers (`buildReadOnlySandboxArgs`, `runHardened`, `inspectFileHardened`, `probeFileHardened`) should move into the C1 helper or stay in the port.
- C7 factories (`createXService`) are not provided: construct `new StillCompositor({ fontFile })`, `new CarouselAssembler({ compositor, brandBrain })`, `new AudioMixer({ licenceOptions })` behind default-off flags; fixture provider never in production wiring.
- Carousel manifest is ready to store with one campaign revision; licence records map to the C5 `licence_ref` fields.

## D-2 security corrective (review R2 lane D findings; source-only, not independently reviewed)
| Finding | Fix | Evidence |
|---|---|---|
| M-D1 licence not bound to bytes, caller-supplied | Record gains `asset_sha256`; `resolveAssetLicence` hashes the actual bytes (private copy), requires claim hash == computed hash, then requires an INJECTED server-side `licenceResolver({kind, asset_sha256, proof_ref})` to return the authoritative record (null, throw or no resolver = refused, 503 when absent), which is re-validated against the same bytes and must match the claim on type, licensor, proof_ref and hash. `validateMix` is async and mixes only the hashed private copies. `createRegistryResolver` is an operator-side helper (tests, fixtures). | `test/audio-pipeline.test.js` (licence binding, mix validation, real mix mismatch) |
| m-D2 carousel TOCTOU | Slides and profile are snapshot (plain data only, accessors/exotic prototypes/depth refused, Buffers copied) and deep-frozen before the first await; policy check and composition use only the snapshot. The still compositor also copies every Buffer into its plan. | `test/carousel-assembler.test.js`, `test/still-compositor.test.js` |
| m-D3 date rollover | Strict calendar round-trip (also hour/minute/second ranges, no 24:00:00). | `test/audio-pipeline.test.js` |
| m-D4 type confusion | `aspect_ratio` and `format` must be strings. | `test/still-compositor.test.js` |
| m-D5 duplicated sandbox port | Production (bubblewrap) runs now use `hardenedSandbox.run()` (argv[0] guard, output-directory `watch`, anchored setup-failure classification) and `buildArgs()` (read-only builder is byte-identical to the former hand-rolled argv, pinned by a literal-argv test; golden-args tests untouched). The `local` isolation runner remains in the port ONLY for disposable tests (`allowUnsandboxedForTests`); it does not classify stderr. `bwrap` path is now passed consistently to argv build and run. | `test/*` stub-bwrap tests (setup failure, hostile later/multi-line stderr, watcher flood kill) |
| m-D6 fixture job ids | Job id hash includes `user_id` and `project_id`; `poll` requires the submitting tenant (`user_id`, `project_id`) and answers a cross-tenant or tenant-less poll exactly like an unknown job. | `test/audio-pipeline.test.js` |

Deficiencies and notes:
- `hardenedSandbox.run()` keeps only the first 4 KiB of stderr, so the ebur128 summary is read from the head: the analysis command now passes `-hide_banner`. Input with very large embedded metadata could push the summary out of the window; that fails closed as `AUDIO_LOUDNESS_UNMEASURABLE`.
- `run()` has no injectable `spawn`, so bubblewrap-path tests use shell stub tools; real bwrap behaviour is only exercised on hosted CI (REQUIRE_REAL_SANDBOX).
- The licence resolver, the licence-type roster and what a real store looks like remain the captain's wiring (UNRESOLVED founder decision); date-only `term.end` still means the start of that day (unchanged semantics).
- `src/reference-studio/sandboxPort.js` and fingerprintT1 are lane C and untouched here (same unanchored regex noted in m-D5/m-C3).
- Not independently reviewed.

## CD-3 minors (BG-ACCELERATION-01; implementer's record, not an independent review)

Branch `acc01-cd3-minors`. Responds to R3 MINOR-1 (audio / still part) and the lane D condition on the licence resolver.

- **Read once**: `src/media/inputSnapshot.js` snapshots caller input synchronously at the boundary (own data properties only, accessors refused, Buffers copied, depth and array bounds). `AudioMixer.mix` / `validateMix`, `resolveAssetLicence` (asset object, licence claim, resolver result) and `validateStillStoryboard` / `StillCompositor.compose` check size, kind, hash and use bytes ONLY from the snapshot, so a getter on `audio` cannot pass the 5 MiB limit and deliver other bytes. Accessor inputs are refused with the tool's invalid-input code.
- **Production licence resolver hook**: `createStoredMetadataResolver({ load })` is the only resolver accepted when `NODE_ENV=production` (checked when `AudioMixer` is constructed and on every `resolveAssetLicence` call, error `AUDIO_LICENCE_RESOLVER_NOT_STORED_METADATA`, 503). `load({ kind, asset_sha256, proof_ref })` must read STORED intake / provider metadata, never request data. `createRegistryResolver` and any ad-hoc function count as test doubles in production. `allowFixture: true` is refused at construction in production. `createEchoResolverForTests({ record })` is a labelled (`testOnly`) double that trusts the record it is given; it refuses to be created or to answer under `NODE_ENV=production`. Wiring the real `load` to the stored metadata is still an operator task (nothing here is mounted).
