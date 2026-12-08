import type { Metadata } from 'next'
import SimplePage from '../_marketing/SimplePage'
import ContactForm from './ContactForm'
import { normalizeSource } from '../../../lib/contact/form'

export const metadata: Metadata = {
  title: 'Contact — Disco Cater',
  description: 'Get in touch with Disco Cater: restaurants joining the platform, catering questions, careers and anything else.',
  alternates: { canonical: 'https://www.discocater.com/contact' },
}

export default async function ContactPage({ searchParams }: { searchParams: Promise<{ source?: string }> }) {
  const { source } = await searchParams
  const s = normalizeSource(source)
  return (
    <SimplePage eyebrow="Contact" title={s === 'careers' ? 'Work with us.' : 'Get in touch.'}>
      <p>{s === 'careers'
        ? 'Tell us a little about yourself and what you’d like to do, and attach a resume if you have one.'
        : 'Tell us about your restaurant or your catering question, and our team will get back to you.'}</p>
      <ContactForm source={s} />
    </SimplePage>
  )
}
