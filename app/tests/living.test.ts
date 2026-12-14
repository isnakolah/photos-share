import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import express from 'express'
import type { Server } from 'http'
import type { AddressInfo } from 'net'
import { closeDb, openDb } from '../src/attribution/db'
import { createSession, sessionRef } from '../src/account/session'
import { ALBUM, AMINA, DANIEL, FakeImmich, KAMAU, OTIENO, users, uuid, WANJIRU } from './fakeImmich'

/*
  The living album over its real routes: comments, take-down requests, hiding
  photos, looking for a photo, notifications and photos of you. Most of these
  check who can't see or do something.

  Photos 1 and 5 are Daniel's (album owner), 2 and 6 Amina's, 3 and 7
  Otieno's, 4 and 8 Wanjiru's (who can only look). Kamau isn't in the album.
*/

const realFetch = globalThis.fetch
let immich = new FakeImmich()
let server: Server
let base: string
const cookies: Record<string, string> = {}
const id = uuid

type Sent = Array<{ user_id: string, title: string, body: string, url: string }>
const noticesFor = (userId: string) => openDb().prepare('SELECT * FROM notices WHERE user_id = ? ORDER BY id').all(userId) as unknown as Sent

const call = async (who: string, method: string, path: string, body?: unknown) => {
  const res = await realFetch(base + '/api' + path, {
    method,
    headers: { cookie: cookies[who] || '', 'X-Requested-With': 'photos-share', 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined
  })
  return { status: res.status, body: await res.json().catch(() => ({})) }
}
const page = async (who: string, path: string) => {
  const res = await realFetch(base + path, { headers: { cookie: cookies[who] || '' }, redirect: 'manual' })
  return { status: res.status, location: res.headers.get('location'), html: await res.text() }
}
/** The photos on someone's album page. */
const shown = async (who: string) => {
  const { html } = await page(who, '/share/lake-key')
  const json = JSON.parse(html.match(/<script[^>]*id="ipp-init"[^>]*>([\s\S]*?)<\/script>/)![1])
  return json.items as Array<{ id: string, comments?: number, waiting?: string }>
}
const ids = async (who: string) => (await shown(who)).map(i => i.id).sort()
const ask = async (who: string, photos: string[], more: object = {}) => {
  const r = await call(who, 'POST', `/albums/${ALBUM}/asks`, { ids: photos, want: 'out', why: 'I look awful', note: '', hide: true, ...more })
  return { ...r, group: String(r.body.url || '').replace('/asks/', '') }
}

beforeAll(async () => {
  Object.assign(process.env, { IMMICH_URL: 'http://immich', IMMICH_API_KEY: 'host-key', COOKIE_INSECURE: 'true' })
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    if (url.host !== 'immich') return realFetch(input, init)
    if (/\/assets\/[\w-]+\/(thumbnail|original)$/.test(url.pathname)) return new Response('img', { headers: { 'Content-Type': 'image/jpeg' } })
    const r = immich.handle(init.method || 'GET', url, (init.headers || {}) as Record<string, string>, typeof init.body === 'string' ? JSON.parse(init.body) : undefined)
    return new Response(JSON.stringify(r ? r.body : { message: 'not in the stand-in: ' + url.pathname }), { status: r?.status || 500, headers: { 'Content-Type': 'application/json' } })
  }))

  const { loadAccount, albumGate } = await import('../src/account/access')
  const { accountRouter, gateViews } = await import('../src/account/routes')
  const { handleShareRequest, invalidateAllShares } = await import('../src/immich')
  const { loadConfig } = await import('../src/config/access').then(m => m as unknown as { loadConfig?: () => void })
  loadConfig?.()
  invalidateAllShares()
  const app = express()
  app.use(express.json())
  app.use(loadAccount)
  app.use(accountRouter())
  app.use(albumGate(gateViews))
  app.get('/share/:key', (req, res, next) => {
    handleShareRequest({ req, key: req.params.key, keyType: 'key' as never }, res).catch(next)
  })
  await new Promise<void>(resolve => { server = app.listen(0, resolve) })
  base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
})

