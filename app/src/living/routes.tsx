import express from 'express'
import type { Account } from '../account/session'
import { sessionRef } from '../account/session'
import type { AlbumInfo } from '../account/access'
import { albumLinks } from '../attribution/db'
import { asyncHandler } from '../http'
import { log } from '../utils/log'
import { renderPage } from '../view/render'
import { AskPage, AsksPage, FindYouPage, HostPage, IsThisYouPage, LookingPage, NotificationsPage, PhotosOfYouPage, WhatsNewPage, YouAlbum } from '../view/living'
import { immichCall } from '../upload/immichAdmin'
import { AlbumView, feed, FeedItem } from './activity'
import { AlbumContext, albumOwners, AlbumRules, albumRules, requireMember, saveAlbumRules, UUID } from './album'
import { addComment, commentAlbum, deleteComment, editComment, photoTalk, restoreComment, setPaused, setSticker } from './comments'
import { answerFace, faceQuestions, faceSettings, forgetNotMe, hasSkipped, photosOf, refreshFaces, setFaceSettings } from './faces'
import { answerLookup, canSeeLookup, closeLookup, createLookup, getLookup, Lookup, passLookup } from './lookups'
import { isPushEndpoint, mutedAlbums, NOTICE_DEFAULTS, NoticeKind, noticePrefs, pushKeys, removeDevice, saveDevice, setMuted, setNoticePref } from './notices'
import { LivingError } from './rows'
import { Ask, askRole, asksFor, asksInAlbum, asksNeeding, cancelAsk, createAsks, decideAsk, getAsk, respondToKept, thankDecider, waitingIds } from './takedowns'
import { hiddenFrom, hideForMe, unhideForMe } from './visibility'
import { validTz, viewerTz } from './when'

/*
  The living album's pages and JSON API. Every handler starts from who is
  signed in and re-checks membership, role and visibility here; nothing the
  page sends is trusted.
*/

const me = (req: express.Request) => req.account as Account
const FEED_DAYS = 14

function idList (value: unknown, max: number): string[] {
  const ids = Array.isArray(value) ? [...new Set(value.map(String))].filter(id => UUID.test(id)) : []
  if (!ids.length || ids.length > max) throw new LivingError(400, `Pick between 1 and ${max} photos`)
  return ids
}

/** Membership plus "is this photo in the album, and may you see it?" */
async function requirePhoto (req: express.Request): Promise<{ ctx: AlbumContext, photo: string, owner: string }> {
  const ctx = await requireMember(me(req), req.params.id)
  const photo = req.params.photo
  const owners = await albumOwners(ctx.account, ctx.album.id, [photo])
  if (!owners.has(photo) || hiddenFrom(ctx.account, ctx.album.id).has(photo)) throw new LivingError(404, 'That photo isn\'t in this album any more')
  return { ctx, photo, owner: owners.get(photo) || '' }
}

function requireAsk (req: express.Request): Ask {
  const ask = getAsk(String(req.params.group))
  // Strangers can't tell a request they're not part of from one that never was
  if (!ask || !askRole(ask, me(req).userId)) throw new LivingError(404, 'Request not found')
  return ask
}

async function requireLookup (req: express.Request): Promise<{ ctx: AlbumContext, lookup: Lookup }> {
  const lookup = getLookup(Number(req.params.lookup))
  if (!lookup || !canSeeLookup(lookup, me(req).userId)) throw new LivingError(404, 'That question is gone')
  return { ctx: await requireMember(me(req), lookup.albumId), lookup }
}

async function commentContext (req: express.Request): Promise<{ ctx: AlbumContext, id: number }> {
  const id = Number(req.params.comment)
  const albumId = Number.isInteger(id) ? commentAlbum(id) : undefined
  if (!albumId) throw new LivingError(404, 'That comment is gone')
  return { ctx: await requireMember(me(req), albumId), id }
}

/** Run a handler and send what it returns; person-facing problems become { error }. */
function handle (fn: (req: express.Request) => unknown) {
  return asyncHandler(async (req, res) => {
    try {
      res.json(await fn(req as express.Request) ?? { ok: true })
    } catch (e) {
      if (e instanceof LivingError) {
        res.status(e.status).json({ error: e.message })
        return
      }
      if ((e as { status?: number }).status === 401) {
        res.status(401).json({ error: 'Please sign in again' })
        return
      }
      log.error('API error: ' + e)
      res.status(502).json({ error: 'Something went wrong. Try again.' })
    }
  })
}

