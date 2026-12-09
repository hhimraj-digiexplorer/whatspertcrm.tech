import { beforeEach, describe, expect, it, vi } from 'vitest'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'

const h = vi.hoisted(() => ({
  tagIfAbsent: vi.fn(async () => true),
  integration: null as Record<string, unknown> | null,
  links: [] as Record<string, unknown>[],
  deletedJobs: 0,
  templateBody: 'Hi {{1}}, thanks for your interest!' as string | null,
  ownLink: null as Record<string, unknown> | null,
  entitled: true,
  notes: [] as Record<string, unknown>[],
  resolve: vi.fn(),
  send: vi.fn(),
  trigger: vi.fn(),
  tagAdd: vi.fn(),
  tagIds: vi.fn(),
  contactTags: [] as { tags: { name: string } }[],
  optedOutAt: null as string | null,
}))

vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: h.trigger }))
vi.mock('@/lib/contacts/tag-events', () => ({ addContactTagAndDispatch: h.tagAdd }))
vi.mock('@/lib/contacts/tag-write', () => ({ addContactTagIfAbsent: h.tagIfAbsent }))
vi.mock('@/lib/contacts/resolve-import-tags', () => ({ resolveImportTagIds: h.tagIds }))

vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => v.replace(/^enc\(|\)$/g, '') }))
vi.mock('@/lib/api/v1/contacts', () => ({ resolveAuditUserId: async () => 'owner-1' }))
vi.mock('@/lib/projects/store', () => ({ loadProjects: async () => [] }))
vi.mock('@/lib/whatsapp/resolve-conversation', () => ({ resolveConversationByPhone: h.resolve }))
vi.mock('@/lib/whatsapp/send-message', async (orig) => ({
  ...(await orig<typeof import('@/lib/whatsapp/send-message')>()),
  sendMessageToConversation: h.send,
}))

function chain(result: () => unknown) {
  const c: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'limit', 'update', 'delete']) c[m] = () => c
  c.maybeSingle = async () => result()
  c.then = (res: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(res)
  return c
}

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    rpc: async () => ({ data: h.entitled, error: null }),
    from(table: string) {
      if (table === 'crm_integrations') return chain(() => ({ data: h.integration, error: null }))
      if (table === 'message_templates') return chain(() => ({ data: { body_text: h.templateBody }, error: null }))
      if (table === 'crm_contact_links') {
        return {
          ...chain(() => ({ data: h.ownLink, error: null })),
          upsert: async (row: Record<string, unknown>) => {
            h.links.push(row)
            return { error: null }
          },
        }
      }
      if (table === 'contact_notes') {
        return {
          insert: async (row: Record<string, unknown>) => {
            h.notes.push(row)
            return { error: null }
          },
        }
      }
      if (table === 'contact_tags') {
        const c = chain(() => ({ data: null, error: null }))
        c.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: h.contactTags, error: null }).then(res)
        return c
      }
      if (table === 'contacts') return chain(() => ({ data: { opted_out_at: h.optedOutAt }, error: null }))
      if (table === 'crm_sync_queue') {
        h.deletedJobs++
        return chain(() => ({ data: null, error: null }))
      }
      return chain(() => ({ data: null, error: null }))
    },
  }),
}))

import { createHmac } from 'node:crypto'
import { POST } from './route'
import { SendMessageError } from '@/lib/whatsapp/send-message'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

const call = (body: unknown, headers: Record<string, string> = { authorization: 'Bearer rex_secret' }, id = ID) =>
  POST(new Request('http://x', { method: 'POST', headers, body: JSON.stringify(body) }), {
    params: Promise.resolve({ id }),
  })

