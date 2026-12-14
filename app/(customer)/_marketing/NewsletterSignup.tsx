'use client'
import { useRef, useState } from 'react'
import { HONEYPOT_FIELD, NEWSLETTER_GA_EVENT } from '../../../lib/contact/form'
import { SITE } from '../../components/site/theme'

// Footer "Stay in the loop": sends the address to the same place as the contact form
// (Slack #website-leads + concierge@), labeled "Newsletter signup".
export default function NewsletterSignup() {
  const startedAt = useRef(Date.now())
  const [email, setEmail] = useState('')
  const [hp, setHp] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle')
  const [error, setError] = useState('')

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setState('sending'); setError('')
    try {
      const res = await fetch('/api/contact', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'newsletter', source: 'footer', email, startedAt: startedAt.current, [HONEYPOT_FIELD]: hp }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) { setState('error'); setError(j.fields?.email || j.error || 'Something went wrong. Please try again.'); return }
      setState('done')
      ;(window as unknown as { gtag?: (...a: unknown[]) => void }).gtag?.('event', NEWSLETTER_GA_EVENT, { source: 'footer' })
    } catch {
      setState('error'); setError('Something went wrong. Please try again.')
    }
  }

  if (state === 'done') return <p role="status" style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>Thanks, you’re on the list.</p>
  return (
    <form onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <label htmlFor="mk-news-email" className="mk-sr">Email address</label>
        <input id="mk-news-email" type="email" required autoComplete="email" placeholder="Email address" value={email}
          onChange={e => setEmail(e.target.value)} aria-invalid={state === 'error'} aria-describedby={state === 'error' ? 'mk-news-err' : undefined}
          style={{ flex: '1 1 180px', minWidth: 0, height: 46, padding: '0 18px', border: `1px solid ${SITE.line3}`, borderRadius: 999, font: 'inherit', fontSize: 15, color: SITE.ink, background: '#fff' }} />
        <div aria-hidden="true" style={{ position: 'absolute', left: -10000, width: 1, height: 1, overflow: 'hidden' }}>
          <label htmlFor="mk-news-hp">Leave this empty</label>
          <input id="mk-news-hp" tabIndex={-1} autoComplete="off" value={hp} onChange={e => setHp(e.target.value)} />
        </div>
        <button type="submit" className="ds-btn" disabled={state === 'sending'} style={{ height: 46, padding: '0 22px', fontSize: 15 }}>
          {state === 'sending' ? 'Signing up…' : 'Sign up'}
        </button>
      </div>
      {state === 'error' && <p id="mk-news-err" role="alert" style={{ margin: 0, fontSize: 14, color: '#B3261E' }}>{error}</p>}
    </form>
  )
}
