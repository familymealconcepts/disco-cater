'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useAuthContext } from '../context/AuthContext'
import { isAmexDemoUser, AmexBadge } from '../../lib/demo/amex-demo' // AMEX DEMO (temporary — see lib/demo/amex-demo.tsx)
// LOYALTY DEMO (temporary)
import { isLoyaltyDemoUser, TierChip, tierFor, DEMO_STATS, LoyaltyChrome } from '../../lib/demo/loyalty-demo'
import AuthModal from './AuthModal'
import UserMenu from './UserMenu'
import Wordmark from './site/Wordmark'
import { SITE } from './site/theme'

// The one site header (design boards, Dec 2026): centred wordmark; "For restaurants",
// Log in and Sign up on the right; a menu button on phones. The boards' Catering /
// Occasions / Cuisines nav row is hidden by decision, so there is no second row.
//
// `compact` keeps the header exactly 50px tall. The restaurant ordering page stacks
// its sticky date bar, category bar and order summary at offsets measured from a
// 50px header (RestaurantClient: top 50 / 68 / 106), so it renders compact.
const CSS = `
.gh { position: sticky; top: 0; z-index: 200; background: #fff; border-bottom: 1px solid ${SITE.line}; }
/* Short screens (200% zoom, landscape phones): the header scrolls away instead of pinning
   ~15% of the screen. The compact ordering-page header is left alone. */
@media (max-height: 480px) { .gh:not(.compact) { position: relative; } }
/* Desktop sizes are 80% of the Dec 2026 boards' (Peter: "reduce all elements by 20%",
   the feel of the page at 80% zoom). Phone sizes below are unchanged. */
.gh-row { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: 13px; padding: 11px 19px; }
.gh.compact .gh-row { height: 50px; padding-top: 0; padding-bottom: 0; box-sizing: border-box; }
.gh-left { display: flex; align-items: center; }
.gh-logo { justify-self: center; text-decoration: none; display: inline-flex; }
.gh-right { display: flex; gap: 8px; align-items: center; justify-content: flex-end; }
.gh-for { font-size: 11.2px; font-weight: 600; padding: 8px 6px; color: ${SITE.ink}; text-decoration: none; }
.gh-for:hover { color: ${SITE.accent}; }
.gh-login { font-size: 11.2px; padding: 7px 14px; }
.gh-signup { font-size: 11.2px; padding: 8px 14px; }
.gh-menu-btn { display: none; width: 44px; height: 44px; border: 0; background: transparent; color: ${SITE.ink}; align-items: center; justify-content: center; cursor: pointer; padding: 0; }
.gh-mobile-only { display: none; }
.gh-panel { position: absolute; top: 100%; left: 0; right: 0; background: #fff; border-bottom: 1px solid ${SITE.line}; box-shadow: 0 12px 28px rgba(30,26,29,0.10); z-index: 201; display: flex; flex-direction: column; }
.gh-panel-item { display: flex; justify-content: space-between; align-items: center; padding: 15px 20px; border-bottom: 1px solid ${SITE.line}; font-size: 17px; font-weight: 600; color: ${SITE.ink}; text-decoration: none; }
.gh-panel-btns { display: flex; gap: 10px; padding: 16px 20px 20px; }
.gh-panel-btns > * { flex: 1 1 0; height: 46px; font-size: 15px; }
@media (max-width: 768px) {
  .gh-row { grid-template-columns: 48px minmax(0, 1fr) auto; gap: 8px; padding: 8px 12px 8px 4px; }
  .gh.compact .gh-row { padding-top: 0; padding-bottom: 0; }
  .gh-menu-btn { display: inline-flex; }
  .gh-desktop-only { display: none !important; }
  .gh-mobile-only { display: inline-flex; }
  .gh-signup { padding: 10px 16px; font-weight: 700; }
}
`

function Chevron() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M6 3l5 5-5 5" /></svg>
}

