import { describe, expect, it, vi } from 'vitest'
import { createMediaIdResolver } from './media-cache'
import { resolveMediaId, setMediaIdResolver } from './media-id-hook'

const URL_ = 'https://api.example.test/storage/v1/object/public/chat-media/a/1795-video.mp4'

function fakeDb(row: { media_id: string; expires_at: string } | null = null) {
  const upserts: unknown[] = []
  const db = {
    from: () => ({
      select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row }) }) }) }),
      upsert: async (r: unknown) => {
        upserts.push(r)
        return { error: null }
      },
    }),
  }
  return { db: () => db as never, upserts }
}

function fakeFetch(opts: { size?: number; uploadOk?: boolean } = {}) {
  const size = opts.size ?? 1000
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return new Response(JSON.stringify(opts.uploadOk === false ? { error: {} } : { id: 'MEDIA-1' }), {
        status: opts.uploadOk === false ? 400 : 200,
      })
    }
    return new Response(new Uint8Array(size), { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(size) } })
  })
}

const req = { phoneNumberId: 'PN1', accessToken: 't', url: URL_, kind: 'video' as const }

describe('media id cache', () => {
  it('uploads a file once and stores the id for reuse', async () => {
    const { db, upserts } = fakeDb()
    const f = fakeFetch()
    const resolve = createMediaIdResolver({ db, fetchImpl: f as never })
    expect(await resolve(req)).toBe('MEDIA-1')
    expect(f).toHaveBeenCalledTimes(2) // download + upload
    expect(f.mock.calls[1][0]).toBe('https://graph.facebook.com/v21.0/PN1/media')
    expect(upserts).toHaveLength(1)
  })

  it('reuses a stored id without touching Meta', async () => {
    const { db } = fakeDb({ media_id: 'OLD-1', expires_at: new Date(Date.now() + 86_400_000).toISOString() })
    const f = fakeFetch()
    const resolve = createMediaIdResolver({ db, fetchImpl: f as never })
    expect(await resolve(req)).toBe('OLD-1')
    expect(f).not.toHaveBeenCalled()
  })

  it('re-uploads when the stored id has expired', async () => {
    const { db } = fakeDb({ media_id: 'OLD-1', expires_at: new Date(Date.now() - 1000).toISOString() })
    const f = fakeFetch()
    const resolve = createMediaIdResolver({ db, fetchImpl: f as never })
    expect(await resolve(req)).toBe('MEDIA-1')
  })

  it('shares one upload between sends that ask at the same time', async () => {
    const { db } = fakeDb()
    const f = fakeFetch()
    const resolve = createMediaIdResolver({ db, fetchImpl: f as never })
    const ids = await Promise.all([resolve(req), resolve(req), resolve(req)])
    expect(ids).toEqual(['MEDIA-1', 'MEDIA-1', 'MEDIA-1'])
    expect(f.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === 'POST')).toHaveLength(1)
  })

  it('falls back to the link for files over Meta\'s limit or a failed upload', async () => {
    const big = createMediaIdResolver({ db: fakeDb().db, fetchImpl: fakeFetch({ size: 17 * 1024 * 1024 }) as never })
    expect(await big(req)).toBeNull()
    const failing = createMediaIdResolver({ db: fakeDb().db, fetchImpl: fakeFetch({ uploadOk: false }) as never })
    expect(await failing({ ...req, url: URL_ + '?x' })).toBeNull()
  })
})

describe('resolveMediaId hook', () => {
  it('returns null with no resolver, for non-https links, and when the resolver throws', async () => {
    setMediaIdResolver(null)
    expect(await resolveMediaId(req)).toBeNull()
    setMediaIdResolver(async () => 'X')
    expect(await resolveMediaId({ ...req, url: 'http://x.test/a.mp4' })).toBeNull()
    expect(await resolveMediaId(req)).toBe('X')
    setMediaIdResolver(async () => {
      throw new Error('boom')
    })
    expect(await resolveMediaId(req)).toBeNull()
    setMediaIdResolver(null)
  })
})
