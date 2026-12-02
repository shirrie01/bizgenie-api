'use strict';
// Test support (lane H): still/carousel composition through the REAL CarouselAssembler and the REAL storyboard validator of the lane D
// StillCompositor, with the sandboxed pixel step replaced by a deterministic in-process fake (no bwrap, no ffmpeg, no child process).
// What this proves: slide-count/storyboard validation, the claims/text policy, manifest digests and tamper detection.
// What this does NOT prove: that real pixels were composed inside a sandbox (that remains hosted-CI/lane D evidence).
const { StillCompositor } = require('../../../src/media/stillCompositor');
const { CarouselAssembler, verifyCarousel } = require('../../../src/media/carouselAssembler');
const { treatmentToDna } = require('../../../src/treatment/treatmentToDna');
const syntheticTreatment = require('../../helpers/synthetic-treatment');
const { encodePng } = require('../pngPixels');
const { sha256 } = require('./determinism');

const FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'; // never opened by the fake; only the real validator's path regex sees it
const validatorOnly = new StillCompositor({ fontFile: FONT });
const solid = (c) => encodePng(200, 200, () => c, { alpha: false });

class FakeSandboxCompositor {
  constructor() { this.id = 'fake.still.v1'; this.composeCalls = 0; this.processesSpawned = 0; }
  validate(args) { return validatorOnly.validate(args); }
  async compose({ background, storyboard, profile }) {
    this.validate({ background, storyboard, profile }); this.composeCalls += 1;
    const seed = parseInt(sha256({ storyboard, profile, bg: sha256(background) }).slice(0, 6), 16);
    return encodePng(16, 16, (x, y) => [(seed >> 16) & 255, ((seed >> 8) + x * 7) & 255, (seed + y * 5) & 255, 255], { alpha: false });
  }
}

function slidesFor(texts) { return texts.map((t, i) => ({ background: solid([40 + i * 30, 90, 160 - i * 20, 255]), storyboard: { texts: [{ text: t }] } })); }

function createCreativeWorld({ now }) {
  const compositor = new FakeSandboxCompositor();
  const carousel = new CarouselAssembler({ compositor, now });
  // The claims policy is derived from the founder's REAL Brand Brain record (approved/prohibited claims), so approved facts pass and anything else is refused.
  const assemblerFor = (brandBrain) => new CarouselAssembler({ compositor, brandBrain, now });
  return { compositor, carousel, assemblerFor, verifyCarousel, slidesFor, StillCompositor, FONT, treatment: syntheticTreatment, treatmentToDna };
}
module.exports = { createCreativeWorld, FakeSandboxCompositor, slidesFor };
