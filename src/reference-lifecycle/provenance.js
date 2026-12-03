'use strict';
// FD-06: deny provider release when provenance or rights cannot be verified. Pure decision plus an injected async verifier.
// A *generated* asset is verified against a generation-job record by an injected verifier:
//   verifier({ asset_id, tenant_id, project_id, generation_job_id, generation_id }) -> true only when a job record of the SAME tenant/project/job/generation exists.
// No verifier, a throwing verifier, or anything but `true` => denied (fail closed). Reference assets are decided by the C5/C4 guard, not here.
const { decideNoIntakeRelease, GENERATE_REFERENCE_RIGHTS } = require('../reference-studio/referenceGuard');
const { APPROVED_RELEASE_PATHS } = require('./releasePaths');

async function verifyGeneratedProvenance({ asset, verifier }) {
  if (!asset || asset.source_kind !== 'generated' || !asset.generation_job_id || !asset.generation_id) return { verified: false, reason: 'PROVENANCE_UNVERIFIABLE' };
  if (typeof verifier !== 'function') return { verified: false, reason: 'PROVENANCE_VERIFIER_ABSENT' };
  let ok = false;
  try { ok = (await verifier({ asset_id: asset.asset_id, tenant_id: asset.tenant_id, project_id: asset.project_id, generation_job_id: asset.generation_job_id, generation_id: asset.generation_id })) === true; } catch { ok = false; }
  return ok ? { verified: true, reason: null } : { verified: false, reason: 'PROVENANCE_UNVERIFIABLE' };
}
// Provider release for an asset that has NO intake row, with provenance verified. Same tenant required.
async function decideNoIntakeProviderRelease({ asset, requiredRight, tenantId, generationVerifier = null }) {
  const deny = (reason) => ({ allowed: false, reason });
  if (!asset || typeof tenantId !== 'string' || !tenantId || asset.tenant_id !== tenantId) return deny('CROSS_TENANT');
  if (!GENERATE_REFERENCE_RIGHTS.includes(requiredRight)) return decideNoIntakeRelease({ asset, requiredRight });
  if (asset.source_kind === 'generated') {
    const v = await verifyGeneratedProvenance({ asset, verifier: generationVerifier });
    return v.verified ? { allowed: true, reason: null } : deny(v.reason);
  }
  if (asset.source_kind === 'reference' && asset.internal_release_path !== undefined && asset.internal_release_path !== null) {
    if (!Object.hasOwn(APPROVED_RELEASE_PATHS, asset.internal_release_path)) return deny('RELEASE_PATH_UNAPPROVED');
    return decideNoIntakeRelease({ asset, requiredRight });
  }
  return deny('NO_INTAKE_ROW');
}
// Repository post-filter. Opt-in (a verifier is injected, or requireProvenance is set) so mounted behaviour is unchanged until composition enables it.
// When active, a PLATFORM-GENERATED asset requested for a generate right must verify against its generation job; absent verifier => denied.
async function provenanceGate({ asset, requiredRight, verifier = null, required = false }) {
  if (!verifier && required !== true) return true;
  if (!asset || asset.source_kind !== 'generated' || !GENERATE_REFERENCE_RIGHTS.includes(requiredRight)) return true;
  return (await verifyGeneratedProvenance({ asset, verifier })).verified;
}
module.exports = { verifyGeneratedProvenance, decideNoIntakeProviderRelease, provenanceGate };
