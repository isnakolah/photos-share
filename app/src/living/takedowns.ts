import crypto from 'crypto'
import type { Account } from '../account/session'
import { albumOwner } from '../account/access'
import { markDeleted } from '../attribution/db'
import { invalidateAllShares } from '../immich'
import { immichCall, removeFromAlbum } from '../upload/immichAdmin'
import { log } from '../utils/log'
import { AlbumContext, albumRules, ESCALATE_DAYS, forgetAlbumOwners } from './album'
import { forgetPhotoTalk } from './comments'
import { notify } from './notices'
import { all, cleanText, LivingError, marks, nowIso, one, run, transaction } from './rows'
import { plural } from './when'

/*
  Asking for a photo to come down.

    open ──► out / deleted          whoever added it agrees
     │  └──► kept ──► settled       they'd like to keep it, and that's okay
     │         └────► escalated     they'd like to keep it, but it's not okay
     └──────────────► escalated     no answer in 3 days
                        └──► out / settled   the album owner decides, for good

  Only three people ever know: whoever asked, whoever added the photo, and the
  album owner. "Delete it completely" needs the photo owner's own sign-in
  (Immich lets nobody else), so the album owner can only take photos out.
*/

export type Want = 'out' | 'delete'
export type AskStatus = 'open' | 'escalated' | 'kept' | 'settled' | 'out' | 'deleted' | 'withdrawn'
export type AskRole = 'asker' | 'uploader' | 'owner'

export const WHYS = ['I look awful', 'It\'s private', 'My child is in it', 'Something else']

// So that asking can't be used to hide a whole album
const MAX_WAITING = 50

interface Row {
  id: number
  group_id: string
  album_id: string
  album_name: string
  album_owner_id: string
  album_owner_name: string
  asset_id: string
  asset_owner_id: string
  asset_owner_name: string
  requester_id: string
  requester_name: string
  want: Want
  why: string
  note: string
  hide: number
  status: AskStatus
  reply: string
  decided_by: string | null
  decided_by_name: string | null
  decided_as: AskRole | null
  created_at: string
  escalate_at: string | null
  decided_at: string | null
  thanked_at: string | null
}

export interface Person { id: string, name: string }

export interface Ask {
  id: string
  albumId: string
  albumName: string
  albumOwner: Person
  uploader: Person
  asker: Person
  want: Want
  why: string
  note: string
  hide: boolean
  photos: Array<{ id: string, status: AskStatus }>
  reply: string
  decidedBy?: Person & { as: AskRole }
  // The asker went to the album owner after the uploader said no
  appealed: boolean
  createdAt: string
  escalateAt: string | null
  decidedAt: string | null
  thanked: boolean
}

function toAsk (rows: Row[]): Ask {
  const r = rows[0]
  // A group is decided together, but keep the freshest answer if not
  const last = rows.filter(x => x.decided_at).sort((a, b) => b.decided_at!.localeCompare(a.decided_at!))[0]
  return {
    id: r.group_id,
    albumId: r.album_id,
    albumName: r.album_name,
    albumOwner: { id: r.album_owner_id, name: r.album_owner_name },
    uploader: { id: r.asset_owner_id, name: r.asset_owner_name },
    asker: { id: r.requester_id, name: r.requester_name },
    want: r.want,
    why: r.why,
    note: r.note,
    hide: !!r.hide,
    photos: rows.map(x => ({ id: x.asset_id, status: x.status })),
    reply: last?.reply || '',
    decidedBy: last?.decided_by ? { id: last.decided_by, name: last.decided_by_name || '', as: last.decided_as || 'uploader' } : undefined,
    appealed: rows.some(x => x.status === 'escalated' && !!x.decided_at),
    createdAt: r.created_at,
    escalateAt: r.escalate_at,
    decidedAt: last?.decided_at || null,
    thanked: !!r.thanked_at
  }
}

function grouped (rows: Row[]): Ask[] {
  const groups = new Map<string, Row[]>()
  for (const r of rows) groups.set(r.group_id, [...(groups.get(r.group_id) || []), r])
  return [...groups.values()].map(toAsk)
}