beforeEach(async () => {
  immich = new FakeImmich()
  closeDb()
  openDb(':memory:')
  for (const u of users) cookies[u.name.toLowerCase()] = 'photos_sid=' + createSession({ token: 'tok-' + u.id, userId: u.id, name: u.name, email: u.email, isAdmin: u.isAdmin }).sid
  // Everyone has notifications on: nothing is queued for people who don't
  const { saveDevice } = await import('../src/living/notices')
  for (const u of users) saveDevice(u.id, sessionRef(cookies[u.name.toLowerCase()].replace('photos_sid=', '')), { endpoint: 'https://fcm.googleapis.com/fcm/send/' + u.name, p256dh: 'k', auth: 'a', tz: 'Africa/Nairobi' })
  const { forgetAlbumAccess } = await import('../src/account/access')
  const { forgetAlbumOwners } = await import('../src/living/album')
  const { invalidateAllShares } = await import('../src/immich')
  for (const u of users) forgetAlbumAccess(u.id, ALBUM)
  forgetAlbumOwners(ALBUM)
  invalidateAllShares()
})

afterAll(() => {
  server?.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('comments', () => {
  const talk = `/albums/${ALBUM}/photos/${id(2)}`

  it('lets everyone in the album talk, and nobody else', async () => {
    const r = await call('otieno', 'POST', talk + '/comments', { text: ' Look at that water! ' })
    expect(r.status).toBe(200)
    expect(r.body.comments).toMatchObject([{ name: 'Otieno', text: 'Look at that water!', mine: true, edited: false }])
    // Someone who can only look may still talk
    expect((await call('wanjiru', 'POST', talk + '/comments', { text: 'Take me back' })).body.comments).toHaveLength(2)
    expect((await call('kamau', 'GET', talk + '/talk')).status).toBe(404)
    expect((await call('kamau', 'POST', talk + '/comments', { text: 'hi' })).status).toBe(404)
    expect((await call('otieno', 'POST', talk + '/comments', { text: '   ' })).status).toBe(400)
    expect((await call('otieno', 'POST', `/albums/${ALBUM}/photos/${id(77)}/comments`, { text: 'hi' })).status).toBe(404)
    expect((await shown('amina')).find(i => i.id === id(2))?.comments).toBe(2)
  })

  it('tells whoever added the photo, but not about their own comments', async () => {
    await call('otieno', 'POST', talk + '/comments', { text: 'Lovely' })
    await call('amina', 'POST', talk + '/comments', { text: 'Thanks' })
    expect(noticesFor(AMINA)).toHaveLength(1)
    expect(noticesFor(AMINA)[0].title).toContain('Otieno')
    expect(noticesFor(KAMAU)).toHaveLength(0)
  })

  it('only lets you change your own, and only you or the album owner remove it', async () => {
    const c = (await call('otieno', 'POST', talk + '/comments', { text: 'Lovley' })).body.comments[0].id
    expect((await call('amina', 'PATCH', '/comments/' + c, { text: 'x' })).status).toBe(403)
    expect((await call('daniel', 'PATCH', '/comments/' + c, { text: 'x' })).status).toBe(403)
    expect((await call('kamau', 'DELETE', '/comments/' + c)).status).toBe(404)
    expect((await call('amina', 'DELETE', '/comments/' + c)).status).toBe(403)
    expect((await call('otieno', 'PATCH', '/comments/' + c, { text: 'Lovely' })).status).toBe(200)
    expect((await call('daniel', 'DELETE', '/comments/' + c)).status).toBe(200)
    expect((await call('amina', 'GET', talk + '/talk')).body.comments).toEqual([])
    // Whoever it belonged to can't undo the owner's decision
    expect((await call('otieno', 'POST', `/comments/${c}/restore`)).status).not.toBe(200)
    expect((await call('daniel', 'POST', `/comments/${c}/restore`)).status).toBe(200)
    expect((await call('amina', 'GET', talk + '/talk')).body.comments).toMatchObject([{ text: 'Lovely', edited: true }])
  })

  it('lets the owner pause someone, or turn comments off', async () => {
    expect((await call('amina', 'POST', `/albums/${ALBUM}/comment-pauses`, { userId: OTIENO, paused: true })).status).toBe(403)
    expect((await call('daniel', 'POST', `/albums/${ALBUM}/comment-pauses`, { userId: OTIENO, paused: true })).status).toBe(200)
    expect((await call('otieno', 'POST', talk + '/comments', { text: 'hi' })).status).toBe(403)
    expect((await call('amina', 'POST', talk + '/comments', { text: 'hi' })).status).toBe(200)
    expect((await call('amina', 'PATCH', `/albums/${ALBUM}/rules`, { comments: false })).status).toBe(403)
    expect((await call('daniel', 'PATCH', `/albums/${ALBUM}/rules`, { comments: false })).status).toBe(200)
    expect((await call('amina', 'POST', talk + '/comments', { text: 'hi' })).status).toBe(403)
  })

  it('counts one sticker of each kind per person', async () => {
    await call('otieno', 'POST', talk + '/stickers', { kind: 'love', on: true })
    const r = await call('otieno', 'POST', talk + '/stickers', { kind: 'love', on: true })
    expect(r.body.stickers.find((s: { kind: string }) => s.kind === 'love')).toMatchObject({ count: 1, mine: true })
    expect((await call('otieno', 'POST', talk + '/stickers', { kind: 'nope', on: true })).status).toBe(400)
    const off = await call('otieno', 'POST', talk + '/stickers', { kind: 'love', on: false })
    expect(off.body.stickers.find((s: { kind: string }) => s.kind === 'love')).toMatchObject({ count: 0, mine: false })
  })
})

describe('asking for a photo to come down', () => {
  it('hides it from everyone who isn\'t sorting it out, on every route', async () => {
    const { group } = await ask('otieno', [id(2)])
    expect(await ids('wanjiru')).not.toContain(id(2))
    for (const who of ['otieno', 'amina', 'daniel']) expect(await ids(who)).toContain(id(2))
    expect((await shown('amina')).find(i => i.id === id(2))?.waiting).toBe(group)

    // Not through its comments, its thumbnail, a comment on it, or the request page either
    expect((await call('wanjiru', 'GET', `/albums/${ALBUM}/photos/${id(2)}/talk`)).status).toBe(404)
    expect((await page('wanjiru', '/thumb/' + id(2))).status).toBe(404)
    expect((await page('amina', '/thumb/' + id(2))).status).toBe(200)
    expect((await page('wanjiru', '/asks/' + group)).status).toBe(404)
    expect((await page('kamau', '/asks/' + group)).status).toBe(404)
    expect((await page('wanjiru', '/share/lake-key')).html).not.toContain(group)
    expect(noticesFor(WANJIRU)).toHaveLength(0)
  })

  it('stays visible when the person asking doesn\'t hide it', async () => {
    await ask('otieno', [id(2)], { hide: false })
    expect(await ids('wanjiru')).toContain(id(2))
    // …but nobody else can tell there's a request about it
    expect((await shown('wanjiru')).find(i => i.id === id(2))?.waiting).toBeUndefined()
  })

  it('only lets the right people answer', async () => {
    const { group } = await ask('otieno', [id(2)])
    for (const who of ['wanjiru', 'kamau']) expect((await call(who, 'POST', `/asks/${group}/decide`, { choice: 'out' })).status).toBe(404)
    expect((await call('otieno', 'POST', `/asks/${group}/decide`, { choice: 'out' })).status).toBe(403)
    // The album owner waits their turn
    expect((await call('daniel', 'POST', `/asks/${group}/decide`, { choice: 'out' })).status).toBe(409)
    expect((await call('amina', 'POST', `/asks/${group}/decide`, { choice: 'out', reply: 'Sure!' })).status).toBe(200)
    expect(immich.albums[0].assets).not.toContain(id(2))
    expect(immich.trashed).toEqual([]) // still in Amina's own library
    expect(noticesFor(OTIENO).at(-1)).toMatchObject({ title: 'Amina took it down', body: 'Sure!' })
    expect((await call('amina', 'POST', `/asks/${group}/decide`, { choice: 'keep' })).status).toBe(409)
  })

  it('deletes it completely when whoever added it says so', async () => {
    const { group } = await ask('otieno', [id(2)], { want: 'delete' })
    await call('amina', 'POST', `/asks/${group}/decide`, { choice: 'delete' })
    expect(immich.trashed).toEqual([id(2)])
  })

  it('works when someone who can only look agrees', async () => {
    const { group } = await ask('otieno', [id(4)])
    expect((await call('wanjiru', 'POST', `/asks/${group}/decide`, { choice: 'out' })).status).toBe(200)
    expect(immich.albums[0].assets).not.toContain(id(4))
  })

  it('goes to the album owner when the answer is no and that\'s not okay', async () => {
    const { group } = await ask('otieno', [id(2)])
    await call('amina', 'POST', `/asks/${group}/decide`, { choice: 'keep' })
    expect(await ids('wanjiru')).toContain(id(2)) // answered, so it's back while they talk
    expect((await call('amina', 'POST', `/asks/${group}/appeal`)).status).toBe(403)
    expect((await call('otieno', 'POST', `/asks/${group}/appeal`)).status).toBe(200)
    expect(noticesFor(DANIEL).at(-1)?.title).toBe('Otieno asked you to decide')
    expect((await call('daniel', 'POST', `/asks/${group}/decide`, { choice: 'delete' })).status).toBe(200)
    expect(immich.albums[0].assets).not.toContain(id(2))
    expect(immich.trashed).toEqual([]) // an owner can take it out, never delete a friend's file
  })

  it('makes the album owner\'s answer final', async () => {
    const { group } = await ask('otieno', [id(2)])
    await call('amina', 'POST', `/asks/${group}/decide`, { choice: 'keep' })
    await call('otieno', 'POST', `/asks/${group}/appeal`)
    await call('daniel', 'POST', `/asks/${group}/decide`, { choice: 'keep' })
    expect((await ask('otieno', [id(2)])).status).toBe(409)
  })

  it('moves on after three days without an answer', async () => {
    const { escalateOverdue } = await import('../src/living/takedowns')
    const { group } = await ask('otieno', [id(2)])
    expect(escalateOverdue(new Date(Date.now() + 2.9 * 86400e3))).toBe(0)
    expect(escalateOverdue(new Date(Date.now() + 3.1 * 86400e3))).toBe(1)
    expect((await call('daniel', 'POST', `/asks/${group}/decide`, { choice: 'out' })).status).toBe(200)
  })

  it('sends one private message to each person, and lets them answer photo by photo', async () => {
    const r = await ask('otieno', [id(1), id(2), id(6), id(3)])
    expect(r.body).toEqual({ url: '/asks', asked: 3, skipped: 1 }) // 3 is Otieno's own
    expect(noticesFor(AMINA)).toHaveLength(1)
    const group = noticesFor(AMINA)[0].url.replace('/asks/', '')
    // Daniel's photo isn't part of what Amina sees
    expect((await page('amina', '/asks/' + group)).html).not.toContain(id(1))
    await call('amina', 'POST', `/asks/${group}/decide`, { choice: 'out', remove: [id(6)] })
    expect(immich.albums[0].assets).toContain(id(2))
    expect(immich.albums[0].assets).not.toContain(id(6))
  })

  it('can be taken back, can\'t be repeated, and follows the album\'s rules', async () => {
    const { group } = await ask('otieno', [id(2)])
    expect((await ask('otieno', [id(2)])).status).toBe(409)
    expect((await call('amina', 'POST', `/asks/${group}/cancel`)).status).toBe(403)
    expect((await call('otieno', 'POST', `/asks/${group}/cancel`)).status).toBe(200)
    expect(noticesFor(AMINA)).toHaveLength(0) // hadn't gone out yet
    expect(await ids('wanjiru')).toContain(id(2))
    expect((await ask('otieno', [id(3)])).status).toBe(400)
    expect((await ask('kamau', [id(2)])).status).toBe(404)
    await call('daniel', 'PATCH', `/albums/${ALBUM}/rules`, { asks: false })
    expect((await ask('otieno', [id(2)])).status).toBe(403)
  })
})

describe('hiding a photo just for me', () => {
  it('changes nothing for anyone else, and comes back', async () => {
    await call('otieno', 'POST', `/albums/${ALBUM}/hidden`, { ids: [id(2)], hidden: true })
    expect(await ids('otieno')).not.toContain(id(2))
    expect(await ids('amina')).toContain(id(2))
    expect((await page('otieno', '/share/lake-key')).html).toContain('hidden just for you')
    await call('otieno', 'POST', `/albums/${ALBUM}/hidden`, { hidden: false })
    expect(await ids('otieno')).toContain(id(2))
  })
})

describe('looking for a photo', () => {
  const look = (to?: string) => call('otieno', 'POST', `/albums/${ALBUM}/lookups`, { text: 'All of us on the jetty', day: '', to })

  it('asks everyone, takes answers from the album, and says thanks', async () => {
    const { body: { id: q } } = await look()
    expect(noticesFor(AMINA)).toHaveLength(1)
    expect((await page('amina', '/share/lake-key')).html).toContain('All of us on the jetty')
    expect((await call('amina', 'POST', `/lookups/${q}/answers`, { ids: [id(77)] })).status).toBe(404)
    expect((await call('kamau', 'POST', `/lookups/${q}/answers`, { ids: [id(2)] })).status).toBe(404)
    expect((await call('amina', 'POST', `/lookups/${q}/answers`, { ids: [id(2)] })).status).toBe(200)
    expect((await page('otieno', '/looking/' + q)).html).toContain(id(2))
    expect((await page('otieno', '/whats-new')).html).toContain('/looking/' + q)
    expect((await page('wanjiru', '/whats-new')).html).not.toContain('/looking/' + q)
    expect((await call('amina', 'POST', `/lookups/${q}/close`, { found: true })).status).toBe(403)
    expect((await call('otieno', 'POST', `/lookups/${q}/close`, { found: true })).status).toBe(200)
    expect(noticesFor(AMINA).at(-1)?.title).toBe('Otieno says thanks!')
  })

  it('keeps a question for one person between the two of them', async () => {
    const { body: { id: q } } = await look(AMINA)
    expect(noticesFor(WANJIRU)).toHaveLength(0)
    expect((await page('wanjiru', '/share/lake-key')).html).not.toContain('All of us on the jetty')
    expect((await page('wanjiru', '/looking/' + q)).status).toBe(404)
    expect((await look(KAMAU)).status).toBe(400)
  })
})

describe('photos of you', () => {
  it('only looks in photos whose owner said yes', async () => {
    const { refreshFaces } = await import('../src/living/faces')
    const face = id(500)
    for (const n of [1, 5]) immich.assets.find(a => a.id === id(n))!.face = face
    immich.faceNames[face] = 'Otieno'
    const account = (u: string) => { const x = users.find(y => y.id === u)!; return { token: 'tok-' + u, userId: u, name: x.name, email: x.email, isAdmin: x.isAdmin } }

    await call('otieno', 'PATCH', '/faces', { finds: true })
    await refreshFaces(account(DANIEL), true)
    const yes = { ownerId: DANIEL, personId: face, answer: 'yes' }
    expect((await call('otieno', 'POST', '/faces/answer', yes)).status).toBe(404) // Daniel hasn't shared

    await call('daniel', 'PATCH', '/faces', { shares: true })
    await vi.waitFor(async () => expect((await call('otieno', 'POST', '/faces/answer', yes)).status).toBe(200))
    const mine = async () => (await page('otieno', '/share/lake-key?you=1')).html
    expect(await mine()).toContain(id(5))
    expect(await mine()).not.toContain(`"id":"${id(2)}"`)

    // Daniel changes their mind: it's all forgotten
    await call('daniel', 'PATCH', '/faces', { shares: false })
    expect(openDb().prepare('SELECT COUNT(*) AS n FROM face_index').get()).toEqual({ n: 0 })
    expect(openDb().prepare('SELECT COUNT(*) AS n FROM face_answers').get()).toEqual({ n: 0 })
  })
})

describe('notifications', () => {
  it('only accepts real push services, so it can\'t be pointed at the home network', async () => {
    const keys = { p256dh: 'BNc' + 'a'.repeat(80), auth: 'a'.repeat(22) }
    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://192.168.100.75/x', 'https://fcm.googleapis.com.evil.example/x', 'https://localhost/x']) {
      expect((await call('otieno', 'POST', '/push/devices', { endpoint, keys })).status, endpoint).toBe(400)
    }
    expect((await call('otieno', 'POST', '/push/devices', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys, tz: 'Africa/Nairobi' })).status).toBe(200)
  })

  it('waits for morning, sends each message once, and stops when you sign out', async () => {
    const { afterQuietHours, sendDue } = await import('../src/living/notices')
    const nairobi = (iso: string) => afterQuietHours(new Date(iso), 'Africa/Nairobi').toISOString()
    expect(nairobi('2026-12-14T09:00:00Z')).toBe('2026-12-14T09:00:00.000Z') // noon there
    expect(nairobi('2026-12-14T20:30:00Z')).toBe('2026-12-15T04:00:00.000Z') // 23:30 -> 07:00
    expect(nairobi('2026-12-14T23:30:00Z')).toBe('2026-12-15T04:00:00.000Z') // 02:30 -> 07:00

    const sent: string[] = []
    const send = async (_d: unknown, payload: string) => { sent.push(JSON.parse(payload).title) }
    const tomorrow = new Date(Date.now() + 86400e3)
    await ask('otieno', [id(2)])
    await sendDue(tomorrow, send)
    await sendDue(tomorrow, send)
    expect(sent).toEqual(['Otieno asked you about a photo'])

    await ask('otieno', [id(6)])
    openDb().prepare('DELETE FROM sessions WHERE user_id = ?').run(AMINA)
    await sendDue(tomorrow, send)
    expect(sent).toHaveLength(1)
  })

  it('never lets muting an album hide a request', async () => {
    await call('amina', 'PATCH', `/albums/${ALBUM}/mute`, { muted: true })
    await call('otieno', 'POST', `/albums/${ALBUM}/photos/${id(2)}/comments`, { text: 'Lovely' })
    expect(noticesFor(AMINA)).toHaveLength(0)
    await ask('otieno', [id(2)])
    expect(noticesFor(AMINA)).toHaveLength(1)
  })

  it('opens every page for someone in the album', async () => {
    await call('otieno', 'POST', `/albums/${ALBUM}/photos/${id(2)}/comments`, { text: 'Lovely' })
    for (const path of ['/whats-new', '/asks', '/notifications', '/you']) expect((await page('amina', path)).status, path).toBe(200)
    expect((await page('daniel', `/albums/${ALBUM}/requests`)).status).toBe(200)
    expect((await page('amina', `/albums/${ALBUM}/requests`)).status).not.toBe(200)
    expect((await page('', '/asks')).status).toBe(303)
  })
})
