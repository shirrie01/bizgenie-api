const assert = require('node:assert/strict'); const { describe, it } = require('node:test');
const { composeAssurance } = require('../src/assurance/composition');
const { MIB } = require('../src/reference-lifecycle/config');
const repo = { insert: async (r) => r, listByRevision: async () => [] };
describe('ACC-02 assurance composition fails closed and enables nothing by default', () => {
  it('default environment: everything disabled or closed, no component handed out, retention deletion disabled, 32 MiB operational upload ceiling', () => {
    const a = composeAssurance({ env: {}, deps: {} });
    assert.equal(a.components.qualityService, null); assert.equal(a.components.audioLicenceResolver, null); assert.equal(a.components.internalReleaseStamper, null); assert.equal(a.components.evaluatorRoster, null);
    assert.equal(a.status.quality.state, 'disabled'); assert.equal(a.status.roster.state, 'closed'); assert.equal(a.status.audio_licence.state, 'closed'); assert.equal(a.status.reference.internal_release_stamper.state, 'closed');
    assert.equal(a.status.reference.retention_deletion.state, 'disabled'); assert.equal(a.status.reference.upload.operational_max_bytes, 32 * MIB); assert.equal(a.status.reference.upload.configured_cap_operational, false); assert.equal(a.status.c5_release_flag_untouched, true);
  });
  it('the shipped roster is empty and unapproved, so the roster is closed even with a gate flag set', () => {
    const a = composeAssurance({ env: { CREATIVE_QUALITY_GATE_ENABLED: 'true' }, deps: { qualityRepository: repo } });
    assert.equal(a.components.qualityService, null); assert.equal(a.status.quality.state, 'closed'); assert.match(a.status.roster.reason, /^ROSTER_/);
    assert.throws(() => composeAssurance({ env: { CREATIVE_QUALITY_GATE_ENABLED: 'true' }, deps: { qualityRepository: repo }, strict: true }), /ASSURANCE_COMPOSITION_CLOSED/);
  });
  it('an enabled gate without policy pin, key or TTL stays closed with a reason code (no default TTL, no default key)', () => {
    const roster = { trusts: () => true, version: 'v', digest: 'd' };
    const a = composeAssurance({ env: { CREATIVE_QUALITY_GATE_ENABLED: 'true' }, deps: { qualityRepository: repo, rosterLoader: () => roster } });
    assert.equal(a.components.qualityService, null); assert.equal(a.status.quality.state, 'closed'); assert.match(a.status.quality.reason, /POLICY|KEY|TTL/);
  });
  it('a configured oversize upload cap is reported as not operational; retention deletion flag is ignored', () => {
    const a = composeAssurance({ env: { REFERENCE_UPLOAD_MAX_BYTES: String(250 * MIB), RETENTION_DELETION_ENABLED: 'true' }, deps: {} });
    assert.equal(a.status.reference.upload.configured_cap_bytes, 250 * MIB); assert.equal(a.status.reference.upload.operational_max_bytes, 32 * MIB);
    assert.equal(a.status.reference.retention_deletion.state, 'disabled'); assert.equal(a.status.reference.retention_deletion.flag_in_env_ignored, true);
    const bad = composeAssurance({ env: { REFERENCE_UPLOAD_MAX_BYTES: 'abc' }, deps: {} }); assert.equal(bad.status.reference.config.state, 'closed'); assert.equal(bad.status.reference.upload.operational_max_bytes, 32 * MIB);
  });
  it('audio licences open only with a stored-metadata loader; a fixture or missing loader never opens', async () => {
    assert.equal(composeAssurance({ env: {}, deps: { audioLicenceStore: {} } }).status.audio_licence.state, 'closed');
    const a = composeAssurance({ env: { NODE_ENV: 'production' }, deps: { audioLicenceStore: { load: async () => null } } });
    assert.equal(a.status.audio_licence.state, 'open'); assert.equal(a.status.audio_licence.fixtures_allowed, false); assert.equal(typeof a.components.audioLicenceResolver, 'function');
  });
  it('the internal release stamper exists only with host verifiers for approved paths; an unapproved path stays closed', async () => {
    assert.equal(composeAssurance({ env: {}, deps: { releaseVerifiers: { not_approved: async () => true } } }).status.reference.internal_release_stamper.state, 'closed');
    const a = composeAssurance({ env: {}, deps: { releaseVerifiers: { platform_reference_ingest: async () => true } } });
    assert.equal(a.status.reference.internal_release_stamper.state, 'open');
    const denied = composeAssurance({ env: {}, deps: { releaseVerifiers: { platform_reference_ingest: async () => false } } });
    await assert.rejects(() => denied.components.internalReleaseStamper.stamp({ asset: { source_kind: 'reference', tenant_id: 't' }, path: 'platform_reference_ingest', evidence: {} }), /PROVENANCE_UNVERIFIABLE/);
  });
  it('status carries reason codes only (no secrets, keys or messages) and the result is frozen', () => {
    const a = composeAssurance({ env: { CREATIVE_QUALITY_GATE_ENABLED: 'true', CREATIVE_QUALITY_EVIDENCE_KEY: 'super-secret-key-material-0123456789abcdef' }, deps: { qualityRepository: repo } });
    assert.ok(!JSON.stringify(a.status).includes('super-secret')); assert.ok(Object.isFrozen(a)); assert.ok(Object.isFrozen(a.status));
  });
});
