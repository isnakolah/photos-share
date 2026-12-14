import type { Account } from '../account/session'
import { AlbumContext } from './album'
import { notify } from './notices'
import { all, cleanText, LivingError, marks, one, run } from './rows'
import { names, plural } from './when'

/* "Has anyone got a photo of…?" One friend asks, the others add or point at one. */

const MAX_OPEN = 5
// A forgotten question shouldn't sit on the album page for ever
const OPEN_DAYS = 30

interface Row { id: number, album_id: string, album_name: string, user_id: string, user_name: string, text: string, day: string, to_user: string | null, status: string, created_at: string }

export interface Lookup {
  id: number
  albumId: string
  albumName: string
  asker: { id: string, name: string }
  text: string
  day: string
  toUser: string | null
  open: boolean
  createdAt: string
  answers: Array<{ assetId: string, userId: string, name: string }>
}

function toLookup (r: Row): Lookup {
  return {
    id: r.id,
    albumId: r.album_id,
    albumName: r.album_name,
    asker: { id: r.user_id, name: r.user_name },
    text: r.text,
    day: r.day,
    toUser: r.to_user,
    open: r.status === 'open',
    createdAt: r.created_at,
    answers: all<{ asset_id: string, user_id: string, user_name: string }>('SELECT * FROM lookup_answers WHERE lookup_id = ? ORDER BY created_at', r.id)
      .map(x => ({ assetId: x.asset_id, userId: x.user_id, name: x.user_name }))
  }
}

export function getLookup (id: number): Lookup | undefined {
  const r = one<Row>('SELECT * FROM lookups WHERE id = ?', id)
  return r && toLookup(r)
}

export function canSeeLookup (l: Lookup, userId: string): boolean {
  return l.asker.id === userId || !l.toUser || l.toUser === userId
}

/** Open questions to show on the album page. Your own stay until you're done. */
export function openLookups (albumId: string, userId: string): Lookup[] {
  return all<Row>(`SELECT * FROM lookups WHERE album_id = ? AND status = 'open' AND created_at > ?
    AND (user_id = ? OR ((to_user IS NULL OR to_user = ?) AND id NOT IN (SELECT lookup_id FROM lookup_passes WHERE user_id = ?)))
    ORDER BY id DESC LIMIT 5`, albumId, new Date(Date.now() - OPEN_DAYS * 86400e3).toISOString(), userId, userId, userId).map(toLookup)
}

export function createLookup (ctx: AlbumContext, input: { text?: unknown, day?: unknown, to?: unknown }): Lookup {
  const { account, album } = ctx
  const text = cleanText(input.text, 300)
  if (!text) throw new LivingError(400, 'Describe the photo first')
  const day = cleanText(input.day, 40)
  const to = input.to ? String(input.to) : null
  const others = album.albumUsers.map(u => u.user).filter(u => u.id !== account.userId)
  if (!others.length) throw new LivingError(400, 'There\'s nobody else in this album yet')
  if (to && !others.some(u => u.id === to)) throw new LivingError(400, 'Pick someone in the album')
  const open = one<{ n: number }>('SELECT COUNT(*) AS n FROM lookups WHERE user_id = ? AND album_id = ? AND status = \'open\'', account.userId, album.id)
  if (Number(open?.n) >= MAX_OPEN) throw new LivingError(400, `You're already looking for ${MAX_OPEN} photos here`)
  const { id } = run('INSERT INTO lookups (album_id, album_name, user_id, user_name, text, day, to_user) VALUES (?, ?, ?, ?, ?, ?, ?)',
    album.id, album.albumName, account.userId, account.name, text, day, to)
  for (const u of others) {
    if (to && u.id !== to) continue
    notify({ userId: u.id, kind: 'lookups', albumId: album.id, key: 'lookup:' + id, title: `${account.name} is looking for a photo`, body: `${text} Got one?`, url: '/open/' + album.id })
  }
  return getLookup(id)!
}

export function answerLookup (account: Account, l: Lookup, assetIds: string[]): void {
  if (!l.open) throw new LivingError(409, `${l.asker.name} already found it`)
  if (!canSeeLookup(l, account.userId) || l.asker.id === account.userId) throw new LivingError(403, 'This question isn\'t for you')
  if (!assetIds.length || assetIds.length > 20) throw new LivingError(400, 'Pick between 1 and 20 photos')
  for (const id of assetIds) run('INSERT OR IGNORE INTO lookup_answers (lookup_id, asset_id, user_id, user_name) VALUES (?, ?, ?, ?)', l.id, id, account.userId, account.name)
  const fresh = getLookup(l.id)!
  notify({
    userId: l.asker.id,
    kind: 'lookups',
    albumId: l.albumId,
    key: 'found:' + l.id,
    title: `${names(fresh.answers.map(x => x.name))} found ${plural(fresh.answers.length, 'photo', 'photos')} for you`,
    body: l.text,
    url: '/looking/' + l.id
  })
}

export function passLookup (userId: string, l: Lookup): void {
  run('INSERT OR IGNORE INTO lookup_passes (lookup_id, user_id) VALUES (?, ?)', l.id, userId)
}

/** Found it (everyone who helped hears thanks), or stopped looking. */
export function closeLookup (account: Account, l: Lookup, found: boolean): void {
  if (l.asker.id !== account.userId) throw new LivingError(403, 'Only whoever asked can close this')
  if (!l.open) return
  run('UPDATE lookups SET status = ? WHERE id = ?', found ? 'found' : 'closed', l.id)
  run('DELETE FROM notices WHERE sent_at IS NULL AND merge_key = ?', 'lookup:' + l.id)
  if (!found) return
  for (const userId of new Set(l.answers.map(x => x.userId))) {
    notify({ userId, kind: 'lookups', albumId: l.albumId, key: 'thanks:' + l.id, title: `${account.name} says thanks!`, body: 'You found the photo they were looking for', url: '/open/' + l.albumId })
  }
}

/** Uploads made from "I've got one" carry the question's id; link them when they land. */
export function answerFromUpload (account: Account, lookupId: number, albumId: string, assetId: string): void {
  const l = getLookup(lookupId)
  if (!l || l.albumId !== albumId) return
  try { answerLookup(account, l, [assetId]) } catch { /* closed while uploading: the photo is still in the album */ }
}

export function forgetAlbum (albumId: string): void {
  run('DELETE FROM lookup_answers WHERE lookup_id IN (SELECT id FROM lookups WHERE album_id = ?)', albumId)
  run('DELETE FROM lookup_passes WHERE lookup_id IN (SELECT id FROM lookups WHERE album_id = ?)', albumId)
  const tables = ['lookups', 'comments', 'stickers', 'comment_pauses', 'takedowns', 'hidden_photos', 'album_joins', 'album_seen', 'album_mutes', 'album_rules', 'face_index', 'face_covers']
  for (const t of tables) run(`DELETE FROM ${t} WHERE album_id IN (${marks([albumId])})`, albumId)
}
