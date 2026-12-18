/**
 * Server startup hooks (Next.js instrumentation, called once per server).
 *
 * Registers the WhatsApp media-id resolver so template headers and media
 * sends go out by uploaded Meta media id instead of a link Meta has to
 * download for every message (see src/lib/whatsapp/media-id-hook.ts).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const [{ setMediaIdResolver }, { createMediaIdResolver }, { supabaseAdmin }] = await Promise.all([
    import('./lib/whatsapp/media-id-hook'),
    import('./lib/whatsapp/media-cache'),
    import('./lib/flows/admin-client'),
  ])
  setMediaIdResolver(createMediaIdResolver({ db: supabaseAdmin }))
}
