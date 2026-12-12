// Restaurant card images at the size they are shown (map page, 11 Dec 2026).
//
// The feed's card images come from four hosts, and only one of them can resize:
//   cdn.sanity.io            resizes on the fly (?w=&h=&fit=crop&auto=format), free
//   api.familymeal.com       IGNORES its ?size= parameter: always the original,
//                            up to 6.5 MB (49 images, 128 MB measured)
//   *.public.blob.vercel-storage.com   originals, up to 1.9 MB (26 images, 21.5 MB)
//   lh3.googleusercontent.com          expired Google Places links (all 403)
//
// Sanity keeps resizing on Sanity's CDN through a next/image loader, so it costs
// nothing on Vercel. FamilyMeal and Blob images go through Vercel's image
// optimizer, which is why they are listed in next.config's remotePatterns.
// Anything else is shown as-is (next/image `unoptimized`): an unlisted host
// would otherwise throw in development and 400 in production.

import type { ImageLoaderProps } from 'next/image'

// next.config imports this list, so the allowlist and the check below are one list.
export const OPTIMIZED_IMAGE_REMOTE_PATTERNS = [
  { protocol: 'https', hostname: 'api.familymeal.com', pathname: '/public-api/images/**' },
  { protocol: 'https', hostname: '*.public.blob.vercel-storage.com', pathname: '/**' },
] as const

function hostOf(src: string): string | null {
  try { return new URL(src).hostname } catch { return null }
}

function matchesOptimizerPattern(src: string): boolean {
  let u: URL
  try { u = new URL(src) } catch { return false }
  if (u.protocol !== 'https:') return false
  if (u.hostname === 'api.familymeal.com') return u.pathname.startsWith('/public-api/images/')
  return u.hostname.endsWith('.public.blob.vercel-storage.com')
}

const FM_IMG_BASE = 'https://api.familymeal.com/public-api/images'

export type CardImageSource =
  | { kind: 'sanity'; src: string }
  | { kind: 'optimize'; src: string }
  | { kind: 'asis'; src: string }

// Decide how one feed image is served. A bare string is a legacy FamilyMeal
// image UUID (as lib/sanity-image.ts treats it).
export function cardImageSource(raw?: string | null): CardImageSource | null {
  if (!raw) return null
  let src = String(raw)
  if (!/^https?:\/\//.test(src) && !src.startsWith('/')) src = `${FM_IMG_BASE}/${src}/download`
  // A Sanity URL that already carries a transform is respected as written.
  if (hostOf(src) === 'cdn.sanity.io' && !src.includes('?')) return { kind: 'sanity', src }
  if (matchesOptimizerPattern(src)) return { kind: 'optimize', src }
  return { kind: 'asis', src }
}

// next/image loader for Sanity: crop to the slot's aspect at the width the
// browser asked for. `aspect` is height / width of the slot.
export function sanityLoaderFor(aspect: number) {
  return function sanityLoader({ src, width, quality }: ImageLoaderProps): string {
    const h = Math.max(1, Math.round(width * aspect))
    return `${src}?w=${width}&h=${h}&fit=crop&auto=format&q=${quality ?? 75}`
  }
}

// Sanity loader that only scales (never crops): for logos shown with
// object-fit: contain, where a crop would cut a wordmark.
export function sanityFitLoader({ src, width, quality }: ImageLoaderProps): string {
  return `${src}?w=${width}&fit=max&auto=format&q=${quality ?? 75}`
}

// The src/loader/unoptimized props for a next/image showing `raw`, so every
// caller serves a host the same way. `aspect` (height / width) crops a Sanity
// image to the slot; omit it to scale without cropping.
export function nextImageSource(raw: string | null | undefined, aspect?: number):
  { src: string; loader?: (p: ImageLoaderProps) => string; unoptimized?: boolean } | null {
  const source = cardImageSource(raw)
  if (!source) return null
  if (source.kind === 'sanity') return { src: source.src, loader: aspect ? sanityLoaderFor(aspect) : sanityFitLoader }
  if (source.kind === 'asis') return { src: source.src, unoptimized: true }
  return { src: source.src }
}

// onError for a next/image that should vanish (leaving its slot's background)
// when the image fails. It MUST be this one stable function, never an inline
// arrow: next/image re-assigns img.src whenever onError changes identity, so
// an inline handler re-downloaded every visible image on every re-render
// (Bagel Point: each photo ~10x during one scroll, 20 MB instead of ~2 MB).
export function hideImageOnError(e: { currentTarget: HTMLImageElement }): void {
  e.currentTarget.style.display = 'none'
}