export function getAsk (groupId: string): Ask | undefined {
  const rows = all<Row>('SELECT * FROM takedowns WHERE group_id = ? ORDER BY id', groupId)
  return rows.length ? toAsk(rows) : undefined
}

export function askRole (ask: Ask, userId: string): AskRole | null {
  if (ask.asker.id === userId) return 'asker'
  if (ask.uploader.id === userId) return 'uploader'
  if (ask.albumOwner.id === userId) return 'owner'
  return null
}

export const waitingIds = (ask: Ask) => ask.photos.filter(p => p.status === 'open' || p.status === 'escalated').map(p => p.id)
const withStatus = (ask: Ask, s: AskStatus) => ask.photos.filter(p => p.status === s).map(p => p.id)

/** Is this one waiting for this person to do something? */
export function needsMe (ask: Ask, userId: string): boolean {
  const role = askRole(ask, userId)
  if (role === 'uploader') return (withStatus(ask, 'open').length > 0 || withStatus(ask, 'escalated').length > 0) && !ask.appealed
  if (role === 'owner') return withStatus(ask, 'escalated').length > 0
  if (role === 'asker') return withStatus(ask, 'kept').length > 0
  return false
}

const a = (ids: string[]) => ids.length === 1 ? 'a photo' : plural(ids.length, 'photo', 'photos')

// ----- asking -----------------------------------------------------------------------

export interface AskInput { ids: string[], want?: unknown, why?: unknown, note?: unknown, hide?: unknown }

