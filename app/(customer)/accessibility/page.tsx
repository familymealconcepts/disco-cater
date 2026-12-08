import type { Metadata } from 'next'
import SimplePage from '../_marketing/SimplePage'

export const metadata: Metadata = {
  title: 'Accessibility — Disco Cater',
  description: 'Disco Cater wants its site to be usable by everyone. If you have trouble using the site, contact concierge@discocater.com for help.',
  alternates: { canonical: 'https://www.discocater.com/accessibility' },
}

export default function AccessibilityPage() {
  return (
    <SimplePage eyebrow="Accessibility" title="Accessibility statement.">
      <p>Disco Cater wants everyone to be able to use our website, including people who use assistive technology.</p>
      <p>We are working to improve the accessibility of the site, and we review and update it as we go.</p>
      <p>If you have trouble using any part of the site, or need help placing an order, email <a href="mailto:concierge@discocater.com" className="mk-link">concierge@discocater.com</a> and our team will help you.</p>
    </SimplePage>
  )
}
