import { describe, expect, it } from 'vitest'
import { splitStorageLinks } from './storage-links'

const PDF =
  'https://api.whatspertcrm.tech/storage/v1/object/public/chat-media/account-1/1795678338416-Capital_Walk_Price_List.pdf'

describe('splitStorageLinks', () => {
  it('leaves text without storage links untouched, website links included', () => {
    const t = 'Details: https://bccgreens.in\nMap: https://www.google.com/maps?q=1,2'
    expect(splitStorageLinks(t)).toEqual({ text: t, files: [] })
  })

  it('moves a price-list PDF out of the text into a document', () => {
    const r = splitStorageLinks(`Price: Rs 15,100/sq.ft.\n\nPrice list and payment plans (PDF): ${PDF}\n\nReply *menu*.`)
    expect(r.text).toBe('Price: Rs 15,100/sq.ft.\n\nPrice list and payment plans (PDF) (sent below).\n\nReply *menu*.')
    expect(r.files).toEqual([{ url: PDF, kind: 'document', filename: 'Capital Walk Price List.pdf' }])
  })

  it('keeps sentence punctuation out of the link and drops duplicates', () => {
    const r = splitStorageLinks(`See ${PDF}. Again ${PDF}`)
    expect(r.files).toHaveLength(1)
    expect(r.files[0].url).toBe(PDF)
    expect(r.text).not.toMatch(/storage\/v1/)
  })

  it('sends images and videos as media, signed links too', () => {
    const img = 'https://x.test/storage/v1/object/public/flow-media/a/1795677000000-site.jpg'
    const vid = 'https://x.test/storage/v1/object/sign/flow-media/a/reel.mp4?token=abc'
    const r = splitStorageLinks(`${img}\n${vid}`)
    expect(r.text).toBe('')
    expect(r.files.map((f) => f.kind)).toEqual(['image', 'video'])
    expect(r.files[1].url).toBe(vid)
  })
})
