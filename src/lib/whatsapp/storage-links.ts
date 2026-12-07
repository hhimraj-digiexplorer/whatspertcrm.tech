/**
 * Customers must never get a raw file-storage link (…/storage/v1/object/…)
 * in a WhatsApp message: it looks like an API URL and opens a bare file in
 * the browser. When an automated text (automation, Flow, AI reply) carries
 * one, the senders send the text without it and the file itself as a
 * WhatsApp document / image / video. Website links are left alone.
 */

export type StorageFileKind = 'document' | 'image' | 'video'

export interface StorageFile {
  url: string
  kind: StorageFileKind
  /** Document only: a readable name, e.g. "Capital Walk Price List.pdf". */
  filename?: string
}

// A Supabase Storage object URL on any host: public or signed.
const STORAGE_URL_RE = /https?:\/\/[^\s<>"'()]+?\/storage\/v1\/object\/(?:public|sign)\/[^\s<>"'()]+/gi

const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp'])
const VIDEO_EXT = new Set(['mp4', '3gp', '3gpp'])

/** Trailing punctuation that belongs to the sentence, not the URL. */
function trimUrl(raw: string): string {
  return raw.replace(/[.,;:!?*_~]+$/, '')
}

function fileFor(url: string): StorageFile {
  const path = url.split('?')[0]
  const last = path.split('/').pop() ?? ''
  const ext = (last.split('.').pop() ?? '').toLowerCase()
  if (IMAGE_EXT.has(ext)) return { url, kind: 'image' }
  if (VIDEO_EXT.has(ext)) return { url, kind: 'video' }
  let name = last
  try {
    name = decodeURIComponent(last)
  } catch {
    // keep the raw segment
  }
  // Uploads are stored as "<epoch-ms>-<original name>"; show the original.
  name = name.replace(/^\d{10,}-/, '')
  const dot = name.lastIndexOf('.')
  const base = (dot > 0 ? name.slice(0, dot) : name).replace(/_+/g, ' ').trim()
  const extPart = dot > 0 ? name.slice(dot) : ''
  return { url, kind: 'document', filename: base ? `${base}${extPart}` : undefined }
}

/**
 * Split storage links out of a message (pure). Returns the text with each
 * link removed — a line left ending in ":" reads "… (sent below)." — and
 * the files to send after it, in order, without duplicates.
 */
export function splitStorageLinks(text: string): { text: string; files: StorageFile[] } {
  if (!text || !/\/storage\/v1\/object\//i.test(text)) return { text, files: [] }
  const files: StorageFile[] = []
  const seen = new Set<string>()
  const lines = text.split('\n').map((line) => {
    let touched = false
    const cleaned = line.replace(STORAGE_URL_RE, (raw) => {
      const url = trimUrl(raw)
      const tail = raw.slice(url.length)
      if (!seen.has(url)) {
        seen.add(url)
        files.push(fileFor(url))
      }
      touched = true
      return tail.replace(/^[.,;:!?]+/, '')
    })
    if (!touched) return line
    const t = cleaned.replace(/[ \t]+$/, '')
    if (/[:\-–—]\s*$/.test(t)) return t.replace(/\s*[:\-–—]\s*$/, ' (sent below).')
    return t
  })
  const out = lines
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { text: out, files }
}
