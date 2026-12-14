import type { Metadata } from 'next'
import Link from 'next/link'
import SimplePage from '../_marketing/SimplePage'

export const metadata: Metadata = {
  title: 'About Us — Disco Cater',
  description: 'Disco Cater is a restaurant-first catering app that combines modern tech with concierge style support, and the easiest way for customers to find and order great catering.',
  alternates: { canonical: 'https://www.discocater.com/about' },
}

export default function AboutPage() {
  return (
    <SimplePage eyebrow="About us" title="Catering from the best restaurants.">
      <p><strong>For Customers:</strong> Disco Cater is the easiest way to find and order great catering. Browse premium restaurants in your area, get instant recommendations from Disco AI, and order event-specific menus — with a concierge team on hand for anything bigger.</p>
      <p><strong>For Restaurants:</strong> Disco Cater is a restaurant-first catering app that combines modern tech with concierge style support. Our tools are built to drive more predictable, recurring and high-margin sales to your business without stealing all the margin like some competitors.</p>
      <p style={{ marginTop: 28, display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        <Link href="/for-restaurants" className="mk-btn">For restaurants</Link>
        <Link href="/contact" className="mk-btn-outline">Contact us</Link>
      </p>
    </SimplePage>
  )
}
