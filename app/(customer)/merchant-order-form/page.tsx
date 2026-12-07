import type { Metadata } from 'next'
import LegalShell from '../_legal/LegalShell'
import MerchantOrderFormView from '../../become-a-partner/MerchantOrderFormView'
import { MERCHANT_ORDER_FORM_VERSION, STANDARD_ORDER_FORM_RATES } from '../../../lib/legal/merchant-order-form'

export const metadata: Metadata = {
  title: 'Merchant Order Form — Disco Cater',
  description: 'The Disco Cater Merchant Order Form: services, fees and contract term for restaurant partners.',
  alternates: { canonical: 'https://www.discocater.com/merchant-order-form' },
}

// The current version of the form a new partner accepts during become-a-partner.
// What any specific merchant accepted is stored with their acceptance
// (disco_merchant_agreements), not read from this page.
export default function MerchantOrderFormPage() {
  return (
    <LegalShell title="Disco Cater Merchant Order Form" updated={`Version ${MERCHANT_ORDER_FORM_VERSION}`}>
      <MerchantOrderFormView rates={STANDARD_ORDER_FORM_RATES} showTitle={false} />
    </LegalShell>
  )
}
