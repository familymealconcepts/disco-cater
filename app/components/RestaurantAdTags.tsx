'use client'

// Mounts a restaurant's own Google tag / Meta Pixel (lib/restaurant-ad-tags.ts, rules in
// lib/ad-tracking.ts). Two uses:
//   - the restaurant's own ordering page (/order/[slug]): given the IDs by the server, which reads
//     them ONLY for the 1P route. Registers the restaurant so the checkout drawer's purchase goes
//     to it, and unregisters on leaving the page.
//   - the order confirmation page: given only the order reference; the IDs come from
//     /api/order/ad-tags, which answers only for an order placed on the restaurant's own link.
//     Page view only: the purchase was already sent from checkout, and this page is reopened from
//     emails and texts.

import { useEffect } from 'react'
import type { AdTrackingConfig } from '../../lib/ad-tracking'
import { loadRestaurantTags, isInternalBrowser } from '../../lib/restaurant-ad-tags'

export default function RestaurantAdTags(props: { restaurantRef: string; config: AdTrackingConfig } | { orderRef: string }) {
  const restaurantRef = 'restaurantRef' in props ? props.restaurantRef : null
  const config = 'config' in props ? props.config : null
  const orderRef = 'orderRef' in props ? props.orderRef : null

  useEffect(() => {
    if (restaurantRef && config) return loadRestaurantTags(restaurantRef, config, { register: true })
    if (!orderRef || isInternalBrowser()) return
    let cleanup: (() => void) | undefined
    let live = true
    fetch(`/api/order/ad-tags?orderRef=${encodeURIComponent(orderRef)}`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (!live || !d?.restaurantRef || !d?.config) return
        cleanup = loadRestaurantTags(String(d.restaurantRef), d.config, { register: false })
      })
      .catch(() => { /* a vendor must never break the page */ })
    return () => { live = false; cleanup?.() }
    // config is a server-rendered prop: stable for the life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restaurantRef, orderRef])

  return null
}
