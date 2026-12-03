'use strict';
// Test-only: a synthetic stamper standing in for server composition code, so fixtures that simulate an approved internal ingest path can still build assets.
const { createInternalReleaseStamper } = require('../../src/reference-lifecycle/releasePaths');
const stamper = createInternalReleaseStamper({ verifiers: { platform_reference_ingest: async () => true } });
// Wraps repo.create so an asset carrying internal_release_path is routed through the stamper (like a server-side ingest would).
function autoStamp(repo) {
  const orig = repo.create.bind(repo);
  repo.create = async (asset) => (asset && asset.internal_release_path !== undefined ? orig(await stamper.stamp({ asset, path: asset.internal_release_path, evidence: { synthetic: true } })) : orig(asset));
  return repo;
}
module.exports = { autoStamp, stamper };
