// /for-restaurants copy and photos. Fee figures come from the constants checkout charges
// with (lib/pricing/native-order-defaults.ts), so this page cannot drift from them.
import {
  DEFAULT_LEAD_GEN_ONE_PCT, DEFAULT_LEAD_GEN_TWO_PCT, CONVENIENCE_FEE_PCT, CARD_PROCESSING_PCT, CARD_PROCESSING_FLAT,
} from '../../../lib/pricing/native-order-defaults'

const pct = (n: number) => `${n}%`
const usd = (n: number) => `$${n.toFixed(2)}`

/** Photos live in public/images/for-restaurants/, resized and compressed (max 1600px wide). */
const img = (f: string) => `/images/for-restaurants/${f}`

// Hero: Purslan. Decorative behind the headline (empty alt). FAQ: Strange Delight.
export const HERO_IMAGE = { src: img('hero.jpg'), alt: '' }
export const FAQ_IMAGE = { src: img('faq.jpg'), alt: 'A shared table with a seafood platter, fried bites and sandwiches from Strange Delight' }

export const WHY = [
  {
    img: img('isle-of-us.jpg'), alt: 'Isle of Us catering trays with salads, grilled meats and sides',
    big: `0% · ${pct(DEFAULT_LEAD_GEN_TWO_PCT)} · ${pct(DEFAULT_LEAD_GEN_ONE_PCT)}`,
    title: 'Simple, low fees',
    body: `0% on your own first-party orders, ${pct(DEFAULT_LEAD_GEN_TWO_PCT)} on repeat marketplace customers, ${pct(DEFAULT_LEAD_GEN_ONE_PCT)} on a new customer’s first marketplace order.`,
  },
  {
    img: img('alta-calidad.jpg'), alt: 'Alta Calidad tacos, guacamole, chips and salsas laid out for a group',
    big: '$600+', title: 'Customers who order big',
    body: 'Get found by offices and hosts planning catering, through search and Disco AI recommendations.',
  },
  {
    img: img('gertie.jpg'), alt: 'Stacks of halved sandwiches from Gertie',
    big: '1', title: 'Platform built for catering',
    body: 'Menus, lead times, minimums, scheduling and delivery, all designed for large orders.',
  },
]

export const RESTAURANT_TILES: { name: string; img: string }[] = [
  { name: 'Katz’s Deli', img: img('katzs-deli.jpg') },
  { name: 'Two Hands', img: img('two-hands.jpg') },
  { name: 'Son Del North', img: img('son-del-north.jpg') },
  { name: 'Brown Bag Sandwich Co.', img: img('brown-bag-sandwich-co.jpg') },
  { name: 'Black Seed Bagels', img: img('black-seed-bagels.jpg') },
  { name: 'Mile End Delicatessen', img: img('mile-end-delicatessen.jpg') },
  { name: 'Veselka', img: img('veselka.jpg') },
  { name: 'See No Evil Pizza', img: img('see-no-evil-pizza.jpg') },
  { name: 'Fish Cheeks', img: img('fish-cheeks.jpg') },
  { name: 'Thea Bakery', img: img('thea-bakery.jpg') },
  { name: 'Rokstar Chicken', img: img('rokstar-chicken.jpg') },
  { name: 'Miss Ada', img: img('miss-ada.jpg') },
  { name: 'Rosemary’s', img: img('rosemarys.jpg') },
]

/** "On your terms": the six value props, in Peter's order and wording (Dec 12). */
export const VALUE_PROPS = [
  { n: '1', title: 'Complete Control', body: 'Own your customer data. Customize pricing, lead times, promo codes, and delivery — all on your terms.' },
  { n: '2', title: 'Best-in-Class Delivery', body: 'Use your own drivers or tap into our catering-specific delivery integrations for seamless fulfillment.' },
  { n: '3', title: 'Multi-Menu Tech', body: 'Separate menus for office, holiday, and event catering — deep customizations.' },
  { n: '4', title: 'Lower Pricing', body: 'Our commission rates are lower than every major competitor. Keep more of what you earn.' },
  { n: '5', title: 'No Risk', body: 'No upfront cost. No monthly fees. Go live in minutes, not weeks.' },
  { n: '6', title: 'More Catering Orders', body: 'Simple enough!' },
]

export const STEPS = [
  { n: '1', title: 'Get in touch', body: 'Tell us about your restaurant and we’ll get you set up.' },
  { n: '2', title: 'Set up with our team', body: 'We build your menu for you. Just approve your order settings and connect our payment processor (about 10 minutes).' },
  { n: '3', title: 'Start taking orders', body: 'Go live on Disco and manage every order from your partner dashboard.' },
]

export const FAQS: { q: string; a: string; link?: { href: string; label: string } }[] = [
  { q: 'Who can join Disco?', a: 'Any restaurant is welcome to join Disco and use our platform to manage your catering operation and our marketplace to bring more customers to your ordering page. We tag select partners as Premium catering options.' },
  {
    q: 'What does it cost?',
    a: `No upfront cost and no monthly fees. 0% on orders from your own website and links. On marketplace orders Disco sends you: ${pct(DEFAULT_LEAD_GEN_ONE_PCT)} on a new customer’s first order at your location, ${pct(DEFAULT_LEAD_GEN_TWO_PCT)} on that customer’s later orders. Standard card processing (${pct(CARD_PROCESSING_PCT)} + ${usd(CARD_PROCESSING_FLAT)}) applies. Customers pay a ${pct(CONVENIENCE_FEE_PCT)} convenience fee.`,
    link: { href: '/merchant-order-form', label: 'See the full Merchant Order Form' },
  },
  { q: 'Do you handle delivery?', a: 'Delivery is up to you. Use your own drivers or tap into our catering-specific delivery integrations.' },
  { q: 'How and when do I get paid?', a: 'We send weekly payouts through our payment processor.' },
  { q: 'Can I control my lead times and minimums?', a: 'Yes. You set your own advance notice, order minimums and menus, and can edit orders after they’re placed.' },
]