/** Mounted inside /api, behind its sign-in and same-site checks. */
export function livingApi (): express.Router {
  const api = express.Router()

  // ----- comments and stickers ---------------------------------------------------

  api.get('/albums/:id/photos/:photo/talk', handle(async req => {
    const { ctx, photo } = await requirePhoto(req)
    return photoTalk(ctx, photo)
  }))
  api.post('/albums/:id/photos/:photo/comments', handle(async req => {
    const { ctx, photo, owner } = await requirePhoto(req)
    addComment(ctx, photo, owner, req.body?.text)
    return photoTalk(ctx, photo)
  }))
  api.post('/albums/:id/photos/:photo/stickers', handle(async req => {
    const { ctx, photo, owner } = await requirePhoto(req)
    setSticker(ctx, photo, owner, req.body?.kind, req.body?.on === true)
    return photoTalk(ctx, photo)
  }))
  api.patch('/comments/:comment', handle(async req => {
    const { ctx, id } = await commentContext(req)
    return editComment(ctx, id, req.body?.text)
  }))
  api.delete('/comments/:comment', handle(async req => {
    const { ctx, id } = await commentContext(req)
    deleteComment(ctx, id)
  }))
  api.post('/comments/:comment/restore', handle(async req => {
    const { ctx, id } = await commentContext(req)
    restoreComment(ctx, id)
  }))
  api.post('/albums/:id/comment-pauses', handle(async req => {
    const ctx = await requireMember(me(req), req.params.id)
    setPaused(ctx, String(req.body?.userId), req.body?.paused === true)
  }))

  // ----- hide just for me ------------------------------------------------------------

  api.post('/albums/:id/hidden', handle(async req => {
    const ctx = await requireMember(me(req), req.params.id)
    const all = req.body?.hidden === false && req.body?.ids === undefined
    const ids = all ? undefined : idList(req.body?.ids, 1000)
    if (req.body?.hidden === false) unhideForMe(ctx.account.userId, ctx.album.id, ids)
    else hideForMe(ctx.account.userId, ctx.album.id, ids as string[])
  }))

  // ----- asking for photos to come down --------------------------------------------------

  api.post('/albums/:id/asks', handle(async req => {
    const ctx = await requireMember(me(req), req.params.id)
    const ids = idList(req.body?.ids, 50)
    const hidden = hiddenFrom(ctx.account, ctx.album.id)
    if (ids.some(id => hidden.has(id))) throw new LivingError(404, 'That photo isn\'t in this album any more')
    const owners = await albumOwners(ctx.account, ctx.album.id, ids)
    const asks = createAsks(ctx, owners, { ids, want: req.body?.want, why: req.body?.why, note: req.body?.note, hide: req.body?.hide })
    const asked = asks.reduce((n, x) => n + x.photos.length, 0)
    return { url: asks.length === 1 ? '/asks/' + asks[0].id : '/asks', asked, skipped: ids.length - asked }
  }))
  api.post('/asks/:group/decide', handle(async req => {
    const ask = requireAsk(req)
    const choice = String(req.body?.choice || 'out')
    if (!['out', 'delete', 'keep'].includes(choice)) throw new LivingError(400, 'Pick what to do')
    const remove = choice === 'keep' ? [] : Array.isArray(req.body?.remove) ? req.body.remove.map(String) : waitingIds(ask)
    await decideAsk(me(req), ask, { remove, how: choice === 'delete' ? 'delete' : 'out', reply: req.body?.reply })
    return { url: '/asks/' + ask.id }
  }))
  api.post('/asks/:group/cancel', handle(req => cancelAsk(me(req), requireAsk(req))))
  api.post('/asks/:group/okay', handle(req => respondToKept(me(req), requireAsk(req), false)))
  api.post('/asks/:group/appeal', handle(req => respondToKept(me(req), requireAsk(req), true)))
  api.post('/asks/:group/hide', handle(req => {
    const ask = requireAsk(req)
    const kept = ask.photos.filter(p => p.status === 'kept').map(p => p.id)
    respondToKept(me(req), ask, false)
    hideForMe(me(req).userId, ask.albumId, kept)
  }))
  api.post('/asks/:group/thanks', handle(req => thankDecider(me(req), requireAsk(req))))

  api.patch('/albums/:id/rules', handle(async req => {
    const ctx = await requireMember(me(req), req.params.id)
    if (ctx.role !== 'owner') throw new LivingError(403, 'Only the album owner can change the rules')
    const rules = albumRules(ctx.album.id)
    for (const key of Object.keys(rules) as Array<keyof AlbumRules>) {
      if (typeof req.body?.[key] === 'boolean') rules[key] = req.body[key]
    }
    saveAlbumRules(ctx.album.id, rules)
    return rules
  }))

  // ----- looking for a photo -------------------------------------------------------------

  api.post('/albums/:id/lookups', handle(async req => {
    const ctx = await requireMember(me(req), req.params.id)
    return { id: createLookup(ctx, { text: req.body?.text, day: req.body?.day, to: req.body?.to }).id }
  }))
  api.post('/lookups/:lookup/answers', handle(async req => {
    const { ctx, lookup } = await requireLookup(req)
    const ids = idList(req.body?.ids, 20)
    const owners = await albumOwners(ctx.account, ctx.album.id, ids)
    const hidden = hiddenFrom(ctx.account, ctx.album.id)
    if (ids.some(id => !owners.has(id) || hidden.has(id))) throw new LivingError(404, 'That photo isn\'t in this album any more')
    answerLookup(ctx.account, lookup, ids)
  }))
  api.post('/lookups/:lookup/pass', handle(async req => passLookup(me(req).userId, (await requireLookup(req)).lookup)))
  api.post('/lookups/:lookup/close', handle(async req => closeLookup(me(req), (await requireLookup(req)).lookup, req.body?.found === true)))

  // ----- notifications ---------------------------------------------------------------------

  api.get('/push/key', handle(() => ({ key: pushKeys().publicKey })))
  api.post('/push/devices', handle(req => {
    const { endpoint, keys, tz } = req.body || {}
    const key = (v: unknown, max: number) => typeof v === 'string' && v.length <= max && /^[\w-]+=*$/.test(v)
    if (!isPushEndpoint(endpoint) || !key(keys?.p256dh, 120) || !key(keys?.auth, 60)) throw new LivingError(400, 'This browser can\'t get messages')
    saveDevice(me(req).userId, sessionRef(req.accountSid as string), { endpoint, p256dh: keys.p256dh, auth: keys.auth, tz: validTz(tz) || 'UTC' })
  }))
  api.delete('/push/devices', handle(req => removeDevice(me(req).userId, String(req.body?.endpoint))))
  api.patch('/notice-prefs', handle(req => {
    for (const kind of Object.keys(NOTICE_DEFAULTS) as NoticeKind[]) {
      if (typeof req.body?.[kind] === 'boolean') setNoticePref(me(req).userId, kind, req.body[kind])
    }
    return noticePrefs(me(req).userId)
  }))
  api.patch('/albums/:id/mute', handle(async req => {
    const ctx = await requireMember(me(req), req.params.id)
    setMuted(ctx.account.userId, ctx.album.id, req.body?.muted === true)
  }))

  // ----- photos of you ------------------------------------------------------------------------

  api.patch('/faces', handle(req => {
    const change: { finds?: boolean, shares?: boolean } = {}
    if (typeof req.body?.finds === 'boolean') change.finds = req.body.finds
    if (typeof req.body?.shares === 'boolean') change.shares = req.body.shares
    const now = setFaceSettings(me(req).userId, change)
    // Can take a while with many albums; the page doesn't wait for it
    if (change.finds || change.shares) refreshFaces(me(req), true)
    return now
  }))
  api.post('/faces/answer', handle(async req => {
    const { ownerId, personId, answer } = req.body || {}
    const albums = await albumsOf(me(req))
    // Only faces this person was actually shown
    if (!faceQuestions(me(req), albums.map(a => a.id)).some(q => q.ownerId === ownerId && q.personId === personId)) throw new LivingError(404, 'That face isn\'t here any more')
    answerFace(me(req).userId, ownerId, personId, answer === 'yes')
  }))
  api.post('/faces/ask-again', handle(req => forgetNotMe(me(req).userId)))

  return api
}

