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

export const TOOLS = [
  { icon: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4', title: 'Live order editing', body: 'Change the date or time, add or remove items, and swap selections after an order is placed.' },
  { icon: 'M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5M3 17.5l9 5 9-5', title: 'Bulk menu editor', body: 'Update prices, descriptions and serving sizes across every location in one pass.' },
  { icon: 'M3 12V4h8l10 10-8 8L3 12zM7.5 7.5h.01', title: 'Promo codes', body: 'Run flat or percentage discounts with caps, minimums, usage limits and first-time targeting.' },
  { icon: 'M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM20 20v-1.5a3.5 3.5 0 0 0-2.5-3.3M15.5 4.2a3.5 3.5 0 0 1 0 6.6', title: 'Customers tab', body: 'See every customer’s contact details in one place, and export them anytime.' },
  { icon: 'M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 9h4a1 1 0 0 1 1 1v11M2 21h20M8 8h3M8 12h3M8 16h3', title: 'Headcount and company at checkout', body: 'Know who you’re feeding and for which company before you start prep.' },
  { icon: 'M7 3v7a2 2 0 0 0 4 0V3M9 3v18M17 3c-1.7 1-3 3.2-3 6v4h3v8', title: 'Optional utensils', body: 'Customers opt in to utensils on eligible menus. Less waste, no guessing.' },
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
    a: `0% on orders from your own website and links. On marketplace orders Disco sends you: ${pct(DEFAULT_LEAD_GEN_ONE_PCT)} on a new customer’s first order at your location, ${pct(DEFAULT_LEAD_GEN_TWO_PCT)} on that customer’s later orders. Standard card processing (${pct(CARD_PROCESSING_PCT)} + ${usd(CARD_PROCESSING_FLAT)}) applies. Customers pay a ${pct(CONVENIENCE_FEE_PCT)} convenience fee.`,
    link: { href: '/merchant-order-form', label: 'See the full Merchant Order Form' },
  },
  { q: 'Do you handle delivery?', a: 'Delivery is up to you. You can use your own couriers or our best-in-class third-party delivery service.' },
  { q: 'How and when do I get paid?', a: 'We send weekly payouts through our payment processor.' },
  { q: 'Can I control my lead times and minimums?', a: 'Yes. You set your own advance notice, order minimums and menus, and can edit orders after they’re placed.' },
]
