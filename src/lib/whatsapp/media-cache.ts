/**
 * Upload-once cache of WhatsApp media ids (server only).
 *
 * The first send of a file from a phone number downloads it, uploads it
 * to Meta (/{phone-number-id}/media) and stores the returned id; later
 * sends reuse that id, so Meta never has to download from us at send
 * time. Meta keeps uploaded media for 30 days; we refresh after 25.
 *
 * Any problem (file too big, download or upload error, table missing)
 * returns null and the caller sends the link exactly as before.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { MediaIdRequest } from './media-id-hook'

const GRAPH = 'https://graph.facebook.com/v21.0'
const REUSE_DAYS = 25
// Meta's own per-type limits for uploaded media.
const MAX_BYTES: Record<MediaIdRequest['kind'], number> = {
  image: 5 * 1024 * 1024,
  video: 16 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
  document: 100 * 1024 * 1024,
}

type Fetch = typeof fetch

/** One upload per file at a time, even when a broadcast asks 200 times at once. */
const inflight = new Map<string, Promise<string | null>>()

export function createMediaIdResolver(deps: {
  db: () => SupabaseClient
  fetchImpl?: Fetch
  now?: () => Date
}) {
  const f: Fetch = deps.fetchImpl ?? fetch
  const now = deps.now ?? (() => new Date())

  return async function resolve(req: MediaIdRequest): Promise<string | null> {
    const key = `${req.phoneNumberId}|${req.url}`
    const running = inflight.get(key)
    if (running) return running
    const p = lookupOrUpload(req).finally(() => inflight.delete(key))
    inflight.set(key, p)
    return p
  }

  async function lookupOrUpload(req: MediaIdRequest): Promise<string | null> {
    const db = deps.db()
    const { data: hit } = await db
      .from('whatsapp_media_cache')
      .select('media_id, expires_at')
      .eq('phone_number_id', req.phoneNumberId)
      .eq('source_url', req.url)
      .maybeSingle()
    const row = hit as { media_id: string; expires_at: string } | null
    if (row && new Date(row.expires_at).getTime() > now().getTime()) return row.media_id

    const file = await f(req.url)
    if (!file.ok) return null
    const declared = Number(file.headers.get('content-length') ?? '0')
    if (declared > MAX_BYTES[req.kind]) return null
    const blob = await file.blob()
    if (blob.size === 0 || blob.size > MAX_BYTES[req.kind]) return null
    const mime = (file.headers.get('content-type') ?? blob.type ?? '').split(';')[0].trim() || 'application/octet-stream'
    const name = decodeURIComponent(req.url.split('?')[0].split('/').pop() || 'file')

    const form = new FormData()
    form.append('messaging_product', 'whatsapp')
    form.append('type', mime)
    form.append('file', new Blob([blob], { type: mime }), name)
    const up = await f(`${GRAPH}/${req.phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${req.accessToken}` },
      body: form,
    })
    if (!up.ok) return null
    const json = (await up.json()) as { id?: string }
    if (!json.id) return null

    const uploadedAt = now()
    const expiresAt = new Date(uploadedAt.getTime() + REUSE_DAYS * 24 * 60 * 60 * 1000)
    await db.from('whatsapp_media_cache').upsert(
      {
        phone_number_id: req.phoneNumberId,
        source_url: req.url,
        media_id: json.id,
        mime_type: mime,
        bytes: blob.size,
        uploaded_at: uploadedAt.toISOString(),
        expires_at: expiresAt.toISOString(),
      },
      { onConflict: 'phone_number_id,source_url' },
    )
    return json.id
  }
}
