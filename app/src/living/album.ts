import { utcBucketKey } from '../immich'
import { immichCall } from '../upload/immichAdmin'
import { TtlLruCache } from '../utils/ttlLruCache'
import { AlbumInfo, albumForUser, AlbumRole, roleIn } from '../account/access'
import type { Account } from '../account/session'
import { LivingError, one, run } from './rows'

/* Album lookups the living-album features share. */

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export interface AlbumContext { account: Account, album: AlbumInfo, role: AlbumRole }

/** The album, if this person is in it. Anything else looks like "not found". */
export async function requireMember (account: Account, albumId: string): Promise<AlbumContext> {
  const album = UUID.test(albumId) ? await albumForUser(account, albumId) : null
  const role = roleIn(album, account.userId)
  if (!album || !role) throw new LivingError(404, 'Album not found')
  return { account, album, role }
}

// asset id -> Immich user id of whoever added it, per album
const ownersCache = new TtlLruCache<Map<string, string>>({ ttlMs: 60_000, max: 200 })

async function fetchOwners (albumId: string, token: string): Promise<Map<string, string>> {
  const auth = { bearer: token }
  const owners = new Map<string, string>()
  const buckets = await immichCall<Array<{ timeBucket: string }>>('GET', '/timeline/buckets?albumId=' + albumId, undefined, auth)
  for (const b of buckets) {
    const bucket = await immichCall<{ id: string[], ownerId?: string[] }>('GET',
      '/timeline/bucket?albumId=' + albumId + '&timeBucket=' + encodeURIComponent(utcBucketKey(b.timeBucket)), undefined, auth)
    bucket.id.forEach((id, i) => owners.set(id, bucket.ownerId?.[i] || ''))
  }
  return owners
}

/**
 * Who added each photo in an album. Call only after requireMember: the map is
 * shared between members. `needs` refetches once when a photo is missing, so
 * a photo added seconds ago can be commented on straight away.
 */
export async function albumOwners (account: Account, albumId: string, needs: string[] = []): Promise<Map<string, string>> {
  const hit = ownersCache.get(albumId)
  if (hit && needs.every(id => hit.has(id))) return hit
  const owners = await fetchOwners(albumId, account.token)
  ownersCache.set(albumId, owners)
  return owners
}

export function forgetAlbumOwners (albumId?: string): void {
  if (albumId) ownersCache.delete(albumId)
  else ownersCache.deleteWhere(() => true)
}

export interface AlbumRules {
  comments: boolean
  asks: boolean
  // Photos someone asked about stay hidden from the group until it's decided
  hideWaiting: boolean
  // Unanswered requests go to the album owner after ESCALATE_DAYS
  escalate: boolean
  roundUp: boolean
}

export const ESCALATE_DAYS = 3

export function albumRules (albumId: string): AlbumRules {
  const r = one<Record<string, number>>('SELECT comments, asks, hide_waiting, escalate, round_up FROM album_rules WHERE album_id = ?', albumId)
  return r
    ? { comments: !!r.comments, asks: !!r.asks, hideWaiting: !!r.hide_waiting, escalate: !!r.escalate, roundUp: !!r.round_up }
    : { comments: true, asks: true, hideWaiting: true, escalate: true, roundUp: false }
}

export function saveAlbumRules (albumId: string, r: AlbumRules): void {
  run(`INSERT INTO album_rules (album_id, comments, asks, hide_waiting, escalate, round_up) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (album_id) DO UPDATE SET comments = excluded.comments, asks = excluded.asks,
      hide_waiting = excluded.hide_waiting, escalate = excluded.escalate, round_up = excluded.round_up`,
  albumId, Number(r.comments), Number(r.asks), Number(r.hideWaiting), Number(r.escalate), Number(r.roundUp))
}
