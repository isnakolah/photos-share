import express from 'express'
import QRCode from 'qrcode'
import { apiUrl, getShareByKey, invalidateAllShares, invalidateShare, isKey } from '../immich'
import { renderPage } from '../view/render'
import { AuthPage, InviteInfo, MessagePage } from '../view/auth'
import { AlbumCard, Home } from '../view/home'
import { PasswordPage } from '../view/account'
import { log } from '../utils/log'
import { asyncHandler } from '../http'
import { albumLinks, forgetAlbumLink, markDeleted, rememberAlbumLink, rememberMomentoDraft } from '../attribution/db'
import { listMomentoProjects, momentoConfigured, MomentoError, openMomentoDraft } from '../momento/client'
import { immichCall } from '../upload/immichAdmin'
import { albumOwners, forgetAlbumOwners } from '../living/album'
import { recordJoin } from '../living/activity'
import { forgetAlbum } from '../living/lookups'
import { livingApi, livingPages } from '../living/routes'
import { photosGone } from '../living/takedowns'
import { isWaitingHidden } from '../living/visibility'
import { clientIp } from '../upload/validate'
import { KeyType, SharedLink } from '../types'
import { AlbumInfo, albumForUser, albumOwner, albumPeople, forgetAlbumAccess, GateViews, roleIn } from './access'
import {
  Account,
  COOKIE_NAME,
  createSession,
  deleteOtherSessions,
  deleteSession,
  loginAllowed,
  recordLoginFailure,
  recordSignup,
  signupAllowed
} from './session'

/*
  Accounts: sign in, create an account from an invite, the albums home page,
  and the small JSON API the pages use (create album, invite settings).
*/

interface ImmichAlbumListItem extends AlbumInfo {
  updatedAt?: string
}

interface ImmichSharedLink {
  id: string
  key: string
  slug: string | null
  allowUpload: boolean
  allowDownload: boolean
  album?: { id: string }
}

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Only same-site paths are allowed as post-login destinations. */
export function safeNext (next: unknown): string {
  const s = String(next || '')
  return s.startsWith('/') && !s.startsWith('//') && !s.startsWith('/\\') ? s : '/'
}

function ipOf (req: express.Request): string {
  return clientIp({ get: (h: string) => (req.headers[h] as string) || null }, req.socket.remoteAddress || '')
}

function setSidCookie (res: express.Response, sid: string, maxAgeMs: number) {
  res.cookie(COOKIE_NAME, sid, {
    httpOnly: true,
    secure: process.env.COOKIE_INSECURE !== 'true',
    // Lax, not Strict: people arrive from invite links in WhatsApp etc.
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeMs
  })
}

export function publicBase (req: express.Request): string {
  return (process.env.PUBLIC_BASE_URL || (req.protocol + '://' + req.headers.host)).replace(/\/+$/, '')
}

export function linkPath (link: { key: string, slug?: string | null }): string {
  return link.slug ? '/s/' + encodeURIComponent(link.slug) : '/share/' + link.key
}

async function inviteInfo (link: SharedLink, key: string, keyType: KeyType): Promise<InviteInfo> {
  const album = link.album as (SharedLink['album'] & Partial<Pick<AlbumInfo, 'albumUsers'>>) | undefined
  // Share-link lookups hide album members, so ask with the host's key
  let ownerName = albumOwner(album)?.name
  if (!ownerName && album?.id) {
    ownerName = await immichCall<AlbumInfo>('GET', '/albums/' + album.id + '?withoutAssets=true')
      .then(a => albumOwner(a)?.name).catch(() => undefined)
  }
  return {
    albumName: album?.albumName || link.description || 'A shared album',
    ownerName: ownerName || process.env.OWNER_NAME || 'A friend',
    count: album?.assetCount ?? link.assets?.length ?? 0,
    key,
    keyType: keyType === KeyType.slug ? 'slug' : 'key'
  }
}

