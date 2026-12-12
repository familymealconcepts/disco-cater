// Customers page "Type": personal/consumer email domains → "Social"; everything
// else → "Corporate". One list, used by the page (display, FM-backed lists) and by
// the Disco customers API (server-side type filter and sort), so both agree.
// Mirrors the admin manage-customers heuristic.
export const PERSONAL_EMAIL_DOMAINS: readonly string[] = [
  'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'aol.com', 'icloud.com',
  'me.com', 'msn.com', 'live.com', 'mac.com', 'ymail.com', 'rocketmail.com',
  'googlemail.com', 'protonmail.com', 'proton.me', 'comcast.net', 'verizon.net',
  'att.net', 'sbcglobal.net', 'cox.net', 'charter.net', 'earthlink.net', 'optonline.net',
]
const PERSONAL = new Set(PERSONAL_EMAIL_DOMAINS)

export function customerType(email?: string | null): 'Corporate' | 'Social' {
  const d = (email || '').split('@')[1]?.toLowerCase().trim()
  return d && PERSONAL.has(d) ? 'Social' : 'Corporate'
}

export type CustomerSortKey = 'name' | 'email' | 'type' | 'orders' | 'lastOrder' | 'spend'
export const CUSTOMER_SORT_KEYS: readonly CustomerSortKey[] = ['name', 'email', 'type', 'orders', 'lastOrder', 'spend']
