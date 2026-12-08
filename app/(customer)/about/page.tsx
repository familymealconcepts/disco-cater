import type { Metadata } from 'next'
import Link from 'next/link'
import SimplePage from '../_marketing/SimplePage'

export const metadata: Metadata = {
  title: 'About Us — Disco Cater',
  description: 'Disco Cater is a catering platform and marketplace operated by FamilyMeal Concepts Inc., connecting restaurants with offices and hosts.',
  alternates: { canonical: 'https://www.discocater.com/about' },
}

export default function AboutPage() {
  return (
    <SimplePage eyebrow="About us" title="Catering from the best restaurants.">
      <p>Disco Cater is a catering platform and marketplace operated by FamilyMeal Concepts Inc. We give restaurants the tools to run their catering business — menus, orders, payments and customers in one place — and connect them with offices and hosts looking for great catering. Customers get easy online ordering from restaurants they love, with a concierge team to help with bigger events.</p>
      <p style={{ marginTop: 28, display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        <Link href="/for-restaurants" className="mk-btn">For restaurants</Link>
        <Link href="/contact" className="mk-btn-outline">Contact us</Link>
      </p>
    </SimplePage>
  )
}
