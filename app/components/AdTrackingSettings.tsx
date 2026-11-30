'use client'

// "Ad tracking": a restaurant's own Google tag and Meta Pixel IDs (lib/ad-tracking.ts). One
// component for the portal's two Settings pages and Super Admin's restaurant edit. It loads and
// saves on its own (its own Save button), so it never touches the rest of either form's save.
//
// IDs only: the server refuses a pasted snippet, a Google Tag Manager container or a malformed ID,
// and shows the reason under the field. Nothing is saved unless every field passes.

import { useEffect, useState, type CSSProperties } from 'react'

const F = "'DM Sans', sans-serif"
const DARK = '#1A1028'
const BLUE = '#6B6EF9'
const RED = '#C62828'

type FieldErrors = Partial<Record<'googleTagIds' | 'googleConversionLabel' | 'metaPixelId', string>>
interface Location { reference: string; name: string }

export default function AdTrackingSettings({ adminRef, cardStyle, inputStyle }: {
  /** Super Admin: the restaurant being edited. Omitted in the portal (the signed-in location). */
  adminRef?: string
  cardStyle?: CSSProperties
  inputStyle?: CSSProperties
}) {
  const url = adminRef ? `/api/admin/restaurants/${adminRef}/ad-tracking` : '/api/restaurant/ad-tracking'
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [ref, setRef] = useState<string | null>(null)
  const [googleTagIds, setGoogleTagIds] = useState('')
  const [label, setLabel] = useState('')
  const [pixel, setPixel] = useState('')
  const [locations, setLocations] = useState<Location[]>([])
  const [applyAll, setApplyAll] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [showHelp, setShowHelp] = useState(false)

  useEffect(() => {
    let live = true
    fetch(url, { cache: 'no-store' })
      .then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d?.error || 'Could not load ad tracking.'); return d })
      .then(d => {
        if (!live) return
        setRef(d.restaurant_reference || null)
        setGoogleTagIds(d.googleTagIds || ''); setLabel(d.googleConversionLabel || ''); setPixel(d.metaPixelId || '')
        setLocations(Array.isArray(d.locations) ? d.locations : [])
        setLoaded(true)
      })
      .catch(e => { if (live) { setLoadError(e.message); setLoaded(true) } })
    return () => { live = false }
  }, [url])

  async function save() {
    setSaving(true); setErrors({}); setMessage(null)
    try {
      const res = await fetch(url, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          restaurant_reference: ref,
          googleTagIds, googleConversionLabel: label, metaPixelId: pixel,
          ...(applyAll && locations.length > 1 ? { applyTo: locations.map(l => l.reference) } : {}),
        }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) {
        setErrors(d?.fieldErrors || {})
        setMessage({ kind: 'error', text: d?.error || 'Nothing was saved.' })
        return
      }
      setGoogleTagIds(d.googleTagIds || ''); setLabel(d.googleConversionLabel || ''); setPixel(d.metaPixelId || '')
      setMessage({ kind: 'ok', text: d.locationsSaved > 1 ? `Saved for ${d.locationsSaved} locations.` : 'Saved.' })
    } catch {
      setMessage({ kind: 'error', text: 'Nothing was saved. Please try again.' })
    } finally {
      setSaving(false)
    }
  }

  const input: CSSProperties = { width: '100%', padding: '9px 12px', border: '1px solid #ddd', borderRadius: 8, fontSize: 13, fontFamily: F, boxSizing: 'border-box', ...inputStyle }
  const card: CSSProperties = cardStyle ?? { background: '#fff', borderRadius: 12, padding: '18px 20px', marginBottom: 14, border: '1px solid #ececf2' }
  const lbl: CSSProperties = { display: 'block', fontSize: 12, fontWeight: 700, color: '#555', margin: '12px 0 6px' }
  const err = (k: keyof FieldErrors) => errors[k] ? <p style={{ fontSize: 12, color: RED, margin: '6px 0 0' }}>{errors[k]}</p> : null

  return (
    <div style={card}>
      <div style={{ fontSize: 15, fontWeight: 700, color: DARK, marginBottom: 4 }}>Ad tracking</div>
      <div style={{ fontSize: 12, color: '#999', lineHeight: 1.5 }}>
        Count orders from your own Disco ordering link in your Google Ads, Google Analytics and Meta accounts. Enter IDs only, not code.
        Your tags load only on your own ordering link (/order/…), its checkout and order confirmation — never on the Disco Cater marketplace.
      </div>
      {!loaded ? <div style={{ fontSize: 13, color: '#aaa', marginTop: 12 }}>Loading…</div>
        : loadError ? <div style={{ fontSize: 13, color: RED, marginTop: 12 }}>{loadError}</div>
        : (
          <>
            <label style={lbl}>Google tag ID</label>
            <input value={googleTagIds} onChange={e => setGoogleTagIds(e.target.value)} placeholder="AW-123456789, G-ABC123DEF4" style={{ ...input, borderColor: errors.googleTagIds ? RED : '#ddd' }} autoComplete="off" spellCheck={false} />
            <div style={{ fontSize: 11, color: '#aaa', marginTop: 4 }}>Google Ads (AW-…) and/or Google Analytics 4 (G-…), separated by a comma. Google Tag Manager (GTM-…) isn&rsquo;t accepted.</div>
            {err('googleTagIds')}

            <label style={lbl}>Google Ads conversion label <span style={{ fontWeight: 400, color: '#aaa' }}>(optional)</span></label>
            <input value={label} onChange={e => setLabel(e.target.value)} placeholder="AbC-D_efG-h12345" style={{ ...input, borderColor: errors.googleConversionLabel ? RED : '#ddd' }} autoComplete="off" spellCheck={false} />
            <div style={{ fontSize: 11, color: '#aaa', marginTop: 4 }}>Needed to count purchases as a Google Ads conversion: the part after the slash in AW-123456789/<b>label</b>.</div>
            {err('googleConversionLabel')}

            <label style={lbl}>Meta Pixel ID <span style={{ fontWeight: 400, color: '#aaa' }}>(optional)</span></label>
            <input value={pixel} onChange={e => setPixel(e.target.value)} placeholder="123456789012345" inputMode="numeric" style={{ ...input, borderColor: errors.metaPixelId ? RED : '#ddd' }} autoComplete="off" spellCheck={false} />
            {err('metaPixelId')}

            <div style={{ fontSize: 12, color: '#777', marginTop: 12, lineHeight: 1.5 }}>
              Each completed order sends one purchase with its total, in USD, and its order number: a Google Ads conversion (when a label is set),
              a GA4 &ldquo;purchase&rdquo; and a Meta &ldquo;Purchase&rdquo;. No customer names, emails or phone numbers are sent.
            </div>

            <button type="button" onClick={() => setShowHelp(v => !v)} style={{ background: 'none', border: 'none', padding: 0, marginTop: 10, color: BLUE, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: F }}>
              {showHelp ? '▾' : '▸'} Running ads that land on your own website first?
            </button>
            {showHelp && (
              <div style={{ fontSize: 12, color: '#555', lineHeight: 1.6, background: '#F7F8FC', borderRadius: 8, padding: '10px 12px', marginTop: 8 }}>
                <p style={{ margin: '0 0 8px' }}>
                  Ads credit a purchase using the click ID added to the ad&rsquo;s link (gclid for Google, fbclid for Meta). If your ad sends people straight to your
                  Disco ordering link, nothing else is needed: the click ID arrives with them and is kept through checkout.
                </p>
                <p style={{ margin: '0 0 8px' }}>
                  If your ad lands on your own website and customers then click through to order, the click ID stays on your website unless you carry it across:
                </p>
                <ul style={{ margin: '0 0 0 18px', padding: 0 }}>
                  <li style={{ marginBottom: 6 }}><b>Google:</b> in your Google tag&rsquo;s settings, open &ldquo;Configure your domains&rdquo; and add <b>discocater.com</b> alongside your own domain. Google then adds the click to your &ldquo;Order&rdquo; links automatically.</li>
                  <li><b>Meta:</b> Meta has no automatic equivalent. Your website&rsquo;s &ldquo;Order&rdquo; link must pass the fbclid from your page&rsquo;s address on to your Disco ordering link (for example …/order/your-restaurant?fbclid=…). Your web developer can add this.</li>
                </ul>
              </div>
            )}

            {locations.length > 1 && (
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, color: DARK, marginTop: 14, cursor: 'pointer' }}>
                <input type="checkbox" checked={applyAll} onChange={e => setApplyAll(e.target.checked)} style={{ accentColor: BLUE, marginTop: 2 }} />
                <span>Apply to all {locations.length} locations
                  <span style={{ display: 'block', fontSize: 11, color: '#999', marginTop: 2 }}>{locations.map(l => l.name || l.reference.slice(0, 8)).join(', ')}</span>
                </span>
              </label>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 14, flexWrap: 'wrap' }}>
              <button type="button" onClick={save} disabled={saving} style={{ background: BLUE, color: '#fff', border: 'none', borderRadius: 8, padding: '9px 18px', fontSize: 13, fontWeight: 700, cursor: saving ? 'default' : 'pointer', fontFamily: F, opacity: saving ? 0.6 : 1 }}>
                {saving ? 'Saving…' : 'Save ad tracking'}
              </button>
              {message && <span style={{ fontSize: 12, color: message.kind === 'ok' ? '#2E7D32' : RED }}>{message.text}</span>}
            </div>
          </>
        )}
    </div>
  )
}