/** Views the album gate renders (invite, not found, join failed). */
export const gateViews: GateViews = {
  invite: (req, res, link) => {
    const m = req.path.match(/^\/(share|s)\/([\w-]+)/)
    const keyType = m?.[1] === 's' ? KeyType.slug : KeyType.key
    inviteInfo(link, m?.[2] || link.key, keyType).then(invite => {
      res.set('Cache-Control', 'no-store')
      res.send(renderPage(<AuthPage next={req.path} invite={invite} tab={req.query.tab === 'login' ? 'login' : 'signup'}/>))
    }).catch(() => res.status(500).end())
  },
  notFound: (_req, res) => {
    res.status(404).set('Cache-Control', 'no-store').send(renderPage(
      <MessagePage sticker="Link not found" title="This link doesn't open anything"
                   body="It may have been switched off or typed wrong. Ask whoever sent it for a fresh one."
                   action={{ href: '/', label: 'Go to your albums' }}/>))
  },
  joinFailed: (_req, res) => {
    res.status(403).set('Cache-Control', 'no-store').send(renderPage(
      <MessagePage sticker="Hmm" title="You couldn't be added to this album"
                   body="Something went wrong on our side. Try opening the link again in a minute."
                   action={{ href: '/', label: 'Go to your albums' }}/>))
  }
}

export function notFoundPage (res: express.Response): void {
  gateViews.notFound({} as express.Request, res)
}

interface SignedIn {
  account: Account
  // The host reset this password in Immich; ask for a new one before carrying on
  mustChangePassword: boolean
}

