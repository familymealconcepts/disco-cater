'use client'
import { useRef, useState } from 'react'
import { upload } from '@vercel/blob/client'
import {
  ATTACHMENT_ACCEPT, ATTACHMENT_MAX_BYTES, ATTACHMENT_PREFIX, ATTACHMENT_TYPES, CONTACT_GA_EVENT, HONEYPOT_FIELD,
  validateContact, type ContactSource,
} from '../../../lib/contact/form'
import { BRAND } from '../_marketing/brand'

type Fields = { firstName: string; lastName: string; email: string; zip: string; restaurantName: string; message: string }
const EMPTY: Fields = { firstName: '', lastName: '', email: '', zip: '', restaurantName: '', message: '' }

const label: React.CSSProperties = { fontSize: 14, fontWeight: 700, color: BRAND.dark }
const input: React.CSSProperties = { width: '100%', height: 48, padding: '0 14px', border: '1px solid #B9B1C2', borderRadius: 8, font: 'inherit', fontSize: 16, color: BRAND.dark, background: '#fff' }
const errText: React.CSSProperties = { margin: 0, fontSize: 14, color: '#B3261E' }

export default function ContactForm({ source }: { source: ContactSource }) {
  const startedAt = useRef(Date.now())
  const fileRef = useRef<HTMLInputElement>(null)
  const [f, setF] = useState<Fields>(EMPTY)
  const [hp, setHp] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle')

  const set = (k: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value })

  function pickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const next = e.target.files?.[0] ?? null
    const { file: _drop, ...rest } = errors
    void _drop
    if (next && !ATTACHMENT_TYPES[next.type]) { setErrors({ ...rest, file: 'Attach a PDF, image, Word or Excel file.' }); setFile(null); e.target.value = ''; return }
    if (next && next.size > ATTACHMENT_MAX_BYTES) { setErrors({ ...rest, file: 'That file is over 10 MB.' }); setFile(null); e.target.value = ''; return }
    setErrors(rest); setFile(next)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setFormError('')
    const v = validateContact({ ...f, kind: 'contact', source })
    if (Object.keys(v.errors).length) {
      setErrors(v.errors)
      const first = ['firstName', 'lastName', 'email', 'zip', 'message'].find(k => v.errors[k])
      document.getElementById(`cf-${first}`)?.focus()
      return
    }
    setErrors({}); setState('sending')
    try {
      let attachment: { url: string; name: string } | null = null
      if (file) {
        const safe = file.name.replace(/[^A-Za-z0-9._-]+/g, '-').slice(-80) || 'attachment'
        const blob = await upload(`${ATTACHMENT_PREFIX}${safe}`, file, { access: 'public', handleUploadUrl: '/api/contact/upload', contentType: file.type })
        attachment = { url: blob.url, name: file.name }
      }
      const res = await fetch('/api/contact', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...f, kind: 'contact', source, attachment, startedAt: startedAt.current, [HONEYPOT_FIELD]: hp }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (j.fields) setErrors(j.fields)
        setFormError(j.error || 'Your message could not be sent. Please try again.')
        setState('idle'); return
      }
      setState('done')
      ;(window as unknown as { gtag?: (...a: unknown[]) => void }).gtag?.('event', CONTACT_GA_EVENT, { source })
    } catch (err) {
      setFormError(err instanceof Error && /too many/i.test(err.message) ? err.message : 'Your message could not be sent. Please try again, or email concierge@discocater.com.')
      setState('idle')
    }
  }

  if (state === 'done') {
    return (
      <div role="status" style={{ marginTop: 12, padding: '28px 24px', borderRadius: 12, background: BRAND.soft, border: `1px solid ${BRAND.line}` }}>
        <p style={{ margin: 0, fontSize: 22, fontWeight: 700, color: BRAND.dark }}>Thank you!</p>
        <p style={{ margin: '8px 0 0' }}>Your message has been sent to our team.</p>
      </div>
    )
  }

  const field = (k: keyof Fields, text: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, required = true) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 260px', minWidth: 0 }}>
      <label htmlFor={`cf-${k}`} style={label}>{text}{required ? '' : <span style={{ fontWeight: 500, color: BRAND.muted }}> (optional)</span>}</label>
      <input id={`cf-${k}`} name={k} value={f[k]} onChange={set(k)} required={required} aria-required={required}
        aria-invalid={!!errors[k]} aria-describedby={errors[k] ? `cf-${k}-err` : undefined} style={{ ...input, borderColor: errors[k] ? '#B3261E' : '#B9B1C2' }} {...props} />
      {errors[k] && <p id={`cf-${k}-err`} style={errText}>{errors[k]}</p>}
    </div>
  )

  return (
    <form onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 18, marginTop: 12 }}>
      <p style={{ margin: 0, fontSize: 14 }}>All fields are required unless marked optional.</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18 }}>
        {field('firstName', 'First name', { autoComplete: 'given-name' })}
        {field('lastName', 'Last name', { autoComplete: 'family-name' })}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18 }}>
        {field('email', 'Email', { type: 'email', autoComplete: 'email' })}
        {field('zip', 'ZIP code', { inputMode: 'numeric', autoComplete: 'postal-code', maxLength: 10 })}
      </div>
      <div style={{ display: 'flex' }}>{field('restaurantName', 'Restaurant name', { autoComplete: 'organization' }, false)}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label htmlFor="cf-message" style={label}>Message</label>
        <textarea id="cf-message" name="message" value={f.message} onChange={set('message')} required aria-required rows={6}
          aria-invalid={!!errors.message} aria-describedby={errors.message ? 'cf-message-err' : undefined}
          style={{ ...input, height: 'auto', padding: '12px 14px', resize: 'vertical', borderColor: errors.message ? '#B3261E' : '#B9B1C2' }} />
        {errors.message && <p id="cf-message-err" style={errText}>{errors.message}</p>}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label htmlFor="cf-file" style={label}>Attachment <span style={{ fontWeight: 500, color: BRAND.muted }}>(optional)</span></label>
        <input id="cf-file" ref={fileRef} type="file" accept={ATTACHMENT_ACCEPT} onChange={pickFile}
          aria-describedby={errors.file ? 'cf-file-hint cf-file-err' : 'cf-file-hint'} style={{ fontSize: 15 }} />
        <p id="cf-file-hint" style={{ margin: 0, fontSize: 14, color: BRAND.muted }}>One file: PDF, image, Word or Excel, up to 10 MB.</p>
        {errors.file && <p id="cf-file-err" style={errText}>{errors.file}</p>}
      </div>
      <div aria-hidden="true" style={{ position: 'absolute', left: -10000, width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor="cf-hp">Leave this empty</label>
        <input id="cf-hp" tabIndex={-1} autoComplete="off" value={hp} onChange={e => setHp(e.target.value)} />
      </div>
      {formError && <p role="alert" style={{ ...errText, fontSize: 15 }}>{formError}</p>}
      <div>
        <button type="submit" className="mk-btn" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Send message'}</button>
      </div>
    </form>
  )
}
