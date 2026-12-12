'use client'
import Image, { getImageProps } from 'next/image'
import { cardImageSource, sanityLoaderFor } from '../../lib/card-image'

// A restaurant list/card image slot that degrades cleanly. Renders a plain neutral
// box sized by `style`; the image overlays it and, if the image is absent OR fails
// to load (e.g. an expired Google Places `place-photos` URL), the neutral box shows
// through — no icon, no text, no browser broken-image glyph. It reads as
// intentionally empty, not broken. No React state needed: onError simply hides the
// <img> so the background box remains. `style` should carry the slot's dimensions
// (width/height/borderRadius/flexShrink) so the placeholder matches the card.
//
// The image is requested at the size it is shown (lib/card-image.ts):
//   - `w` x `h` is the slot in CSS pixels; the browser picks 1x or 2x of it.
//   - `sizes`, for a slot whose width follows its container, replaces the fixed
//     width with a CSS size hint (e.g. "(max-width: 768px) 100vw, 360px"); `h`
//     is then only the slot's height, used for the crop's aspect.
// Lazy by default: an image outside the visible part of its list never loads.
export function RestaurantCardImage({
  src, w, h, alt, style, sizes, aspectWidth,
}: {
  src?: string | null
  w: number
  h: number
  alt?: string
  style?: React.CSSProperties
  sizes?: string
  /** Typical slot width for a fluid (`sizes`) slot, used only for the crop aspect. */
  aspectWidth?: number
}) {
  const source = cardImageSource(src)
  const aspect = h / (sizes ? (aspectWidth ?? w) : w)
  const hide = (e: React.SyntheticEvent<HTMLImageElement>) => { e.currentTarget.style.display = 'none' }
  const imgStyle: React.CSSProperties = { width: '100%', height: '100%', objectFit: 'cover', display: 'block' }
  const common = {
    src: source?.src ?? '',
    alt: alt || '',
    loading: 'lazy' as const,
    decoding: 'async' as const,
    onError: hide,
    ...(source?.kind === 'sanity' ? { loader: sanityLoaderFor(aspect) } : {}),
    ...(source?.kind === 'asis' ? { unoptimized: true } : {}),
  }
  return (
    <div aria-hidden style={{ background: '#efece6', overflow: 'hidden', position: 'relative', ...style }}>
      {source ? (
        sizes
          ? <Image {...common} alt={common.alt} fill sizes={sizes} style={{ objectFit: 'cover' }} />
          : <Image {...common} alt={common.alt} width={w} height={h} style={imgStyle} />
      ) : null}
    </div>
  )
}

// The same image as an HTML string, for places React does not render — the map
// popup is built with mapbox's setHTML. Fixed `w` x `h` slot, 1x/2x srcset, lazy.
export function cardImageHtml(src: string | null | undefined, w: number, h: number, attrs: string): string {
  const source = cardImageSource(src)
  if (!source) return ''
  const { props } = getImageProps({
    src: source.src,
    alt: '',
    width: w,
    height: h,
    ...(source.kind === 'sanity' ? { loader: sanityLoaderFor(h / w) } : {}),
    ...(source.kind === 'asis' ? { unoptimized: true } : {}),
  })
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  const srcSet = props.srcSet ? ` srcset="${esc(props.srcSet)}"` : ''
  return `<img src="${esc(props.src)}"${srcSet} width="${w}" height="${h}" alt="" loading="lazy" decoding="async" ${attrs}/>`
}
