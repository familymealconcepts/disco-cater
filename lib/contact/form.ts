// The /contact form and the footer newsletter signup: what is accepted. PURE and
// client-safe, so the form and /api/contact validate with the same rules.

/** Where a submission came from. The form's hidden "source" field; anything else becomes 'contact'. */
export const CONTACT_SOURCES = ['for-restaurants', 'careers', 'contact', 'footer'] as const
export type ContactSource = (typeof CONTACT_SOURCES)[number]
export function normalizeSource(v: unknown): ContactSource {
  return (CONTACT_SOURCES as readonly string[]).includes(String(v)) ? (v as ContactSource) : 'contact'
}

/** One optional attachment: PDF, image, Word or Excel, up to 10 MB. */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024
export const ATTACHMENT_TYPES: Record<string, string> = {
  'application/pdf': 'PDF',
  'image/jpeg': 'image', 'image/png': 'image', 'image/gif': 'image', 'image/webp': 'image', 'image/heic': 'image', 'image/heif': 'image',
  'application/msword': 'Word', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'application/vnd.ms-excel': 'Excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel',
}
export const ATTACHMENT_ACCEPT = '.pdf,.jpg,.jpeg,.png,.gif,.webp,.heic,.heif,.doc,.docx,.xls,.xlsx'
/** Blob path prefix for contact attachments; /api/contact only accepts URLs under it. */
export const ATTACHMENT_PREFIX = 'contact-attachments/'

/** The form's honeypot field name: hidden from people, filled in by naive bots. */
export const HONEYPOT_FIELD = 'company_website'
/** A person takes longer than this to fill the form; a script usually doesn't. */
export const MIN_FILL_MS = 3000

export interface ContactInput {
  kind: 'contact' | 'newsletter'
  source: ContactSource
  firstName: string
  lastName: string
  email: string
  zip: string
  message: string
  restaurantName: string
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const ZIP_RE = /^\d{5}(-\d{4})?$/
const clip = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n)

/** Field-level errors keyed by field name; empty when the input is valid. */
export function validateContact(raw: Record<string, unknown>): { input: ContactInput; errors: Record<string, string> } {
  const kind = raw.kind === 'newsletter' ? 'newsletter' : 'contact'
  const input: ContactInput = {
    kind,
    source: normalizeSource(raw.source),
    firstName: clip(raw.firstName, 100),
    lastName: clip(raw.lastName, 100),
    email: clip(raw.email, 254).toLowerCase(),
    zip: clip(raw.zip, 10),
    message: clip(raw.message, 5000),
    restaurantName: clip(raw.restaurantName, 200),
  }
  const errors: Record<string, string> = {}
  if (!EMAIL_RE.test(input.email)) errors.email = 'Enter a valid email address.'
  if (kind === 'contact') {
    if (!input.firstName) errors.firstName = 'Enter your first name.'
    if (!input.lastName) errors.lastName = 'Enter your last name.'
    if (!ZIP_RE.test(input.zip)) errors.zip = 'Enter a 5-digit ZIP code.'
    if (!input.message) errors.message = 'Enter a message.'
  }
  return { input, errors }
}

/** GA4 event fired on a successful submit (window.gtag). */
export const CONTACT_GA_EVENT = 'contact_form_submitted'
export const NEWSLETTER_GA_EVENT = 'newsletter_signup'
