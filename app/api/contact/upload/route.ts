// Client-upload token for the /contact attachment. The browser uploads the file
// straight to Vercel Blob (a function body is capped at 4.5 MB; the form allows
// 10 MB), then /api/contact receives only its URL.
import { NextRequest, NextResponse } from 'next/server'
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client'
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_PREFIX, ATTACHMENT_TYPES } from '../../../../lib/contact/form'
import { ipHashFrom, isRateLimited } from '../../../../lib/contact/submissions'

export const runtime = 'nodejs'

export async function POST(req: NextRequest) {
  let body: HandleUploadBody
  try { body = (await req.json()) as HandleUploadBody } catch { return NextResponse.json({ error: 'Bad request' }, { status: 400 }) }
  try {
    const result = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith(ATTACHMENT_PREFIX) || pathname.includes('..')) throw new Error('Invalid upload path')
        if (await isRateLimited(ipHashFrom(req.headers), null)) throw new Error('Too many messages. Please try again later.')
        return {
          allowedContentTypes: Object.keys(ATTACHMENT_TYPES),
          maximumSizeInBytes: ATTACHMENT_MAX_BYTES,
          addRandomSuffix: true,
          validUntil: Date.now() + 10 * 60 * 1000,
        }
      },
    })
    return NextResponse.json(result)
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Upload failed' }, { status: 400 })
  }
}
