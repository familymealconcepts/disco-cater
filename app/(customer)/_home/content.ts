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

/** "Your favorites, but for catering." Images are each restaurant's own, from Disco. */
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

/** Partner logos: transparent cut-outs in each brand's own colours (Peter, Dec 10),
 *  in public/images/home/partners/. Apollo Bagels, Brown Bag and Rosemary's are cut
 *  from the restaurants' own logo files in Disco.
 *
 *  PLACEHOLDER-* files are STAND-INS, cut by us from FamilyMeal profile images (white
 *  lettering on a solid square) and coloured by eye. Swap each for the restaurant's
 *  real logo file when it arrives:
 *    PLACEHOLDER-mile-end.png    Mile End Delicatessen  (lettering coloured near-black)
 *    PLACEHOLDER-black-seed.png  Black Seed Bagels      (lettering coloured near-black)
 *    PLACEHOLDER-fish-cheeks.png Fish Cheeks            (lettering coloured their square's blue, #014085)
 */
const LOGO_DIR = '/images/home/partners'
export const PARTNER_LOGOS = [
  { alt: 'Apollo Bagels', src: `${LOGO_DIR}/apollo-bagels.png` },
  { alt: 'Rosemary’s', src: `${LOGO_DIR}/rosemarys.png` },
  { alt: 'Brown Bag Sandwich Co.', src: `${LOGO_DIR}/brown-bag.png` },
  { alt: 'Mile End Delicatessen', src: `${LOGO_DIR}/PLACEHOLDER-mile-end.png` },
  { alt: 'Black Seed Bagels', src: `${LOGO_DIR}/PLACEHOLDER-black-seed.png` },
  { alt: 'Fish Cheeks', src: `${LOGO_DIR}/PLACEHOLDER-fish-cheeks.png` },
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
