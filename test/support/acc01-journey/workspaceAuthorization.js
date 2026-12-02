'use strict';
// Test support (lane H): an AuthorizationRepository that derives tenants, memberships, projects and brands from the in-memory customer
// workspace repository, so a workspace created by the REAL bootstrap route is immediately authorisable by the REAL authorization service.
// Read-only view over production in-memory state; nothing here grants anything the workspace repository does not hold.
const { AuthorizationRepository } = require('../../../src/authorization/repository');

class WorkspaceBackedAuthorizationRepository extends AuthorizationRepository {
  constructor(workspaceRepository) { super(); this.workspaces = workspaceRepository; }
  *rows() { for (const [authUserId, list] of this.workspaces.workspaces) for (const w of list) yield [authUserId, w]; }
  getCustomerProfileByAuthUserId(authUserId) { return (this.workspaces.workspaces.get(authUserId) || []).length ? { auth_user_id: authUserId } : null; }
  getTenantById(tenantId) { for (const [, w] of this.rows()) if (w.tenant_id === tenantId) return { tenant_id: tenantId, name: w.tenant_name }; return null; }
  getTenantMembership(tenantId, authUserId) { const w = (this.workspaces.workspaces.get(authUserId) || []).find((x) => x.tenant_id === tenantId); return w ? { tenant_id: tenantId, auth_user_id: authUserId, role: w.membership_role } : null; }
  getProjectById(projectId) { for (const [, w] of this.rows()) if (w.project_id === projectId) return { project_id: projectId, tenant_id: w.tenant_id, name: w.project_name }; return null; }
  getBrandByProjectAndBrand(projectId, brandId) { for (const [, w] of this.rows()) if (w.project_id === projectId && w.brand_id === brandId) return { brand_id: brandId, project_id: projectId, name: w.brand_name, status: w.brand_status }; return null; }
}
module.exports = { WorkspaceBackedAuthorizationRepository };
