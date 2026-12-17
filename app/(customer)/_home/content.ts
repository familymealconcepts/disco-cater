// Homepage content (design boards, Dec 2026). Every image and link on the homepage is
// set here, so swapping a photo is a one-line change.

/** Hero photo. To use another image, drop it in public/images/home/ and change `src`.
 *  `position` anchors the crop: the food sits in the lower part of this square photo. */
export const HERO_IMAGE = {
  src: '/images/home/hero-two-hands.jpg',
  alt: 'A pretzel-bun chicken sandwich, a salmon grain bowl, chilli fries and a cocktail on a table',
  position: '50% 80%',
  badge: 'Two Hands Catering',
}

/** Background behind "Our premium partners are hand-picked". */
export const PARTNERS_BACKGROUND = {
  src: '/images/home/premium-partners.jpg',
  position: 'center 55%',
}

/** "Your favorites, but for catering." Images are each restaurant's own, from Disco's storage:
 *    Rosemary's  the restaurant photo stored for Rosemary's East and Midtown (Blob partner-logos/
 *                ...Ben_Hider_20220218_Rosemarys_BH_105705.jpg), cropped square to 800px here
 *    Apollo      Apollo Bagels - Midtown's restaurant photo in Sanity (2880x2304), cropped square by Sanity
 *  Two Hands left this row on Dec 12 (Peter); the hero credit still names it. */
export const FEATURED = [
  {
    name: 'Rosemary’s',
    loc: 'Italian • Multiple Locations',
    href: '/locations/rosemarys', // both Rosemary's locations
    img: '/images/home/favorite-rosemarys.jpg',
    alt: 'A Rosemary’s catering spread: sandwiches, salads, pasta and sides',
  },
  {
    name: 'Katz’s Deli',
    loc: 'Deli • Lower East Side',
    href: '/restaurants/katzsdelicatessen',
    img: 'https://cdn.sanity.io/images/0j4eqnmw/production/95594f83379021d5e91faafc756d20cc490d629d-6624x4421.jpg?w=800',
    alt: 'Sandwiches from Katz’s Delicatessen',
  },
  {
    name: 'Apollo Bagels',
    loc: 'Bagels • Multiple Locations',
    href: '/locations/apollobagels', // all Apollo Bagels locations
    img: 'https://cdn.sanity.io/images/0j4eqnmw/production/d6ed67f9c2e6fa3badc23fb5dbb80390164a6254-2880x2304.jpg?w=800&h=800&fit=crop&auto=format',
    alt: 'Apollo Bagels with cream cheese, scallion cream cheese, whitefish salad and smoked salmon',
  },
  {
    name: 'Son Del North',
    loc: 'Mexican • Multiple Locations',
    href: '/locations/sondelnorth', // both Son del North locations
    img: 'https://cdn.sanity.io/images/0j4eqnmw/production/66d662b5f5f1ae6a24561e1bee4c59fa194bc703-4000x2667.webp?w=800',
    alt: 'Food from Son del North',
  },
]

/** Partner logos: transparent logos in each brand's own colours, in public/images/home/partners/,
 *  trimmed to their edges (Peter, Dec 10-11). Premium NYC restaurants only, no duplicates.
 *  Where each came from:
 *    apollo-bagels.png, brown-bag.png  Disco's stored logo (disco_restaurant_cache.icon_url)
 *    rosemarys.png                     the logo Rosemary's uploaded to Disco (partner-logos/)
 *    mile-end.png       Mile End's own site, mileenddeli.com (header logo, served by Popmenu)
 *    black-seed.png     Black Seed's own shop, shipping.blackseedbagels.com (header logo; the main
 *                       site's copy is white, invisible on this page)
 *    fish-cheeks.png    Fish Cheeks' own site, fishcheeksnyc.com (header logo, served by BentoBox)
 *    katzs.png, son-del-north.png, pecking-house.png, miss-ada.png, gertie.png, purslane.png
 *                       Disco's stored logo (icon_url), already transparent
 *  Nothing here is a stand-in: the three PLACEHOLDER-* cut-outs were replaced Dec 11.
 */
const LOGO_DIR = '/images/home/partners'
export const PARTNER_LOGOS = [
  { alt: 'Apollo Bagels', src: `${LOGO_DIR}/apollo-bagels.png` },
  { alt: 'Rosemary’s', src: `${LOGO_DIR}/rosemarys.png` },
  { alt: 'Brown Bag Sandwich Co.', src: `${LOGO_DIR}/brown-bag.png` },
  { alt: 'Mile End Delicatessen', src: `${LOGO_DIR}/mile-end.png` },
  { alt: 'Black Seed Bagels', src: `${LOGO_DIR}/black-seed.png` },
  { alt: 'Fish Cheeks', src: `${LOGO_DIR}/fish-cheeks.png` },
  { alt: 'Katz’s Delicatessen', src: `${LOGO_DIR}/katzs.png` },
  { alt: 'Son del North', src: `${LOGO_DIR}/son-del-north.png` },
  { alt: 'Pecking House', src: `${LOGO_DIR}/pecking-house.png` },
  { alt: 'Miss Ada', src: `${LOGO_DIR}/miss-ada.png` },
  { alt: 'GERTIE', src: `${LOGO_DIR}/gertie.png` },
  { alt: 'Purslane', src: `${LOGO_DIR}/purslane.png` },
]

export const STEPS = [
  { n: '1', title: 'Discover', body: 'Browse hand-picked restaurants and their catering menus (office, social, holiday, and more).' },
  { n: '2', title: 'Order', body: 'Choose your date/time, pickup or delivery, and select your menu items.' },
  { n: '3', title: 'Enjoy', body: 'We take care to ensure that communication, delivery and quality are at the highest standard.' },
]

export const CONCIERGE_EMAIL = 'concierge@discocater.com'
export const REQUEST_A_CALL_HREF = '/contact?source=for-restaurants'
export const ALL_RESTAURANTS_HREF = '/fullmap'
export const NYC_HREF = '/new-york'
