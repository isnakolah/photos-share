import type { Account } from '../account/session'
import type { AlbumInfo } from '../account/access'
import { STICKER_LABELS, StickerKind } from './comments'
import { all, nowIso, one, run } from './rows'
import { names, plural } from './when'

/*
  What happened in an album. Nothing is logged specially: the feed is read from
  the uploads, comments, stickers, joins and questions themselves, so it can
  never disagree with them, and a deleted comment is simply not there.
*/

export interface AlbumView {
  album: AlbumInfo
  // photo -> who added it
  owners: Map<string, string>
  // photos this viewer shouldn't see or hear about
  hidden: Set<string>
}

export interface FeedItem {
  at: string
  kind: 'photos' | 'comment' | 'sticker' | 'join' | 'lookup' | 'found'
  who: string
  // Rest of the sentence after the name(s)
  text: string
  quote?: string
  thumbs: string[]
  more: number
  albumId: string
  albumName: string
  // Photo to open, when the item is about one
  assetId?: string
  // Where it leads, when that isn't the photo or the album
  url?: string
}

const SESSION_GAP_MS = 3 * 3600e3
const MAX_THUMBS = 4

interface Added { asset_id: string, uploader: string, at: string }

/** First time each photo was added here, oldest first. Re-uploads don't count twice. */
function addedSince (albumId: string, since: string): Added[] {
  return all<Added>(`SELECT asset_id, uploader, MIN(created_at) AS at FROM uploads
    WHERE album_id = ? AND status = 'done' AND asset_id IS NOT NULL AND deleted_at IS NULL
    GROUP BY asset_id HAVING at > ? ORDER BY at`, albumId, since)
}

export function feed (account: Account, view: AlbumView, since: string): FeedItem[] {
  const { album, owners, hidden } = view
  const me = account.userId
  const shown = (assetId: string) => owners.has(assetId) && !hidden.has(assetId)
  const people = new Map(album.albumUsers.map(u => [u.user.id, u.user.name]))
  const base = { albumId: album.id, albumName: album.albumName }
  const items: FeedItem[] = []

  // Photos someone adds in one sitting are one line
  const sittings = new Map<string, { ids: string[], at: string, who: string }>()
  for (const p of addedSince(album.id, since)) {
    const owner = owners.get(p.asset_id)
    if (!shown(p.asset_id) || owner === me) continue
    const who = (owner && people.get(owner)) || p.uploader
    const open = sittings.get(who)
    if (open && Date.parse(p.at) - Date.parse(open.at) < SESSION_GAP_MS) {
      open.ids.push(p.asset_id)
      open.at = p.at
    } else {
      if (open) items.push(photosItem(open))
      sittings.set(who, { ids: [p.asset_id], at: p.at, who })
    }
  }
  for (const s of sittings.values()) items.push(photosItem(s))
  function photosItem (s: { ids: string[], at: string, who: string }): FeedItem {
    return { ...base, at: s.at, kind: 'photos', who: s.who, text: 'added ' + plural(s.ids.length, 'photo', 'photos'), thumbs: s.ids.slice(0, MAX_THUMBS), more: Math.max(0, s.ids.length - MAX_THUMBS), assetId: s.ids[0] }
  }

  const comments = all<{ asset_id: string, asset_owner_id: string, user_name: string, text: string, created_at: string }>(
    'SELECT * FROM comments WHERE album_id = ? AND deleted_at IS NULL AND user_id != ? AND created_at > ?', album.id, me, since)
  for (const c of comments) {
    if (!shown(c.asset_id)) continue
    items.push({ ...base, at: c.created_at, kind: 'comment', who: c.user_name, text: c.asset_owner_id === me ? 'commented on your photo' : 'left a comment', quote: c.text, thumbs: [c.asset_id], more: 0, assetId: c.asset_id })
  }

  // Stickers only matter to whoever added the photo
  const stickers = new Map<string, { kind: StickerKind, assetId: string, who: string[], at: string }>()
  for (const s of all<{ asset_id: string, kind: StickerKind, user_name: string, created_at: string }>(
    'SELECT * FROM stickers WHERE album_id = ? AND asset_owner_id = ? AND user_id != ? AND created_at > ? ORDER BY created_at DESC', album.id, me, me, since)) {
    if (!shown(s.asset_id)) continue
    const key = s.asset_id + s.kind
    const g = stickers.get(key)
    if (g) g.who.push(s.user_name)
    else stickers.set(key, { kind: s.kind, assetId: s.asset_id, who: [s.user_name], at: s.created_at })
  }
  for (const s of stickers.values()) {
    items.push({ ...base, at: s.at, kind: 'sticker', who: names(s.who), text: `stuck “${STICKER_LABELS[s.kind]}” on your photo`, thumbs: [s.assetId], more: 0, assetId: s.assetId })
  }

  for (const j of all<{ user_name: string, created_at: string }>('SELECT * FROM album_joins WHERE album_id = ? AND user_id != ? AND created_at > ?', album.id, me, since)) {
    items.push({ ...base, at: j.created_at, kind: 'join', who: j.user_name, text: 'joined the album', thumbs: [], more: 0 })
  }

  for (const l of all<{ user_name: string, text: string, created_at: string }>(
    'SELECT * FROM lookups WHERE album_id = ? AND status = \'open\' AND user_id != ? AND (to_user IS NULL OR to_user = ?) AND created_at > ?', album.id, me, me, since)) {
    items.push({ ...base, at: l.created_at, kind: 'lookup', who: l.user_name, text: 'is looking for a photo', quote: l.text, thumbs: [], more: 0 })
  }
  // Answers to a question you asked
  const found = new Map<number, { text: string, ids: string[], who: string[], at: string }>()
  for (const f of all<{ lookup_id: number, asset_id: string, user_name: string, created_at: string, text: string }>(`
    SELECT a.lookup_id, a.asset_id, a.user_name, a.created_at, l.text FROM lookup_answers a JOIN lookups l ON l.id = a.lookup_id
    WHERE l.album_id = ? AND l.user_id = ? AND l.status = 'open' AND a.created_at > ? ORDER BY a.created_at DESC`, album.id, me, since)) {
    if (!shown(f.asset_id)) continue
    const g = found.get(f.lookup_id) || { text: f.text, ids: [], who: [], at: f.created_at }
    g.ids.push(f.asset_id)
    g.who.push(f.user_name)
    found.set(f.lookup_id, g)
  }
  for (const [id, f] of found) {
    items.push({ ...base, at: f.at, kind: 'found', who: names(f.who), text: `found ${plural(f.ids.length, 'photo', 'photos')} for you`, quote: f.text, thumbs: [f.ids[0]], more: 0, url: '/looking/' + id })
  }
  return items.sort((x, y) => y.at.localeCompare(x.at))
}

