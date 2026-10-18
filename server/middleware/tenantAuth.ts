import type { NextFunction, Request, Response } from 'express'
import { assertPermission, resolveAuthorizationContext, type AuthorizationContext } from '../auth/authorization'

export interface TenantRequest extends Request {
  tenantContext?: {
    userId: string
    workspaceId: string
    roleId: string
    permissions: string[]
  }
}

function statusFor(message: string): number {
  if (message === 'Authentication required') return 401
  if (message === 'Workspace is required') return 400
  if (
    message.startsWith('Permission denied') ||
    message === 'Active workspace membership required' ||
    message === 'No active RBAC role is assigned to this workspace membership'
  ) return 403
  return 500
}

/**
 * Tenant isolation guard. The caller identity comes only from the authenticated request
 * (session cookie or signed token); a user id supplied in headers, query or body is never trusted.
 * The workspace id is client-supplied, so membership in that workspace is always re-verified here.
 */
export const requireWorkspaceAccess = (requiredPermission?: string) => {
  return async (req: TenantRequest, res: Response, next: NextFunction) => {
    try {
      const header = req.headers['x-workspace-id']
      const candidates = [Array.isArray(header) ? header[0] : header, req.query.workspaceId, req.body?.workspaceId]
      const workspaceId = candidates.find((value): value is string => typeof value === 'string' && value.trim() !== '')?.trim() ?? ''

      const context: AuthorizationContext = await resolveAuthorizationContext(req, workspaceId)
      if (requiredPermission) assertPermission(context, requiredPermission)

      req.tenantContext = { userId: context.userId, workspaceId: context.workspaceId, roleId: context.role.id, permissions: context.permissions }
      next()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Tenant authorization failed'
      const status = statusFor(message)
      if (status === 500) console.error('Tenant isolation check failed:', error)
      return res.status(status).json({
        ok: false,
        error: { code: status === 500 ? 'INTERNAL_SERVER_ERROR' : 'FORBIDDEN_WORKSPACE_ACCESS', message: status === 500 ? 'An error occurred during tenant authorization.' : message },
      })
    }
  }
}
