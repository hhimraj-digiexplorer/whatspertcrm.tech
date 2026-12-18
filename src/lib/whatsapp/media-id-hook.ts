/**
 * Send-time hook that turns a public media link into a WhatsApp media id.
 *
 * Why: when a send carries `{ link }`, Meta downloads the file from our
 * server for EVERY message. On a broadcast or a busy follow-up hour that
 * is hundreds of downloads of the same file at once, and some time out
 * (error 131053 "Media upload error"). Uploading each file to Meta once
 * and sending `{ id }` removes the download entirely.
 *
 * This module stays free of server-only imports because meta-api.ts is
 * also imported (for constants) by client components. The server
 * registers the real resolver at startup (src/instrumentation.ts) on
 * globalThis, so every server bundle sees the same one.
 */

export interface MediaIdRequest {
  phoneNumberId: string
  accessToken: string
  url: string
  kind: 'image' | 'video' | 'document' | 'audio'
}

export type MediaIdResolver = (req: MediaIdRequest) => Promise<string | null>

const KEY = '__whatspertMediaIdResolver'
type Holder = { [KEY]?: MediaIdResolver }

export function setMediaIdResolver(fn: MediaIdResolver | null): void {
  ;(globalThis as Holder)[KEY] = fn ?? undefined
}

/**
 * The cached Meta media id for this file, or null to fall back to the
 * link. Never throws: a send must not fail because the cache did.
 */
export async function resolveMediaId(req: MediaIdRequest): Promise<string | null> {
  const fn = (globalThis as Holder)[KEY]
  if (!fn || !req.url || !/^https:\/\//i.test(req.url)) return null
  try {
    return (await fn(req)) || null
  } catch {
    return null
  }
}
