// A shared email domain is never a shared business (Peter, 2026-12-02). westhilldeli@gmail.com, a
// FamilyMeal System Admin with no Disco grants, was listed every restaurant with a gmail.com login
// (90) by getDiscoGroupAccounts' email-domain fallback, and promote-system-admin promoted every
// account on the primary's domain. Source pins: neither may group by email domain again.
import { readFileSync } from 'fs'
let failures = 0
const check = (name: string, ok: boolean) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); if (!ok) failures++ }
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const auth = strip(readFileSync('lib/disco-restaurant-auth.ts', 'utf8'))
const promote = strip(readFileSync('app/api/admin/restaurants/[ref]/promote-system-admin/route.ts', 'utf8'))
const DOMAIN = /SPLIT_PART\(\s*email\s*,\s*'@'\s*,\s*2\s*\)/i
check('getDiscoGroupAccounts never groups by email domain', !DOMAIN.test(auth))
check('discoEmailDomain helper is gone', !/discoEmailDomain/.test(auth) && !/discoEmailDomain/.test(promote))
check('promote-system-admin never promotes by email domain', !DOMAIN.test(promote))
const fn = auth.slice(auth.indexOf('export async function getDiscoGroupAccounts'), auth.indexOf('export async function discoGroupRefs'))
check('no-grant, no-business-name fallback is the account\'s own row', /WHERE lower\(email\) = lower\(\$\{e\}\) AND archived_at IS NULL/.test(fn))
console.log(failures ? `FAILED ${failures}` : 'ALL PASS'); if (failures) process.exit(1)