beforeEach(() => {
  __resetRateLimitForTests()
  h.integration = {
    id: ID,
    account_id: 'acc1',
    is_active: true,
    inbound_enabled: true,
    inbound_token: 'enc(rex_secret)',
    welcome_template_name: 'welcome_lead',
    welcome_template_language: 'en',
    options: {},
  }
  h.links = []
  h.deletedJobs = 0
  h.ownLink = null
  h.entitled = true
  h.notes = []
  h.contactTags = []
  h.optedOutAt = null
  h.templateBody = 'Hi {{1}}, thanks for your interest!'
  h.resolve.mockReset().mockResolvedValue({ conversationId: 'conv1', contactId: 'c1', contactCreated: true })
  h.send.mockReset().mockResolvedValue({ messageId: 'm1', whatsappMessageId: 'wamid.1' })
  h.trigger.mockReset().mockResolvedValue(undefined)
  h.tagAdd.mockReset().mockResolvedValue({ added: true, dispatched: true })
  h.tagIds.mockReset().mockImplementation(async (_db: unknown, p: { tagNames: string[] }) => ({
    tagIdByKey: new Map(p.tagNames.map((n) => [n.toLowerCase(), `tag-${n.toLowerCase()}`])),
  }))
})

describe('POST /api/integrations/real-expert/inbound/[id]', () => {
  it('adds the lead, links it and sends the welcome template', async () => {
    const res = await call({ lead_id: 'RE-77', name: 'Asha Verma', phone: '98765 43210' })
    expect(res.status).toBe(200)
    expect(h.resolve).toHaveBeenCalledWith(expect.anything(), 'acc1', '+919876543210', 'Asha Verma')
    expect(h.links[0]).toMatchObject({ contact_id: 'c1', external_id: 'RE-77', origin: 'real_expert' })
    expect(h.deletedJobs).toBeGreaterThan(0)
    expect(h.send).toHaveBeenCalledWith(expect.anything(), 'acc1', {
      conversationId: 'conv1',
      messageType: 'template',
      templateName: 'welcome_lead',
      templateLanguage: 'en',
      templateParams: ['Asha'],
    })
    expect(await res.json()).toMatchObject({ message_sent: true, whatsapp_message_id: 'wamid.1' })
  })

  it('accepts the X-Whatspert-Token header and a nested lead with its own template', async () => {
    const res = await call(
      { lead: { id: 5, phone: '+971501234567', template: { name: 'promo', language: 'ar', variables: ['x', 'y'] } } },
      { 'x-whatspert-token': 'rex_secret' },
    )
    expect(res.status).toBe(200)
    expect(h.send.mock.calls[0][2]).toMatchObject({ templateName: 'promo', templateLanguage: 'ar', templateParams: ['x', 'y'] })
  })

  it('rejects a wrong or missing token', async () => {
    expect((await call({ phone: '9876543210' }, { authorization: 'Bearer nope' })).status).toBe(401)
    expect((await call({ phone: '9876543210' }, {})).status).toBe(401)
    expect(h.resolve).not.toHaveBeenCalled()
  })

  it('404s for unknown or malformed ids', async () => {
    expect((await call({}, undefined, 'abc')).status).toBe(404)
    h.integration = null
    expect((await call({ phone: '9876543210' })).status).toBe(404)
  })

  it('refuses when receiving leads is off', async () => {
    h.integration!.inbound_enabled = false
    expect((await call({ phone: '9876543210' })).status).toBe(403)
  })

  it('400s without a usable phone number', async () => {
    expect((await call({ name: 'No phone' })).status).toBe(400)
  })

  it('reports a failed greeting but still adds, tags and triggers the lead', async () => {
    h.integration!.options = { source_tags: { META: 'meta-form' } }
    h.send.mockRejectedValue(new SendMessageError('template_not_found', 'Template not approved', 400))
    const res = await call({ phone: '9876543210', source: 'META' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      message_sent: false,
      message_error: { code: 'template_not_found' },
      tags_added: ['meta-form'],
    })
    expect(h.trigger).toHaveBeenCalledWith(expect.objectContaining({ triggerType: 'new_contact_created', contactId: 'c1' }))
  })

  it('tags the lead by source and payload tags, firing Tag Added in the conversation', async () => {
    h.integration!.options = { source_tags: { META: 'meta-form', WEBSITE: 'website' } }
    const res = await call({ phone: '9876543210', source: 'META', tags: ['meta-form', 'Hot lead'] })
    expect(res.status).toBe(200)
    expect(h.tagAdd).toHaveBeenCalledTimes(2)
    expect(h.tagAdd.mock.calls[0][0]).toMatchObject({ accountId: 'acc1', contactId: 'c1', tagId: 'tag-meta-form', context: { conversation_id: 'conv1' } })
    expect(h.tagAdd.mock.calls[1][0]).toMatchObject({ tagId: 'tag-hot lead' })
    expect(await res.json()).toMatchObject({ tags_added: ['meta-form', 'Hot lead'] })
  })

  it('fires New Contact Created only for a contact the lead created', async () => {
    h.resolve.mockResolvedValue({ conversationId: 'conv1', contactId: 'c1', contactCreated: false })
    await call({ phone: '9876543210' })
    expect(h.trigger).not.toHaveBeenCalled()
    expect(h.tagAdd).not.toHaveBeenCalled()
  })

  it('a never-message push still files the buyer under its project tag', async () => {
    h.tagIfAbsent.mockClear()
    const res = await call({ lead_id: 15, name: 'Asha', phone: '9876543210', source: 'website', welcome: 'none', project_tag: 'p-sky' })
    const body = await res.json()
    expect(body.tags_added).toContain('p-sky')
    expect(h.tagIfAbsent).toHaveBeenCalled()
    expect(h.tagAdd).not.toHaveBeenCalled()
  })

  it('sends no welcome template when Real Expert does the greeting, but honours a template in the payload', async () => {
    h.integration!.options = { greeting_by: 'real_expert' }
    const res = await call({ phone: '+919876543210' })
    expect(res.status).toBe(200)
    expect(h.send).not.toHaveBeenCalled()
    expect(await res.json()).toMatchObject({ message_sent: false })
    await call({ phone: '+919876543210', template: { name: 'promo' } })
    expect(h.send).toHaveBeenCalledTimes(1)
    // A payload template without a language does not borrow the welcome template's.
    expect(h.send.mock.calls[0][2]).toMatchObject({ templateName: 'promo', templateLanguage: null })
  })

  it('sends no variables to a template without placeholders', async () => {
    h.templateBody = 'Welcome to our project!'
    await call({ phone: '9876543210', name: 'Ravi' })
    expect(h.send.mock.calls[0][2].templateParams).toEqual([])
  })

  it('accepts a signed Real Expert lead.created webhook', async () => {
    const body = JSON.stringify({
      event: 'lead.created',
      timestamp: '2026-10-03T10:00:00+05:30',
      data: { lead_id: 77, first_name: 'Ravi', last_name: 'Kumar', email: null, phone: '9876543210', source: 'website', status: 'new' },
    })
    const sig = createHmac('sha256', 'rex_secret').update(body).digest('hex')
    const res = await POST(
      new Request('http://x', { method: 'POST', headers: { 'x-webhook-signature': sig }, body }),
      { params: Promise.resolve({ id: ID }) },
    )
    expect(res.status).toBe(200)
    expect(h.resolve).toHaveBeenCalledWith(expect.anything(), 'acc1', '+919876543210', 'Ravi Kumar')
    expect(h.links[0]).toMatchObject({ external_id: '77', origin: 'real_expert' })
    expect(h.send.mock.calls[0][2].templateParams).toEqual(['Ravi'])
  })

  it('rejects a bad signature', async () => {
    const body = JSON.stringify({ event: 'lead.created', data: { phone: '9876543210' } })
    const res = await POST(
      new Request('http://x', { method: 'POST', headers: { 'x-webhook-signature': 'deadbeef' }, body }),
      { params: Promise.resolve({ id: ID }) },
    )
    expect(res.status).toBe(401)
  })

  it('accepts enquiry.created — an existing lead enquiring about another project', async () => {
    const res = await call({ event: 'enquiry.created', data: { lead_id: 9, first_name: 'Ravi', phone: '9876543210', source: 'website', project_code: 'SKY', is_repeat_enquiry: true } })
    expect(res.status).toBe(200)
    expect(h.resolve).toHaveBeenCalled()
  })

  it('sends no welcome when Real Expert says never message this source, but still adds the lead', async () => {
    const res = await call({ lead_id: 12, name: 'Asha', phone: '9876543210', source: 'website', welcome: 'none' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.welcome).toEqual({ skipped: 'source_no_message' })
    expect(body.automations_started).toBe(false)
    expect(h.send).not.toHaveBeenCalled()
    // Nothing that could message the buyer starts: no New Contact
    // Created, no Tag Added dispatch.
    expect(h.trigger).not.toHaveBeenCalled()
    expect(h.tagAdd).not.toHaveBeenCalled()
  })

  it('answers the lead anyway when the workspace chose to answer every lead', async () => {
    h.integration!.options = { answer_all_leads: true }
    const res = await call({ lead_id: 15, name: 'Asha', phone: '9876543210', source: 'meta', welcome: 'none' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.welcome).not.toEqual({ skipped: 'source_no_message' })
    expect(body.automations_started).toBe(true)
  })

  it('send_welcome: false is read the same way as welcome: "none"', async () => {
    const res = await call({ lead_id: 14, name: 'Asha', phone: '9876543210', source: 'website', send_welcome: false })
    expect((await res.json()).welcome).toEqual({ skipped: 'source_no_message' })
    expect(h.tagAdd).not.toHaveBeenCalled()
  })

  it('warns, in plain words, about a project code Whatspert does not know', async () => {
    const res = await call({ lead_id: 13, name: 'Asha', phone: '9876543210', source: 'website', project_code: 'NOPE-1', project_tag: 'p-nope-1' })
    const body = await res.json()
    expect(body.project).toBeNull()
    expect(body.warning).toContain('NOPE-1 is not set up in Whatspert')
  })

  it('reads the source attribution fields: matching by ad set, and a note with budget range and UTM', async () => {
    const res = await call({
      lead_id: 16,
      name: 'Asha',
      phone: '9876543210',
      source: 'META',
      campaign_name: 'Lucknow Nov',
      adset_name: 'Galleria villas 30-45',
      ad_id: '120000000001',
      form_name: 'Galleria form',
      budget_min: '1.5 Cr',
      budget_max: '2 Cr',
      utm_source: 'facebook',
      utm_campaign: 'gal-nov',
    })
    expect(res.status).toBe(200)
    const note = h.notes.at(-1)?.note_text as string
    expect(note).toContain('Ad set: Galleria villas 30-45')
    expect(note).toContain('Budget: 1.5 Cr–2 Cr')
    expect(note).toContain('UTM: source=facebook, campaign=gal-nov')
  })

  it('ignores other Real Expert events', async () => {
    const res = await call({ event: 'deal.stage_changed', data: { lead_id: 1 } })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ignored: true })
    expect(h.resolve).not.toHaveBeenCalled()
  })

  it('does not greet leads Whatspert itself created', async () => {
    const bySource = await call({ event: 'lead.created', data: { lead_id: 5, first_name: 'A', phone: '9876543210', source: 'whatsapp' } })
    expect(await bySource.json()).toMatchObject({ ignored: true, reason: 'own_lead' })
    h.ownLink = { contact_id: 'c1' }
    const byLink = await call({ event: 'lead.created', data: { lead_id: 5, first_name: 'A', phone: '9876543210', source: 'website' } })
    expect(await byLink.json()).toMatchObject({ ignored: true, reason: 'own_lead' })
    expect(h.send).not.toHaveBeenCalled()
  })

  it('refuses leads while the add-on is locked (not paid for both)', async () => {
    h.entitled = false
    const res = await call({ phone: '9876543210' })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ code: 'locked' })
    expect(h.resolve).not.toHaveBeenCalled()
  })

  it('accepts Real Expert\'s "Send new leads to" body and keeps project/city on the contact', async () => {
    const res = await call({
      lead_id: 'b1c2',
      name: 'Asha Verma',
      phone: '+919876543210',
      email: null,
      company: null,
      source: 'META',
      project: 'GSR Heights',
      city: 'Lucknow',
      created_at: '2026-10-02T09:30:00Z',
    })
    expect(res.status).toBe(200)
    expect(h.resolve).toHaveBeenCalledWith(expect.anything(), 'acc1', '+919876543210', 'Asha Verma')
    expect(h.links[0]).toMatchObject({ external_id: 'b1c2', origin: 'real_expert' })
    expect(h.notes[0]).toMatchObject({
      contact_id: 'c1',
      account_id: 'acc1',
      user_id: 'owner-1',
      note_text: 'Real Expert lead #b1c2 · Source: META · Project: GSR Heights · City: Lucknow',
    })
    expect(h.send.mock.calls[0][2]).toMatchObject({ templateName: 'welcome_lead', templateParams: ['Asha'] })
  })

  describe('projects (channel partners)', () => {
    beforeEach(() => {
      h.integration = {
        ...h.integration,
        options: {
          fallback_welcome: false,
          projects: {
            'The Galleria': { tag: 'p-galleria', welcome: { template: 'galleria_welcome', language: 'en' } },
            'Green Valley': { tag: 'p-green-valley', welcome: { template: 'green_valley_welcome', language: 'en' } },
          },
        },
      }
    })

    it("test 1: a project A lead gets A's tag and only A's welcome", async () => {
      const res = await call({ lead_id: 'RE-1', name: 'Asha', phone: '9876543210', project: 'The Galleria', project_code: 'GAL', source: 'META', tags: ['meta-form', 'p-galleria'] })
      const body = await res.json()
      expect(h.send).toHaveBeenCalledTimes(1)
      expect(h.send.mock.calls[0][2]).toMatchObject({ templateName: 'galleria_welcome' })
      expect(body.tags_added).toEqual(['p-galleria', 'meta-form'])
      expect(body.project).toBe('The Galleria')
    })

    it("test 2: the same phone for project B adds B's tag and B's welcome", async () => {
      h.resolve.mockResolvedValue({ conversationId: 'conv1', contactId: 'c1', contactCreated: false })
      h.contactTags = [{ tags: { name: 'p-galleria' } }]
      const res = await call({ lead_id: 'RE-2', name: 'Asha', phone: '9876543210', project: 'Green Valley', is_repeat_enquiry: true, tags: ['p-green-valley'] })
      const body = await res.json()
      expect(h.send.mock.calls[0][2]).toMatchObject({ templateName: 'green_valley_welcome' })
      expect(h.tagAdd).toHaveBeenCalledWith(expect.objectContaining({ tagId: 'tag-p-green-valley', contactId: 'c1' }))
      expect(body.welcome).toEqual({ template: 'green_valley_welcome', reason: 'project' })
      expect(h.notes[0].note_text).toContain('Repeat enquiry: yes')
    })

    it('does not greet again for a project the contact already enquired about', async () => {
      h.resolve.mockResolvedValue({ conversationId: 'conv1', contactId: 'c1', contactCreated: false })
      h.contactTags = [{ tags: { name: 'p-galleria' } }]
      const body = await (await call({ lead_id: 'RE-3', phone: '9876543210', project: 'The Galleria' })).json()
      expect(h.send).not.toHaveBeenCalled()
      expect(body.welcome).toEqual({ skipped: 'already_enquired' })
    })

    it('sends no welcome for an unknown project when the default is off', async () => {
      const body = await (await call({ lead_id: 'RE-4', phone: '9876543210', project: 'Somewhere Else' })).json()
      expect(h.send).not.toHaveBeenCalled()
      expect(body.welcome).toEqual({ skipped: 'no_fallback' })
    })

    it('never greets a contact who sent STOP', async () => {
      h.optedOutAt = '2026-11-20T10:00:00Z'
      const body = await (await call({ lead_id: 'RE-5', phone: '9876543210', project: 'The Galleria' })).json()
      expect(h.send).not.toHaveBeenCalled()
      expect(body.welcome).toEqual({ skipped: 'opted_out' })
    })
  })
})