// ----- pages ----------------------------------------------------------------------------------------

async function albumsOf (account: Account): Promise<AlbumInfo[]> {
  const auth = { bearer: account.token }
  const [owned, shared] = await Promise.all([
    immichCall<AlbumInfo[]>('GET', '/albums?isOwned=true', undefined, auth),
    immichCall<AlbumInfo[]>('GET', '/albums?isOwned=false', undefined, auth)
  ])
  return [...owned, ...shared]
}

function albumPath (albumId: string): string | null {
  const link = albumLinks([albumId]).get(albumId)
  if (!link) return null
  return link.slug ? '/s/' + encodeURIComponent(link.slug) : '/share/' + link.shareKey
}

export function livingPages (notFound: (res: express.Response) => void): express.Router {
  const router = express.Router()

  /** Pages for signed-in people; everything else about them is per person, so never cached. */
  const page = (path: string, fn: (req: express.Request, res: express.Response, account: Account) => Promise<unknown> | unknown) => {
    router.get(path, asyncHandler(async (rq, rs) => {
      const req = rq as express.Request
      const res = rs as express.Response
      res.set('Cache-Control', 'no-store')
      if (!req.account) {
        res.redirect(303, '/login?next=' + encodeURIComponent(req.originalUrl))
        return
      }
      try {
        await fn(req, res, req.account)
      } catch (e) {
        if (e instanceof LivingError) return notFound(res)
        if ((e as { status?: number }).status === 401) return res.redirect(303, '/login?next=' + encodeURIComponent(req.originalUrl))
        throw e
      }
    }))
  }

  // Links in messages and the feed name the album, not its invite link, so they
  // keep working when the link changes
  page('/open/:id/:photo?', async (req, res, account) => {
    const { album } = await requireMember(account, req.params.id)
    const path = albumPath(album.id)
    if (!path) throw new LivingError(404, 'This album has no link')
    const photo = UUID.test(req.params.photo || '') ? '#' + req.params.photo : ''
    res.redirect(303, path + (req.query.talk === '1' ? '?talk=1' : '') + photo)
  })

  page('/whats-new', async (req, res, account) => {
    const only = String(req.query.album || '')
    const albums = only ? [(await requireMember(account, only)).album] : await albumsOf(account)
    const since = new Date(Date.now() - FEED_DAYS * 86400e3).toISOString()
    const items: FeedItem[] = []
    await Promise.all(albums.map(async album => {
      const view: AlbumView = { album, owners: await albumOwners(account, album.id), hidden: hiddenFrom(account, album.id) }
      items.push(...feed(account, view, since))
    }))
    const needs = asksNeeding(account.userId).filter(a => !only || a.albumId === only)
    res.send(renderPage(<WhatsNewPage
      account={account} tz={viewerTz(req)} needs={needs} manyAlbums={!only}
      items={items.sort((x, y) => y.at.localeCompare(x.at)).slice(0, 100)}
      albumName={only ? albums[0].albumName : undefined}
      back={only ? { href: '/open/' + only, label: 'Back to the album' } : { href: '/', label: 'All albums' }}/>))
  })

  page('/asks', (req, res, account) => {
    res.send(renderPage(<AsksPage account={account} asks={asksFor(account.userId)} tz={viewerTz(req)}/>))
  })
  page('/asks/:group', (req, res, account) => {
    const ask = requireAsk(req)
    res.send(renderPage(<AskPage account={account} ask={ask} role={askRole(ask, account.userId)!} tz={viewerTz(req)}/>))
  })
  page('/albums/:id/requests', async (req, res, account) => {
    const { album, role } = await requireMember(account, req.params.id)
    if (role !== 'owner') throw new LivingError(404, 'Not found')
    res.send(renderPage(<HostPage account={account} album={{ id: album.id, name: album.albumName }} asks={asksInAlbum(album.id)} rules={albumRules(album.id)} tz={viewerTz(req)}/>))
  })

  page('/looking/:lookup', async (req, res, account) => {
    const { ctx, lookup } = await requireLookup(req)
    if (lookup.asker.id !== account.userId) throw new LivingError(404, 'Not found')
    const hidden = hiddenFrom(account, ctx.album.id)
    const shown = { ...lookup, answers: lookup.answers.filter(x => !hidden.has(x.assetId)) }
    res.send(renderPage(<LookingPage account={account} lookup={shown} back={'/open/' + ctx.album.id}/>))
  })

  page('/notifications', async (_req, res, account) => {
    const muted = mutedAlbums(account.userId)
    const albums = (await albumsOf(account)).map(a => ({ id: a.id, name: a.albumName, muted: muted.has(a.id), roundUp: albumRules(a.id).roundUp }))
    res.send(renderPage(<NotificationsPage account={account} prefs={noticePrefs(account.userId)} albums={albums}/>))
  })

  page('/you', async (req, res, account) => {
    const settings = faceSettings(account.userId)
    if (!settings.finds) {
      res.send(renderPage(<FindYouPage account={account} shares={settings.shares}/>))
      return
    }
    refreshFaces(account)
    const albums = await albumsOf(account)
    const questions = faceQuestions(account, albums.map(a => a.id))
    if (questions.length && req.query.done !== '1') {
      res.send(renderPage(<IsThisYouPage account={account} questions={questions}/>))
      return
    }
    const mine: YouAlbum[] = []
    for (const album of albums) {
      const found = photosOf(account.userId, album)
      if (!found.size) continue
      const owners = await albumOwners(account, album.id)
      const hidden = hiddenFrom(account, album.id)
      const photos = [...owners.keys()].filter(id => found.has(id) && !hidden.has(id))
      if (!photos.length) continue
      const url = albumPath(album.id)
      mine.push({ id: album.id, name: album.albumName, photos, url, download: url && url + '/download' })
    }
    res.send(renderPage(<PhotosOfYouPage
      account={account} albums={mine} questions={questions.length} shares={settings.shares}
      looking={!settings.indexedAt} answered={hasSkipped(account.userId)}/>))
  })

  return router
}