// centerContent / rightLinks are accepted for compatibility with older call sites;
// no page passes them any more.
export default function GlobalHeader({ className, compact = false }: { centerContent?: React.ReactNode; rightLinks?: boolean; className?: string; compact?: boolean }) {
  const { user, isLoading, logout, openAuthModal, authModalOpen, authModalDefaultTab, closeAuthModal } = useAuthContext()
  const [mobileOpen, setMobileOpen] = useState(false)

  async function signOut() {
    await logout()
    // Stay on restaurant pages — the diner is in the middle of browsing/
    // ordering and a logout redirect would be jarring (also kills cart state).
    // Everywhere else, drop to the homepage as before.
    if (!window.location.pathname.startsWith('/restaurants/')) {
      window.location.href = '/'
    }
  }

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      {/* Skip link — the first focusable thing on the page. Visually hidden until it
          takes focus. Targets the page's <main id="main-content">. */}
      <a
        href="#main-content"
        style={{
          position: 'absolute', left: 8, top: -48, zIndex: 1000,
          background: SITE.ink, color: '#fff', padding: '10px 16px',
          borderRadius: 8, fontSize: 13, fontWeight: 600, textDecoration: 'none',
          transition: 'top 0.15s',
        }}
        onFocus={e => { e.currentTarget.style.top = '8px' }}
        onBlur={e => { e.currentTarget.style.top = '-48px' }}
      >
        Skip to main content
      </a>

      <header className={`gh${compact ? ' compact' : ''}${className ? ` ${className}` : ''}`}>
        <div className="gh-row">
          <div className="gh-left">
            <button type="button" className="gh-menu-btn" aria-label={mobileOpen ? 'Close menu' : 'Open menu'} aria-expanded={mobileOpen} onClick={() => setMobileOpen(o => !o)}>
              {mobileOpen
                ? <svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M5 5l12 12M17 5L5 17" /></svg>
                : <svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M3 6h16M3 11h16M3 16h16" /></svg>}
            </button>
          </div>

          <Link href="/" className="gh-logo" aria-label="Disco Cater home">
            <span className="gh-desktop-only" style={{ display: 'inline-flex' }}><Wordmark size={compact ? 21 : 27} /></span>
            <span className="gh-mobile-only"><Wordmark size={26} /></span>
          </Link>

          <div className="gh-right">
            <Link href="/for-restaurants" className="gh-for gh-desktop-only">For restaurants</Link>
            {!isLoading && (
              user ? (
                <>
                  {/* AMEX DEMO (temporary) — cosmetic badge for one test account only */}
                  {isAmexDemoUser(user.email) && <span className="gh-desktop-only"><AmexBadge /></span>}
                  {/* LOYALTY DEMO (temporary) */}
                  {isLoyaltyDemoUser(user.email) && (() => { const t = tierFor(DEMO_STATS.orders, DEMO_STATS.subtotal); return t ? <span className="gh-desktop-only"><TierChip tier={t} /></span> : null })()}
                  {/* LOYALTY CHROME EXPERIMENT (temporary) — one flag reverts it */}
                  <LoyaltyChrome email={user.email} />
                  <UserMenu />
                </>
              ) : (
                <>
                  <button type="button" className="ds-btn-outline gh-login gh-desktop-only" onClick={() => openAuthModal(undefined, 'login')}>Log in</button>
                  <button type="button" className="ds-btn gh-signup" onClick={() => openAuthModal(undefined, 'signup')}>Sign up</button>
                </>
              )
            )}
          </div>
        </div>

        {/* Phone menu, below the header row. */}
        {mobileOpen && (
          <>
            <div onClick={() => setMobileOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 199 }} />
            <nav className="gh-panel" aria-label="Primary">
              {!isLoading && user && (
                <>
                  <div style={{ padding: '16px 20px 6px', fontSize: 17, fontWeight: 700, color: SITE.ink }}>Hi, {user.firstName || 'there'}</div>
                  {/* AMEX DEMO (temporary) — cosmetic badge for one test account only */}
                  {isAmexDemoUser(user.email) && <div style={{ padding: '2px 20px 10px' }}><AmexBadge /></div>}
                  <Link href="/account/orders" className="gh-panel-item" onClick={() => setMobileOpen(false)}>My account<Chevron /></Link>
                </>
              )}
              <Link href="/for-restaurants" className="gh-panel-item" onClick={() => setMobileOpen(false)}>For restaurants<Chevron /></Link>
              {!isLoading && (user ? (
                <div className="gh-panel-btns">
                  <button type="button" className="ds-btn-outline" onClick={() => { setMobileOpen(false); signOut() }}>Sign out</button>
                </div>
              ) : (
                <div className="gh-panel-btns">
                  <button type="button" className="ds-btn-outline" onClick={() => { setMobileOpen(false); openAuthModal(undefined, 'login') }}>Log in</button>
                  <button type="button" className="ds-btn" onClick={() => { setMobileOpen(false); openAuthModal(undefined, 'signup') }}>Sign up</button>
                </div>
              ))}
            </nav>
          </>
        )}
      </header>

      <AuthModal
        isOpen={authModalOpen}
        onClose={closeAuthModal}
        defaultTab={authModalDefaultTab}
      />
    </>
  )
}