async function signIn (email: string, password: string): Promise<SignedIn | null> {
  const r = await fetch(apiUrl() + '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  })
  if (!r.ok) return null
  const b = await r.json() as {
    accessToken: string, userId: string, name: string, userEmail: string, isAdmin: boolean, shouldChangePassword?: boolean
  }
  return {
    account: { token: b.accessToken, userId: b.userId, name: b.name || email, email: b.userEmail || email, isAdmin: !!b.isAdmin },
    mustChangePassword: !!b.shouldChangePassword
  }
}

/** The change-password page, keeping `next` so people end up where they were going. */
function passwordPath (next: string, required = false): string {
  return '/account/password?' + new URLSearchParams({ ...(required ? { required: '1' } : {}), next }).toString()
}

export function accountRouter (): express.Router {
  const router = express.Router()
  const noStore = (_req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.set('Cache-Control', 'no-store')
    next()
  }

  // ----- auth pages -----------------------------------------------------------

  router.get('/login', noStore, (req, res) => {
    if (req.account) {
      res.redirect(303, safeNext(req.query.next))
      return
    }
    res.send(renderPage(<AuthPage next={safeNext(req.query.next)} tab="login"/>))
  })

  // Old owner area URL
  router.get('/owner', (_req, res) => { res.redirect(301, '/') })

  /** Re-render the invite (or plain sign-in) page with an error message. */
  const authError = async (req: express.Request, res: express.Response, status: number, tab: 'signup' | 'login', error: string) => {
    const next = safeNext(req.body?.next)
    let invite: InviteInfo | undefined
    const m = next.match(/^\/(share|s)\/([\w-]+)\/?$/)
    if (m) {
      const keyType = m[1] === 's' ? KeyType.slug : KeyType.key
      const share = await getShareByKey(m[2], undefined, keyType).catch(() => null)
      if (share?.valid && share.link?.album) invite = await inviteInfo(share.link, m[2], keyType)
    }
    res.status(status).set('Cache-Control', 'no-store').send(renderPage(
      <AuthPage next={next} invite={invite} tab={tab} error={error}
                values={{ name: String(req.body?.name || ''), email: String(req.body?.email || '') }}/>))
  }

  router.post('/login', noStore, asyncHandler(async (req, res) => {
    const ip = ipOf(req)
    if (!loginAllowed(ip)) {
      await authError(req, res, 429, 'login', 'Too many tries. Wait 15 minutes, then try again.')
      return
    }
    const email = String(req.body?.email || '').trim().toLowerCase()
    const signedIn = await signIn(email, String(req.body?.password || ''))
    if (!signedIn) {
      recordLoginFailure(ip)
      log.warn('Sign-in failed for ' + email + ' from ' + ip)
      await authError(req, res, 401, 'login', 'That email and password don\'t match.')
      return
    }
    const { sid, maxAgeMs } = createSession(signedIn.account)
    setSidCookie(res, sid, maxAgeMs)
    log('Signed in: ' + email + ' from ' + ip + (signedIn.mustChangePassword ? ' (must change password)' : ''))
    const next = safeNext(req.body?.next)
    res.redirect(303, signedIn.mustChangePassword ? passwordPath(next, true) : next)
  }))

  router.post('/signup', noStore, asyncHandler(async (req, res) => {
    const ip = ipOf(req)
    const name = String(req.body?.name || '').replace(/\s+/g, ' ').trim().slice(0, 40)
    const email = String(req.body?.email || '').trim().toLowerCase()
    const password = String(req.body?.password || '')
    const inviteKey = String(req.body?.invite || '')
    const inviteType = req.body?.inviteType === 'slug' ? KeyType.slug : KeyType.key

    if (!signupAllowed(ip)) {
      await authError(req, res, 429, 'signup', 'Too many new accounts from this network today. Try again tomorrow.')
      return
    }
    // Accounts can only be created from a valid invite
    const share = isKey(inviteKey) ? await getShareByKey(inviteKey, undefined, inviteType).catch(() => null) : null
    if (!share?.valid || !share.link?.album?.id) {
      await authError(req, res, 403, 'signup', 'This invite link no longer works. Ask for a new one.')
      return
    }
    if (!name) return authError(req, res, 400, 'signup', 'Add your name so friends know who you are.')
    if (!EMAIL_RE.test(email)) return authError(req, res, 400, 'signup', 'That email address doesn\'t look right.')
    if (password.length < 8) return authError(req, res, 400, 'signup', 'Use a password with at least 8 characters.')

    try {
      await immichCall('POST', '/admin/users', {
        email,
        password,
        name,
        shouldChangePassword: false,
        quotaSizeInBytes: process.env.FRIEND_QUOTA_GB ? Number(process.env.FRIEND_QUOTA_GB) * 1024 ** 3 : null
      })
    } catch (e) {
      const status = (e as { status?: number }).status
      if (status === 400 || status === 409) {
        await authError(req, res, 409, 'login', 'You already have an account with that email. Sign in instead.')
        return
      }
      log.error('Sign-up failed for ' + email + ': ' + e)
      await authError(req, res, 502, 'signup', 'Couldn\'t create your account just now. Try again in a minute.')
      return
    }
    recordSignup(ip)
    const signedIn = await signIn(email, password)
    if (!signedIn) {
      await authError(req, res, 502, 'login', 'Your account is ready. Sign in to continue.')
      return
    }
    const { sid, maxAgeMs } = createSession(signedIn.account)
    setSidCookie(res, sid, maxAgeMs)
    log('New account: ' + email + ' (' + name + ') from ' + ip + ' via album ' + share.link.album.id)
    // The album gate adds them to the album when they land on the invite
    res.redirect(303, safeNext(req.body?.next))
  }))

  router.post('/logout', asyncHandler(async (req, res) => {
    const session = deleteSession(req.accountSid)
    if (session) {
      await fetch(apiUrl() + '/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + session.token } }).catch(() => {})
    }
    res.clearCookie(COOKIE_NAME, { path: '/' })
    res.redirect(303, '/login')
  }))

  // ----- change password ----------------------------------------------------------

  router.get('/account/password', noStore, (req, res) => {
    if (!req.account) {
      res.redirect(303, '/login?next=' + encodeURIComponent(req.originalUrl))
      return
    }
    res.send(renderPage(<PasswordPage account={req.account} next={safeNext(req.query.next)}
                                      required={req.query.required === '1'} changed={req.query.changed === '1'}/>))
  })

  /**
   * Done with the person's own token, so Immich checks the current password
   * itself and the host's API key is never involved. Immich then signs out
   * their other devices and clears shouldChangePassword.
   */
  router.post('/account/password', noStore, asyncHandler(async (req, res) => {
    const account = req.account
    if (!account) {
      res.redirect(303, '/login')
      return
    }
    const next = safeNext(req.body?.next)
    const required = req.body?.required === '1'
    const ip = ipOf(req)
    const fail = (status: number, error: string) => {
      res.status(status).send(renderPage(<PasswordPage account={account} next={next} required={required} error={error}/>))
    }
    // Shares the sign-in throttle: a borrowed session shouldn't allow guessing
    if (!loginAllowed(ip)) return fail(429, 'Too many tries. Wait 15 minutes, then try again.')
    const current = String(req.body?.current || '')
    const password = String(req.body?.password || '')
    if (password.length < 8) return fail(400, 'Use a new password with at least 8 characters.')
    if (password !== String(req.body?.confirm || '')) return fail(400, 'The two new passwords don\'t match.')
    if (password === current) return fail(400, 'Pick a password that\'s different from the old one.')
    try {
      await immichCall('POST', '/auth/change-password', { password: current, newPassword: password }, { bearer: account.token })
    } catch (e) {
      const status = (e as { status?: number }).status
      if (status === 400) {
        recordLoginFailure(ip)
        return fail(400, required ? 'That isn\'t the password you were given.' : 'Your current password isn\'t right.')
      }
      if (status === 401) {
        deleteSession(req.accountSid)
        res.redirect(303, '/login?next=' + encodeURIComponent(passwordPath(next)))
        return
      }
      log.error('Password change failed for ' + account.email + ': ' + e)
      return fail(502, 'Couldn\'t change your password just now. Try again in a minute.')
    }
    const ended = deleteOtherSessions(account.userId, req.accountSid)
    log(`Password changed: ${account.email} from ${ip}${ended ? ` (${ended} other sessions ended)` : ''}`)
    res.redirect(303, '/account/password?' + new URLSearchParams({ changed: '1', next }).toString())
  }))

  // ----- home -------------------------------------------------------------------

  router.get('/', noStore, asyncHandler(async (req, res) => {
    const account = req.account
    if (!account) {
      res.redirect(303, '/login')
      return
    }
    const auth = { bearer: account.token }
    let owned: ImmichAlbumListItem[] = []
    let shared: ImmichAlbumListItem[] = []
    try {
      [owned, shared] = await Promise.all([
        immichCall<ImmichAlbumListItem[]>('GET', '/albums?isOwned=true', undefined, auth),
        immichCall<ImmichAlbumListItem[]>('GET', '/albums?isOwned=false', undefined, auth)
      ])
    } catch (e) {
      if ((e as { status?: number }).status === 401) {
        deleteSession(req.accountSid)
        res.redirect(303, '/login')
        return
      }
      throw e
    }
    // Refresh invite links for the albums this person owns
    if (owned.length) {
      const links = await immichCall<ImmichSharedLink[]>('GET', '/shared-links', undefined, auth).catch(() => [])
      for (const l of links) if (l.album?.id) rememberAlbumLink(l.album.id, l.key, l.slug)
    }
    const links = albumLinks([...owned, ...shared].map(a => a.id))
    const card = (a: ImmichAlbumListItem): AlbumCard => {
      const link = links.get(a.id)
      const ownerName = albumOwner(a)?.name || 'A friend'
      return {
        id: a.id,
        name: a.albumName,
        count: a.assetCount,
        ownerName,
        cover: a.albumThumbnailAssetId && !isWaitingHidden(account, a.albumThumbnailAssetId) ? '/thumb/' + a.albumThumbnailAssetId : null,
        url: link ? linkPath({ key: link.shareKey, slug: link.slug }) : null,
        memberNames: albumPeople(a).map(u => u.name)
      }
    }
    const byRecent = (x: ImmichAlbumListItem, y: ImmichAlbumListItem) => String(y.updatedAt || '').localeCompare(String(x.updatedAt || ''))
    res.send(renderPage(
      <Home account={account} owned={owned.sort(byRecent).map(card)} shared={shared.sort(byRecent).map(card)} canCreate={account.isAdmin}/>
    ))
  }))

  // Single photos for covers, the feed and requests, fetched with the viewer's
  // own token (private to them). Photos waiting on a request stay hidden here too.
  router.get('/thumb/:id', asyncHandler(async (req, res) => {
    if (!req.account || !/^[0-9a-f-]{36}$/.test(req.params.id) || isWaitingHidden(req.account, req.params.id)) {
      res.status(404).end()
      return
    }
    const r = await fetch(apiUrl() + '/assets/' + req.params.id + '/thumbnail?size=' + (req.query.size === 'preview' ? 'preview' : 'thumbnail'), {
      headers: { Authorization: 'Bearer ' + req.account.token }
    })
    if (!r.ok) {
      res.status(404).end()
      return
    }
    res.set('Content-Type', r.headers.get('content-type') || 'image/webp')
    res.set('Cache-Control', 'private, max-age=3600')
    res.send(Buffer.from(await r.arrayBuffer()))
  }))

  // ----- JSON API -----------------------------------------------------------------

  const api = express.Router()
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (!req.account) {
      res.status(401).json({ error: 'Please sign in again' })
      return
    }
    // Cross-site forms can't set custom headers
    if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'photos-share') {
      res.status(403).json({ error: 'Bad request' })
      return
    }
    next()
  })

  const failed = (res: express.Response, e: unknown) => {
    if ((e as { status?: number }).status === 401) {
      res.status(401).json({ error: 'Please sign in again' })
      return
    }
    log.error('API error: ' + e)
    res.status(502).json({ error: 'Something went wrong. Try again.' })
  }

  // Create an album together with its invite link, then open it
  api.post('/albums', asyncHandler(async (req, res) => {
    const account = req.account as Account
    if (!account.isAdmin) {
      res.status(403).json({ error: 'Only the host can create albums' })
      return
    }
    const name = String(req.body?.name || '').trim().slice(0, 120)
    if (!name) {
      res.status(400).json({ error: 'Give the album a name' })
      return
    }
    try {
      const auth = { bearer: account.token }
      const album = await immichCall<{ id: string }>('POST', '/albums', { albumName: name }, auth)
      const link = await immichCall<ImmichSharedLink>('POST', '/shared-links', {
        type: 'ALBUM', albumId: album.id, allowUpload: true, allowDownload: true, showMetadata: true
      }, auth)
      rememberAlbumLink(album.id, link.key, link.slug)
      res.json({ id: album.id, url: linkPath(link) })
    } catch (e) { failed(res, e) }
  }))

  // Invite settings: who can add/download, and the short link
  api.post('/albums/:id/invite', asyncHandler(async (req, res) => {
    const account = req.account as Account
    const albumId = req.params.id
    const album = await albumForUser(account, albumId)
    if (roleIn(album, account.userId) !== 'owner') {
      res.status(403).json({ error: 'Only the album owner can change the invite' })
      return
    }
    const slug = String(req.body?.slug ?? '').trim().toLowerCase()
    if (slug && !SLUG_RE.test(slug)) {
      res.status(400).json({ error: 'Short link: 3 to 40 lowercase letters, numbers or dashes' })
      return
    }
    const settings = {
      allowUpload: req.body?.allowUpload !== false,
      allowDownload: req.body?.allowDownload !== false,
      showMetadata: true,
      slug: slug || null
    }
    try {
      const auth = { bearer: account.token }
      const links = await immichCall<ImmichSharedLink[]>('GET', '/shared-links?albumId=' + encodeURIComponent(albumId), undefined, auth)
      const existing = links.find(l => l.album?.id === albumId)
      const link = existing
        ? await immichCall<ImmichSharedLink>('PATCH', '/shared-links/' + existing.id, settings, auth)
        : await immichCall<ImmichSharedLink>('POST', '/shared-links', { type: 'ALBUM', albumId, ...settings }, auth)
      rememberAlbumLink(albumId, link.key, link.slug)
      invalidateShare(link.key, link.slug, existing?.key, existing?.slug)
      const url = publicBase(req) + linkPath(link)
      const qrSvg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
      res.json({ url, path: linkPath(link), qrSvg, slug: link.slug, allowUpload: link.allowUpload, allowDownload: link.allowDownload })
    } catch (e) {
      if (String(e).includes('-> 400') && slug) {
        res.status(400).json({ error: 'That short link is taken. Try another.' })
        return
      }
      failed(res, e)
    }
  }))

  // ----- album management -------------------------------------------------------

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

  /**
   * Delete photos from an album. Your own photos go to Immich's trash
   * (restorable for 30 days). Admins and the album owner can also take other
   * people's photos out of the album; Immich doesn't let anyone delete
   * another user's files, so those stay in their owner's account. Everyone
   * else can only delete what they added. Ownership is checked here, never
   * trusted from the page.
   */
  api.post('/albums/:id/assets/delete', asyncHandler(async (req, res) => {
    const account = req.account as Account
    const albumId = req.params.id
    const role = roleIn(await albumForUser(account, albumId), account.userId)
    if (!role) {
      res.status(404).json({ error: 'Album not found' })
      return
    }
    const ids = Array.isArray(req.body?.ids) ? [...new Set((req.body.ids as unknown[]).map(String))].filter(id => UUID.test(id)) : []
    if (!ids.length || ids.length > 1000) {
      res.status(400).json({ error: 'Pick between 1 and 1000 photos' })
      return
    }
    const auth = { bearer: account.token }
    try {
      forgetAlbumOwners(albumId)
      const owners = await albumOwners(account, albumId)
      const trash: string[] = []
      const remove: string[] = []
      const refused: string[] = []
      for (const id of ids) {
        const owner = owners.get(id)
        if (!owner) refused.push(id) // not in this album
        else if (owner === account.userId) trash.push(id)
        else if (account.isAdmin || role === 'owner') remove.push(id)
        else refused.push(id)
      }
      if (trash.length) await immichCall('DELETE', '/assets', { ids: trash, force: false }, auth)
      if (remove.length) await immichCall('DELETE', '/albums/' + albumId + '/assets', { ids: remove }, auth)
      markDeleted([...trash, ...remove])
      invalidateAllShares()
      photosGone(albumId, trash, true, account)
      photosGone(albumId, remove, false, account)
      log(`${account.email} deleted from album ${albumId}: ${trash.length} trashed, ${remove.length} removed, ${refused.length} refused`)
      res.json({ trashed: trash, removed: remove, refused })
    } catch (e) { failed(res, e) }
  }))

  // Rename an album (owner only)
  api.patch('/albums/:id', asyncHandler(async (req, res) => {
    const account = req.account as Account
    if (roleIn(await albumForUser(account, req.params.id), account.userId) !== 'owner') {
      res.status(403).json({ error: 'Only the album owner can rename it' })
      return
    }
    const name = String(req.body?.name || '').trim().slice(0, 120)
    if (!name) {
      res.status(400).json({ error: 'Give the album a name' })
      return
    }
    try {
      await immichCall('PATCH', '/albums/' + req.params.id, { albumName: name }, { bearer: account.token })
      forgetAlbumAccess(account.userId, req.params.id)
      invalidateAllShares()
      res.json({ name })
    } catch (e) { failed(res, e) }
  }))

  /**
   * Delete an album (owner only). Photos stay in their owners' accounts
   * unless `trashMine` is set, which also moves the owner's own photos in it
   * to the trash. Friends' photos are never touched.
   */
  api.post('/albums/:id/delete', asyncHandler(async (req, res) => {
    const account = req.account as Account
    const albumId = req.params.id
    if (roleIn(await albumForUser(account, albumId), account.userId) !== 'owner') {
      res.status(403).json({ error: 'Only the album owner can delete it' })
      return
    }
    const auth = { bearer: account.token }
    try {
      let trashed = 0
      if (req.body?.trashMine === true) {
        forgetAlbumOwners(albumId)
        const mine = [...(await albumOwners(account, albumId)).entries()].filter(([, owner]) => owner === account.userId).map(([id]) => id)
        for (let i = 0; i < mine.length; i += 500) {
          await immichCall('DELETE', '/assets', { ids: mine.slice(i, i + 500), force: false }, auth)
        }
        photosGone(albumId, mine, true, account)
        trashed = mine.length
      }
      await immichCall('DELETE', '/albums/' + albumId, undefined, auth)
      forgetAlbumLink(albumId)
      forgetAlbum(albumId)
      forgetAlbumAccess(account.userId, albumId)
      invalidateAllShares()
      log(`${account.email} deleted album ${albumId} (${trashed} own photos to trash)`)
      res.json({ url: '/', trashed })
    } catch (e) { failed(res, e) }
  }))

  // ----- album people (owner only) ------------------------------------------------

  const requireOwner = async (req: express.Request, res: express.Response): Promise<Account | null> => {
    const account = req.account as Account
    if (roleIn(await albumForUser(account, req.params.id), account.userId) !== 'owner') {
      res.status(403).json({ error: 'Only the album owner can manage people' })
      return null
    }
    return account
  }

  // Members of the album, plus everyone else with an account who could be added
  api.get('/albums/:id/people', asyncHandler(async (req, res) => {
    const account = await requireOwner(req, res)
    if (!account) return
    try {
      const auth = { bearer: account.token }
      forgetAlbumAccess(account.userId, req.params.id)
      const [album, users] = await Promise.all([
        albumForUser(account, req.params.id),
        immichCall<Array<{ id: string, name: string, email: string }>>('GET', '/users', undefined, auth)
      ])
      const members = (album?.albumUsers || []).map(u => ({ id: u.user.id, name: u.user.name, role: u.role }))
      const memberIds = new Set(members.map(m => m.id))
      res.json({
        members: [...members.filter(m => m.role === 'owner'), ...members.filter(m => m.role !== 'owner')],
        others: users.filter(u => !memberIds.has(u.id)).map(u => ({ id: u.id, name: u.name, email: u.email }))
          .sort((a, b) => a.name.localeCompare(b.name))
      })
    } catch (e) { failed(res, e) }
  }))

  const ROLES = new Set(['editor', 'viewer'])

  // Add people who already have an account (no invite link needed), in one go.
  // Takes { userIds: [...] } or, from older pages, { userId }.
  api.post('/albums/:id/people', asyncHandler(async (req, res) => {
    const account = await requireOwner(req, res)
    if (!account) return
    const raw: unknown[] = Array.isArray(req.body?.userIds) ? req.body.userIds : [req.body?.userId]
    const userIds = [...new Set(raw.map(String))].filter(id => id !== account.userId)
    const role = String(req.body?.role || 'editor')
    if (!userIds.length || userIds.length > 100 || !userIds.every(id => UUID.test(id)) || !ROLES.has(role)) {
      res.status(400).json({ error: 'Pick who to add and what they can do' })
      return
    }
    try {
      await immichCall('PUT', '/albums/' + req.params.id + '/users', {
        albumUsers: userIds.map(userId => ({ userId, role }))
      }, { bearer: account.token })
      for (const id of userIds) forgetAlbumAccess(id, req.params.id)
      forgetAlbumAccess(account.userId, req.params.id)
      const added = (await albumForUser(account, req.params.id))?.albumUsers.filter(u => userIds.includes(u.user.id)) || []
      for (const u of added) recordJoin(req.params.id, u.user.id, u.user.name)
      log(`${account.email} added ${userIds.join(', ')} to album ${req.params.id} as ${role}`)
      res.json({ added: userIds.length })
    } catch (e) { failed(res, e) }
  }))

  // Change what someone can do: 'editor' (add photos) or 'viewer' (view only)
  api.patch('/albums/:id/people/:userId', asyncHandler(async (req, res) => {
    const account = await requireOwner(req, res)
    if (!account) return
    const role = String(req.body?.role || '')
    if (!UUID.test(req.params.userId) || !ROLES.has(role) || req.params.userId === account.userId) {
      res.status(400).json({ error: 'That change isn\'t possible' })
      return
    }
    try {
      await immichCall('PUT', '/albums/' + req.params.id + '/user/' + req.params.userId, { role }, { bearer: account.token })
      forgetAlbumAccess(req.params.userId, req.params.id)
      forgetAlbumAccess(account.userId, req.params.id)
      res.json({ ok: true })
    } catch (e) { failed(res, e) }
  }))

  // Remove someone from the album: they stop seeing it straight away
  api.delete('/albums/:id/people/:userId', asyncHandler(async (req, res) => {
    const account = await requireOwner(req, res)
    if (!account) return
    if (!UUID.test(req.params.userId) || req.params.userId === account.userId) {
      res.status(400).json({ error: 'You can\'t remove yourself from your own album' })
      return
    }
    try {
      await immichCall('DELETE', '/albums/' + req.params.id + '/user/' + req.params.userId, undefined, { bearer: account.token })
      forgetAlbumAccess(req.params.userId, req.params.id)
      forgetAlbumAccess(account.userId, req.params.id)
      log(`${account.email} removed ${req.params.userId} from album ${req.params.id}`)
      res.json({ ok: true })
    } catch (e) { failed(res, e) }
  }))

  // ----- Momento (album designer) --------------------------------------------------

  // An album is a collection of photos that can seed any number of Momento
  // projects (admins only). Momento links to the photos in Immich instead of
  // copying them, so every project shares the same stored photos.
  const momentoAlbum = async (req: express.Request, res: express.Response) => {
    const account = req.account as Account
    if (!account.isAdmin) {
      res.status(403).json({ error: 'Only the host can open albums in Momento' })
      return undefined
    }
    if (!momentoConfigured()) {
      res.status(503).json({ error: 'Momento isn\'t connected yet' })
      return undefined
    }
    const albumId = req.params.id
    const album = UUID.test(albumId) ? await albumForUser(account, albumId) : undefined
    if (!album) {
      res.status(404).json({ error: 'Album not found' })
      return undefined
    }
    return { account, albumId, album, ownerEmail: process.env.MOMENTO_OWNER_EMAIL || account.email }
  }

  api.get('/albums/:id/momento/projects', asyncHandler(async (req, res) => {
    const ctx = await momentoAlbum(req, res)
    if (!ctx) return
    try {
      const projects = await listMomentoProjects({ albumId: ctx.albumId, ownerEmail: ctx.ownerEmail })
      res.json({
        projects: projects.map(p => ({
          id: p.draftId, title: p.title, updatedAt: p.updatedAt, photoCount: p.photoCount, coverUrl: p.coverUrl, url: p.workspaceUrl
        }))
      })
    } catch (e) {
      res.status(502).json({ error: e instanceof MomentoError ? e.message : 'Couldn\'t load your Momento projects. Try again.' })
    }
  }))

  // Open a project: { draftId } reopens that one (pulling in new photos),
  // { fresh: true, title? } starts a new one, and neither reopens the latest.
  api.post('/albums/:id/momento', asyncHandler(async (req, res) => {
    const ctx = await momentoAlbum(req, res)
    if (!ctx) return
    const draftId = typeof req.body?.draftId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(req.body.draftId) ? req.body.draftId : undefined
    const title = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 200) : ctx.album.albumName
    try {
      const result = await openMomentoDraft({
        albumId: ctx.albumId,
        ownerEmail: ctx.ownerEmail,
        title,
        fresh: req.body?.fresh === true,
        draftId
      })
      rememberMomentoDraft(ctx.albumId, result.draftId, result.workspaceUrl)
      log(`${ctx.account.email} opened album ${ctx.albumId} in Momento (${result.existed ? 'existing' : 'new'} project, ${result.imported} photos)`)
      res.json({ url: result.workspaceUrl, existed: result.existed, imported: result.imported, skippedVideos: result.skippedVideos })
    } catch (e) {
      const message = e instanceof MomentoError ? e.message : 'Momento couldn\'t open this album. Try again.'
      res.status(e instanceof MomentoError && e.status === 404 ? 404 : 502).json({ error: message })
    }
  }))

  api.use(livingApi())
  router.use('/api', api)
  router.use(livingPages(notFoundPage))
  return router
}