export interface Headline { who: string, text: string }

/** The feed boiled down to a few lines for the album page. */
export function headlines (items: FeedItem[]): Headline[] {
  const lines: Headline[] = []
  const photos = new Map<string, number>()
  for (const i of items) if (i.kind === 'photos') photos.set(i.who, (photos.get(i.who) || 0) + i.thumbs.length + i.more)
  if (photos.size > 2) {
    lines.push({ who: names([...photos.keys()]), text: 'added ' + plural([...photos.values()].reduce((x, y) => x + y, 0), 'photo', 'photos') })
  } else {
    for (const [who, n] of photos) lines.push({ who, text: 'added ' + plural(n, 'photo', 'photos') })
  }
  const comments = items.filter(i => i.kind === 'comment')
  if (comments.length) lines.push({ who: names(comments.map(c => c.who)), text: comments.length === 1 ? comments[0].text : 'left comments' })
  const stickers = items.filter(i => i.kind === 'sticker')
  if (stickers.length) lines.push({ who: names(stickers.map(s => s.who)), text: 'put stickers on your photos' })
  const joins = items.filter(i => i.kind === 'join')
  if (joins.length) lines.push({ who: names(joins.map(j => j.who)), text: 'joined the album' })
  return lines.slice(0, 4)
}

// ----- since you last looked -------------------------------------------------------------

const VISIT_GAP_MS = 30 * 60e3

/**
 * Note a visit and return the moment "since you last looked" counts from.
 * Page views within half an hour are one visit, so the card doesn't vanish on
 * the first refresh. A first visit returns undefined: everything would be new.
 */
export function noteVisit (userId: string, albumId: string, albumName: string, now = Date.now()): string | undefined {
  const seen = one<{ since: string, seen_at: string }>('SELECT since, seen_at FROM album_seen WHERE user_id = ? AND album_id = ?', userId, albumId)
  const at = new Date(now).toISOString()
  if (!seen) {
    run('INSERT INTO album_seen (user_id, album_id, album_name, since, seen_at) VALUES (?, ?, ?, ?, ?)', userId, albumId, albumName, at, at)
    return undefined
  }
  const since = now - Date.parse(seen.seen_at) > VISIT_GAP_MS ? seen.seen_at : seen.since
  run('UPDATE album_seen SET since = ?, seen_at = ?, album_name = ? WHERE user_id = ? AND album_id = ?', since, at, albumName, userId, albumId)
  return since
}

export function seenAlbums (userId: string): Array<{ id: string, name: string }> {
  return all<{ id: string, name: string }>('SELECT album_id AS id, album_name AS name FROM album_seen WHERE user_id = ? ORDER BY seen_at DESC', userId)
}

export function recordJoin (albumId: string, userId: string, name: string): void {
  run('INSERT OR REPLACE INTO album_joins (album_id, user_id, user_name, created_at) VALUES (?, ?, ?, ?)', albumId, userId, name, nowIso())
}
