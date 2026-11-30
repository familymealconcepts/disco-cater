// Test stand-in for the portal and Super Admin sign-in modules. Every answer comes from
// globalThis.__auth, which a test sets per scenario. Used by scripts/tests/ad-tracking-routes.test.ts.
type Auth = { ctx: Record<string, unknown> | null; allowed: string[]; superAdmin?: boolean; systemAdmin?: boolean; admin: boolean }
const a = () => (globalThis as unknown as { __auth: Auth }).__auth
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export async function getRestaurantAuthContext() { return a().ctx }
export async function resolveDiscoScopeRef() { return a().allowed[0] || '' }
export async function getRestaurantRef() { return a().allowed[0] || '' }
export async function resolveWriteScope() {
  const s = a(); if (!s.ctx) return null
  return { role: s.superAdmin ? 'SUPER_ADMIN' : s.systemAdmin ? 'SYSTEM_ADMIN' : 'ADMIN', isSuperAdmin: !!s.superAdmin, isSystemAdmin: !!s.systemAdmin, ownRef: s.allowed[0] || '', allowedRefs: s.allowed, email: 'owner@restaurant.test' }
}
export function isRefAllowed(scope: { isSuperAdmin: boolean; allowedRefs: string[] }, ref: string) {
  if (!ref || !UUID_RE.test(ref)) return false
  return scope.isSuperAdmin || scope.allowedRefs.includes(ref)
}
export async function requireWritableRestaurantRef(claimed: unknown) {
  const ref = typeof claimed === 'string' ? claimed.trim() : ''
  if (!ref) return { ok: false, status: 400, error: 'restaurant_reference is required' }
  if (!a().ctx) return { ok: false, status: 401, error: 'Not authenticated' }
  if (!a().allowed.includes(ref)) return { ok: false, status: 403, error: 'You do not have access to that restaurant' }
  return { ok: true, ref }
}
export async function getAdminAuthHeader() { if (!a().admin) throw new Error('no admin'); return { Authorization: 'x' } }
export async function getAdminEmail() { return a().admin ? 'admin@discocater.test' : null }