/** One message per person who added the photos. `owners` maps photo -> who added it. */
export function createAsks (ctx: AlbumContext, owners: Map<string, string>, input: AskInput): Ask[] {
  const { account, album } = ctx
  const rules = albumRules(album.id)
  if (!rules.asks) throw new LivingError(403, 'Asking is off in this album')
  const host = albumOwner(album)
  if (!host) throw new LivingError(409, 'This album has no owner')
  const ids = [...new Set(input.ids)]
  if (!ids.length) throw new LivingError(400, 'Pick a photo first')

  const mine: string[] = []
  const already: string[] = []
  const decided: string[] = []
  const byOwner = new Map<string, string[]>()
  const past = all<Row>(`SELECT * FROM takedowns WHERE album_id = ? AND requester_id = ? AND asset_id IN (${marks(ids)})`, album.id, account.userId, ...ids)
  for (const id of ids) {
    if (!owners.has(id)) throw new LivingError(404, 'That photo isn\'t in this album any more')
    const owner = owners.get(id) || host.id
    if (owner === account.userId) { mine.push(id); continue }
    const before = past.filter(p => p.asset_id === id)
    if (before.some(p => ['open', 'escalated', 'kept'].includes(p.status))) { already.push(id); continue }
    if (before.some(p => p.status === 'settled' && p.decided_as === 'owner')) { decided.push(id); continue }
    byOwner.set(owner, [...(byOwner.get(owner) || []), id])
  }
  if (!byOwner.size) {
    if (already.length) throw new LivingError(409, 'You\'ve already asked about ' + (ids.length === 1 ? 'this one' : 'these'))
    if (decided.length) throw new LivingError(409, `${host.name} already decided ${ids.length === 1 ? 'this one stays' : 'these stay'}`)
    throw new LivingError(400, 'You added ' + (mine.length === 1 ? 'this one. You can delete it yourself.' : 'these. You can delete them yourself.'))
  }
  const waiting = Number(one<{ n: number }>('SELECT COUNT(*) AS n FROM takedowns WHERE album_id = ? AND requester_id = ? AND status IN (\'open\', \'escalated\')', album.id, account.userId)?.n || 0)
  const asking = [...byOwner.values()].reduce((n, l) => n + l.length, 0)
  if (waiting + asking > MAX_WAITING) throw new LivingError(400, `You can ask about ${MAX_WAITING} photos at a time`)

  const want: Want = input.want === 'delete' ? 'delete' : 'out'
  const why = WHYS.includes(String(input.why)) ? String(input.why) : ''
  const note = cleanText(input.note, 500)
  const hide = rules.hideWaiting && input.hide !== false
  const people = new Map(album.albumUsers.map(u => [u.user.id, u.user.name]))
  const groups: string[] = []
  transaction(() => {
    for (const [ownerId, assetIds] of byOwner) {
      const group = crypto.randomUUID()
      groups.push(group)
      // Someone who left the album can't be asked, so it goes to the album owner
      const present = people.has(ownerId)
      const name = people.get(ownerId) || 'Someone who left'
      const status: AskStatus = present ? 'open' : 'escalated'
      const escalateAt = present && ownerId !== host.id && rules.escalate ? nowIso(ESCALATE_DAYS * 86400e3) : null
      for (const assetId of assetIds) {
        run(`INSERT INTO takedowns (group_id, album_id, album_name, album_owner_id, album_owner_name, asset_id, asset_owner_id, asset_owner_name,
          requester_id, requester_name, want, why, note, hide, status, escalate_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        group, album.id, album.albumName, host.id, host.name, assetId, ownerId, name, account.userId, account.name, want, why, note, hide ? 1 : 0, status, escalateAt)
      }
      if (present) {
        notify({
          userId: ownerId,
          kind: 'asks',
          albumId: album.id,
          key: 'ask:' + group,
          title: `${account.name} asked you about ${a(assetIds)}`,
          body: onlyBetween(ownerId, host, account.userId),
          url: '/asks/' + group
        })
      } else {
        tellOwner(getAsk(group)!, `${account.name} asked about ${a(assetIds)}`, 'Whoever added it has left, so you decide.')
      }
    }
  })
  log(`Take-down request in album ${album.id}: ${asking} photos, ${groups.length} people asked`)
  return groups.map(g => getAsk(g)!)
}

function onlyBetween (reader: string, host: Person, asker: string): string {
  return host.id === reader || host.id === asker ? 'Only the two of you can see this' : `Only you and ${host.name} can see this`
}

function tellOwner (ask: Ask, title: string, body: string): void {
  if (ask.albumOwner.id === ask.asker.id) return
  notify({ userId: ask.albumOwner.id, kind: 'asks', albumId: ask.albumId, key: 'ask-owner:' + ask.id, title, body, url: '/asks/' + ask.id })
}

function tellAsker (ask: Ask, title: string, body: string): void {
  notify({ userId: ask.asker.id, kind: 'asks', albumId: ask.albumId, key: 'ask-answer:' + ask.id, title, body, url: '/asks/' + ask.id })
}

// ----- answering ----------------------------------------------------------------------

export interface Decision { remove: string[], how: Want, reply: unknown }

export async function decideAsk (account: Account, ask: Ask, decision: Decision): Promise<Ask> {
  const role = askRole(ask, account.userId)
  if (role !== 'uploader' && role !== 'owner') throw new LivingError(403, 'This one isn\'t yours to decide')
  const pending = role === 'owner' ? withStatus(ask, 'escalated') : waitingIds(ask)
  if (!pending.length) throw new LivingError(409, role === 'owner' ? `${ask.uploader.name} still has time to answer` : 'This is already sorted')
  const remove = pending.filter(id => decision.remove.includes(id))
  const keep = pending.filter(id => !decision.remove.includes(id))
  if (role === 'uploader' && ask.appealed && keep.length) throw new LivingError(409, `${ask.albumOwner.name} is deciding this one now. You can still take it out.`)
  // Only the photo's owner can delete it; anyone else takes it out of the album
  const how: Want = role === 'uploader' && decision.how === 'delete' ? 'delete' : 'out'

  if (remove.length) {
    const auth = { bearer: account.token }
    if (how === 'delete') {
      await immichCall('DELETE', '/assets', { ids: remove, force: false }, auth)
    } else {
      await immichCall('DELETE', '/albums/' + ask.albumId + '/assets', { ids: remove }, auth)
        // A view-only member may not edit the album, even for their own photo
        .catch((e: { status?: number }) => {
          if (e.status !== 400 && e.status !== 403) throw e
          return removeFromAlbum(ask.albumId, remove)
        })
    }
    markDeleted(remove)
    invalidateAllShares()
  }

  const reply = cleanText(decision.reply, 500)
  // Can the asker still take it to someone? Only if the uploader isn't the owner.
  const keptStatus: AskStatus = role === 'uploader' && ask.albumOwner.id !== ask.uploader.id && ask.albumOwner.id !== ask.asker.id ? 'kept' : 'settled'
  transaction(() => {
    const set = (ids: string[], status: AskStatus) => {
      if (!ids.length) return
      run(`UPDATE takedowns SET status = ?, reply = ?, decided_by = ?, decided_by_name = ?, decided_as = ?, decided_at = ?
        WHERE group_id = ? AND asset_id IN (${marks(ids)})`, status, reply, account.userId, account.name, role, nowIso(), ask.id, ...ids)
    }
    set(remove, how === 'delete' ? 'deleted' : 'out')
    set(keep, keptStatus)
  })
  if (remove.length) photosGone(ask.albumId, remove, how === 'delete', account)

  const fresh = getAsk(ask.id)!
  tellAsker(fresh, answerTitle(account.name, remove.length, keep.length), reply || 'Tap to see what happened')
  log(`Take-down request ${ask.id} decided by ${role}: ${remove.length} removed (${how}), ${keep.length} kept`)
  return fresh
}

function answerTitle (name: string, removed: number, kept: number): string {
  if (!kept) return `${name} took ${removed === 1 ? 'it' : 'them'} down`
  if (!removed) return `${name} would like to keep ${kept === 1 ? 'it' : 'them'}`
  return `${name} took ${removed} down and would like to keep ${kept}`
}

/** "Never mind": only while nobody has answered. */
export function cancelAsk (account: Account, ask: Ask): void {
  if (askRole(ask, account.userId) !== 'asker') throw new LivingError(403, 'Only whoever asked can cancel it')
  if (!waitingIds(ask).length) throw new LivingError(409, 'This is already sorted')
  run('UPDATE takedowns SET status = \'withdrawn\', decided_at = ? WHERE group_id = ? AND status IN (\'open\', \'escalated\')', nowIso(), ask.id)
  run('DELETE FROM notices WHERE sent_at IS NULL AND merge_key IN (?, ?)', 'ask:' + ask.id, 'ask-owner:' + ask.id)
}

/** After "I'd like to keep it": let it go, or ask the album owner. */
export function respondToKept (account: Account, ask: Ask, appeal: boolean): void {
  if (askRole(ask, account.userId) !== 'asker') throw new LivingError(403, 'Only whoever asked can do that')
  if (!withStatus(ask, 'kept').length) throw new LivingError(409, 'This is already sorted')
  run('UPDATE takedowns SET status = ? WHERE group_id = ? AND status = \'kept\'', appeal ? 'escalated' : 'settled', ask.id)
  if (appeal) {
    tellOwner(ask, `${ask.asker.name} asked you to decide`, `${ask.uploader.name} would like to keep the photo`)
  }
}

export function thankDecider (account: Account, ask: Ask): void {
  if (askRole(ask, account.userId) !== 'asker' || !ask.decidedBy) throw new LivingError(403, 'Nothing to say thanks for yet')
  if (ask.thanked) return
  run('UPDATE takedowns SET thanked_at = ? WHERE group_id = ?', nowIso(), ask.id)
  notify({ userId: ask.decidedBy.id, kind: 'asks', albumId: ask.albumId, key: 'ask-thanks:' + ask.id, title: `${ask.asker.name} says thanks`, body: 'For sorting out the photo', url: '/asks/' + ask.id })
}

/** No answer in time: hand it to the album owner. Returns how many moved. */
export function escalateOverdue (now = new Date()): number {
  const groups = all<{ group_id: string }>('SELECT DISTINCT group_id FROM takedowns WHERE status = \'open\' AND escalate_at <= ?', now.toISOString())
  for (const { group_id: id } of groups) {
    run('UPDATE takedowns SET status = \'escalated\' WHERE group_id = ? AND status = \'open\'', id)
    const ask = getAsk(id)!
    tellOwner(ask, `${ask.asker.name} asked ${ask.uploader.name} about ${a(withStatus(ask, 'escalated'))}`, `No answer for ${ESCALATE_DAYS} days, so it's up to you.`)
    tellAsker(ask, `${ask.albumOwner.name} will decide now`, `${ask.uploader.name} hasn't answered.`)
  }
  return groups.length
}

/**
 * Photos left the album, by any route. Their comments go, and anyone still
 * waiting for them to come down hears that they did.
 */
export function photosGone (albumId: string, assetIds: string[], deleted: boolean, by: Account): void {
  if (!assetIds.length) return
  forgetAlbumOwners(deleted ? undefined : albumId)
  for (let i = 0; i < assetIds.length; i += 400) {
    const ids = assetIds.slice(i, i + 400)
    // A deleted photo leaves every album, not just this one
    forgetPhotoTalk(ids, deleted ? undefined : albumId)
    const scope = `asset_id IN (${marks(ids)})` + (deleted ? '' : ' AND album_id = ?')
    const args = deleted ? ids : [...ids, albumId]
    run('DELETE FROM lookup_answers WHERE ' + (deleted ? scope : `asset_id IN (${marks(ids)}) AND lookup_id IN (SELECT id FROM lookups WHERE album_id = ?)`), ...args)
    run('DELETE FROM face_index WHERE ' + scope, ...args)
    run('DELETE FROM face_covers WHERE ' + scope, ...args)
    const open = `${scope} AND status IN ('open', 'escalated', 'kept')`
    const groups = all<{ group_id: string }>('SELECT DISTINCT group_id FROM takedowns WHERE ' + open, ...args)
    run('UPDATE takedowns SET status = ?, decided_by = ?, decided_by_name = ?, decided_as = CASE WHEN asset_owner_id = ? THEN \'uploader\' ELSE \'owner\' END, decided_at = ? WHERE ' + open,
      deleted ? 'deleted' : 'out', by.userId, by.name, by.userId, nowIso(), ...args)
    for (const { group_id: id } of groups) {
      const ask = getAsk(id)!
      if (ask.asker.id !== by.userId) tellAsker(ask, 'A photo you asked about is gone', `${by.name} took it down`)
    }
  }
}

// ----- lists ------------------------------------------------------------------------------

/** Everything this person is part of as asker or uploader, or must decide as owner. */
export function asksFor (userId: string): Ask[] {
  return grouped(all<Row>(`SELECT * FROM takedowns WHERE group_id IN (
    SELECT group_id FROM takedowns WHERE requester_id = ? OR asset_owner_id = ? OR (album_owner_id = ? AND status = 'escalated')
  ) AND status != 'withdrawn' ORDER BY created_at DESC, id LIMIT 400`, userId, userId, userId))
}

export function asksInAlbum (albumId: string): Ask[] {
  return grouped(all<Row>('SELECT * FROM takedowns WHERE album_id = ? AND status != \'withdrawn\' ORDER BY created_at DESC, id LIMIT 400', albumId))
}

export function asksNeeding (userId: string): Ask[] {
  return asksFor(userId).filter(ask => needsMe(ask, userId))
}

/** asset id -> the request this viewer is part of, to mark photos only they can see. */
export function waitingForViewer (albumId: string, userId: string): Map<string, string> {
  return new Map(all<{ asset_id: string, group_id: string }>(`SELECT asset_id, group_id FROM takedowns WHERE album_id = ? AND status IN ('open', 'escalated')
    AND (requester_id = ? OR asset_owner_id = ? OR album_owner_id = ?)`, albumId, userId, userId, userId).map(r => [r.asset_id, r.group_id]))
}
