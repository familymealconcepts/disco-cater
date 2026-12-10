// Homepage content (design boards, Dec 2026). Every image and link on the homepage is
// set here, so swapping a photo is a one-line change.

/** Hero photo. To use another image, drop it in public/images/home/ and change `src`.
 *  `position` anchors the crop: the food sits in the lower part of this square photo. */
export const HERO_IMAGE = {
  src: '/images/home/hero-two-hands.jpg',
  alt: 'A pretzel-bun chicken sandwich, a salmon grain bowl, chilli fries and a cocktail on a table',
  position: '50% 80%',
  badge: 'Two Hands',
}

/** Background behind "Our premium partners are hand-picked". */
export const PARTNERS_BACKGROUND = {
  src: '/images/home/premium-partners.jpg',
  position: 'center 55%',
}

/** "Your favorites, now catering." Images are each restaurant's own, from Disco. */
export const FEATURED = [
  {
    name: 'Apollo Bagels',
    loc: 'Bagels • Multiple Locations',
    href: '/fullmap?search=Apollo%20Bagels',
    img: 'https://cdn.sanity.io/images/0j4eqnmw/production/fb622e68618b03fa086a3ff16d36cbc3c4462d79-931x932.jpg?w=800',
    alt: 'Bagels from Apollo Bagels',
  },
  {
    name: 'Two Hands',
    loc: 'Breakfast & Lunch • Multiple Locations',
    href: '/fullmap?search=Two%20Hands',
    img: 'https://xijhnu5bnpn3vu8c.public.blob.vercel-storage.com/fm-item-images/9323661055835b3b96d6063f17a7d3dd47b8d8615597df86fbd1ec52cbbb6e89.png',
    alt: 'A Two Hands breakfast sandwich platter',
  },
  {
    name: 'Katz’s Deli',
    loc: 'Deli • Lower East Side',
    href: '/restaurants/katzsdelicatessen',
    img: 'https://cdn.sanity.io/images/0j4eqnmw/production/95594f83379021d5e91faafc756d20cc490d629d-6624x4421.jpg?w=800',
    alt: 'Sandwiches from Katz’s Delicatessen',
  },
  {
    name: 'Son Del North',
    loc: 'Mexican • Lower East Side',
    href: '/restaurants/sondelnorth-les',
    img: 'https://cdn.sanity.io/images/0j4eqnmw/production/66d662b5f5f1ae6a24561e1bee4c59fa194bc703-4000x2667.webp?w=800',
    alt: 'Food from Son del North',
  },
]

/** Partner logos: each restaurant's own logo as stored in Disco. All six are live on
 *  the marketplace (checked against /api/restaurants, 2026-12-10). */
const BLOB = 'https://xijhnu5bnpn3vu8c.public.blob.vercel-storage.com'
export const PARTNER_LOGOS = [
  { alt: 'Apollo Bagels', src: `${BLOB}/fm-logos/b14c6ccf-d7d4-47ac-b628-db3770881a6b.png` },
  { alt: 'Rosemary’s', src: `${BLOB}/partner-logos/1791913962552-rosemary_s_east_transparent___1_.png` },
  { alt: 'Brown Bag Sandwich Co.', src: `${BLOB}/fm-logos/567a57eb-17b1-433c-bb46-48d7e373163e.png` },
  { alt: 'Mile End Delicatessen', src: `${BLOB}/fm-logos/2cb91e10-78e8-4cbe-a5a1-1fffba8f5559.png` },
  { alt: 'Black Seed Bagels', src: `${BLOB}/fm-logos/e270148b-0f5b-4714-ab87-70b4adcd7d3f.png` },
  { alt: 'Fish Cheeks', src: `${BLOB}/fm-logos/1c8e3287-7d15-4c8f-b238-fd68be7c011b.png` },
]

export const STEPS = [
  { n: '1', title: 'Discover', body: 'Browse hand-picked restaurants and their catering menus.' },
  { n: '2', title: 'Order', body: 'Choose your date/time, pickup or delivery, and select your menu items.' },
  { n: '3', title: 'Enjoy', body: 'The restaurant delivers and sets up. We track every order.' },
]

export const CONCIERGE_EMAIL = 'concierge@discocater.com'
export const REQUEST_A_CALL_HREF = '/contact?source=for-restaurants'
export const ALL_RESTAURANTS_HREF = '/fullmap'
export const NYC_HREF = '/new-york'
