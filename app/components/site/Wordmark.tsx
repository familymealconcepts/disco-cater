import { LOGO_GRADIENT } from './theme'

// The Disco Cater wordmark, exactly as the site header draws it: gradient "disco",
// grey " cater", DM Sans 700. Only the size varies by placement.
export default function Wordmark({ size = 15 }: { size?: number }) {
  return (
    <span className="dc-wordmark" style={{ fontSize: size, fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1, whiteSpace: 'nowrap' }}>
      <span style={{ background: LOGO_GRADIENT, WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', backgroundClip: 'text' }}>disco</span>
      <span style={{ color: '#727272' }}> cater</span>
    </span>
  )
}
