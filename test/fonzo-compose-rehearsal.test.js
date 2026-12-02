'use strict';
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const { rehearse, parse } = require('../scripts/creative/fonzo-compose-rehearsal');
const have = fs.existsSync('/usr/bin/ffmpeg') && fs.existsSync('/usr/bin/ffprobe') && fs.existsSync('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf');
test('offline rehearsal of "The first crack": two placeholder plates + placeholder packshot compose to an 8 s 9:16 H.264 file with no audio, flagged as placeholder media', { skip: !have }, async () => {
  const r = await rehearse({}); assert.equal(r.placeholder_media, true); assert.deepEqual([r.codec, r.width, r.height, r.audio_streams], ['h264', 720, 1280, 0]); assert.ok(Math.abs(r.duration - 8) < 0.25); assert.ok(r.bytes > 10_000); fs.rmSync(r.file, { force: true });
});
test('rehearsal arguments are strict: unknown options and a wrong plate count are refused before any media work', async () => {
  assert.throws(() => parse(['--shell', 'x']), /unknown option/); await assert.rejects(() => rehearse({ plates: ['only-one.mp4'] }), /exactly two/);
});
