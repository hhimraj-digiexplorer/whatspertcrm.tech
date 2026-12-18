import { afterEach, describe, expect, it, vi } from 'vitest'
import { sendMediaMessage, sendTemplateMessage } from './meta-api'
import { setMediaIdResolver } from './media-id-hook'
import type { MessageTemplate } from '@/types'

const ok = () => new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 })
const bad = () => new Response(JSON.stringify({ error: { message: 'bad media id', code: 131053 } }), { status: 400 })
const sent = (m: ReturnType<typeof vi.fn>, i: number) => JSON.parse((m.mock.calls[i][1] as RequestInit).body as string)

const tpl = {
  name: 'galleria_welcome_video',
  header_type: 'video',
  header_media_url: 'https://api.example.test/storage/v1/object/public/chat-media/a/v.mp4',
  body_text: 'Hello',
  buttons: [],
} as unknown as MessageTemplate

afterEach(() => {
  setMediaIdResolver(null)
  vi.unstubAllGlobals()
})

describe('sending media by uploaded Meta media id', () => {
  it('template video header goes out by id when one is cached', async () => {
    setMediaIdResolver(async () => 'MEDIA-9')
    const f = vi.fn(async () => ok())
    vi.stubGlobal('fetch', f)
    await sendTemplateMessage({ phoneNumberId: 'PN', accessToken: 't', to: '919999999999', templateName: tpl.name, language: 'en', template: tpl })
    const header = sent(f, 0).template.components.find((c: { type: string }) => c.type === 'header')
    expect(header.parameters[0].video).toEqual({ id: 'MEDIA-9' })
  })

  it('falls back to the link once if Meta rejects the cached id', async () => {
    setMediaIdResolver(async () => 'MEDIA-9')
    const f = vi.fn().mockResolvedValueOnce(bad()).mockResolvedValueOnce(ok())
    vi.stubGlobal('fetch', f)
    await sendTemplateMessage({ phoneNumberId: 'PN', accessToken: 't', to: '919999999999', templateName: tpl.name, language: 'en', template: tpl })
    const header = sent(f, 1).template.components.find((c: { type: string }) => c.type === 'header')
    expect(header.parameters[0].video).toEqual({ link: tpl.header_media_url })
  })

  it('uses the link when nothing is cached (unchanged behaviour)', async () => {
    const f = vi.fn(async () => ok())
    vi.stubGlobal('fetch', f)
    await sendTemplateMessage({ phoneNumberId: 'PN', accessToken: 't', to: '919999999999', templateName: tpl.name, language: 'en', template: tpl })
    const header = sent(f, 0).template.components.find((c: { type: string }) => c.type === 'header')
    expect(header.parameters[0].video).toEqual({ link: tpl.header_media_url })
  })

  it('documents keep their file name when sent by id', async () => {
    setMediaIdResolver(async () => 'DOC-1')
    const f = vi.fn(async () => ok())
    vi.stubGlobal('fetch', f)
    await sendMediaMessage({ phoneNumberId: 'PN', accessToken: 't', to: '919999999999', kind: 'document', link: 'https://x.test/storage/v1/object/public/m/p.pdf', filename: 'Price List.pdf', caption: 'Prices' })
    expect(sent(f, 0).document).toEqual({ id: 'DOC-1', filename: 'Price List.pdf', caption: 'Prices' })
  })
})
