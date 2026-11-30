// Redirects the sign-in modules to scripts/tests/stubs/auth-stub.ts (and lib/db to the db stub).
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
const authStub = pathToFileURL(path.resolve('scripts/tests/stubs/auth-stub.ts')).href
const dbStub = pathToFileURL(path.resolve('scripts/tests/stubs/db-stub.ts')).href
const AUTH = /\/lib\/(restaurant-auth-context|restaurant-write-scope|restaurant-auth|admin-auth)(\.ts)?$/
registerHooks({
  resolve(specifier, context, next) {
    const r = next(specifier, context)
    const p = new URL(r.url).pathname
    if (AUTH.test(p)) return { ...r, url: authStub }
    if (/\/lib\/db(\.ts)?$/.test(p)) return { ...r, url: dbStub }
    return r
  },
})
