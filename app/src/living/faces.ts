import type { Account } from '../account/session'
import { AlbumInfo, roleIn } from '../account/access'
import { immichCall } from '../upload/immichAdmin'
import { log } from '../utils/log'
import { all, marks, nowIso, one, run, transaction } from './rows'

/*
  "Photos of you".

  Immich groups the faces it finds separately for each account, and shows those
  groups only to that account. So we can't just ask "where is Wanjiru?", and we
  don't work around it by borrowing other people's sign-ins. Instead:

  - each person chooses whether friends may find themselves in photos they
    added. If yes, we save which photos share a face, using their own sign-in
    while they're here;
  - each person who wants to be found is shown faces from albums they are in
    and says "That's me" or "Not me".

  Matches only ever cover albums the viewer belongs to. Switching finding off
  deletes their answers; switching sharing off deletes the index of their photos.
*/

const REFRESH_MS = 6 * 3600e3
const PAGE_SIZE = 1000
const MIN_PHOTOS = 2
const MAX_QUESTIONS = 12

export interface FaceSettings { finds: boolean, shares: boolean, indexedAt: string | null }

export function faceSettings (userId: string): FaceSettings {
  const r = one<{ finds: number, shares: number, indexed_at: string | null }>('SELECT * FROM face_people WHERE user_id = ?', userId)
  return { finds: !!r?.finds, shares: !!r?.shares, indexedAt: r?.indexed_at || null }
}

export function setFaceSettings (userId: string, change: { finds?: boolean, shares?: boolean }): FaceSettings {
  const next = { ...faceSettings(userId), ...change }
  transaction(() => {
    run(`INSERT INTO face_people (user_id, finds, shares) VALUES (?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET finds = excluded.finds, shares = excluded.shares`, userId, next.finds ? 1 : 0, next.shares ? 1 : 0)
    if (!next.finds) run('DELETE FROM face_answers WHERE user_id = ?', userId)
    if (!next.shares) {
      // Friends forget their matches in this person's photos too
      run('DELETE FROM face_answers WHERE owner_id = ? AND user_id != ?', userId, userId)
      if (!next.finds) {
        run('DELETE FROM face_index WHERE owner_id = ?', userId)
        run('DELETE FROM face_covers WHERE owner_id = ?', userId)
        run('UPDATE face_people SET indexed_at = NULL WHERE user_id = ?', userId)
      }
    }
  })
  return next
}

// ----- building the index (always with the photo owner's own sign-in) ---------------------

interface FaceAsset { id: string, ownerId: string, people?: Array<{ id: string, name?: string, isHidden?: boolean }> }
interface Face {
  imageWidth: number
  imageHeight: number
  boundingBoxX1: number
  boundingBoxY1: number
  boundingBoxX2: number
  boundingBoxY2: number
  person: { id: string } | null
}

async function facesInAlbum (account: Account, albumId: string): Promise<{ rows: Array<[string, string]>, names: Map<string, string> }> {
  const rows: Array<[string, string]> = []
  const names = new Map<string, string>()
  let page: number | undefined = 1
  while (page) {
    const r: { assets: { items: FaceAsset[], nextPage: string | null } } = await immichCall('POST', '/search/metadata',
      { albumIds: [albumId], withPeople: true, size: PAGE_SIZE, page }, { bearer: account.token })
    for (const item of r.assets.items) {
      if (item.ownerId !== account.userId) continue
      for (const p of item.people || []) {
        if (p.isHidden) continue
        rows.push([item.id, p.id])
        names.set(p.id, p.name || '')
      }
    }
    page = r.assets.nextPage ? Number(r.assets.nextPage) : undefined
  }
  return { rows, names }
}

const running = new Set<string>()

/** Refresh this person's index if it's old. Safe to call on any page view. */
export async function refreshFaces (account: Account, force = false): Promise<void> {
  const s = faceSettings(account.userId)
  if (!s.finds && !s.shares) return
  if (!force && s.indexedAt && Date.now() - Date.parse(s.indexedAt) < REFRESH_MS) return
  if (running.has(account.userId)) return
  running.add(account.userId)
  try {
    const auth = { bearer: account.token }
    const [owned, shared] = await Promise.all([
      immichCall<AlbumInfo[]>('GET', '/albums?isOwned=true', undefined, auth),
      immichCall<AlbumInfo[]>('GET', '/albums?isOwned=false', undefined, auth)
    ])
    const albums = [...owned, ...shared]
    for (const album of albums) {
      const { rows, names } = await facesInAlbum(account, album.id)
      // Switched off while we were reading: don't save anything
      const now = faceSettings(account.userId)
      if (!now.finds && !now.shares) return
      transaction(() => {
        run('DELETE FROM face_index WHERE owner_id = ? AND album_id = ?', account.userId, album.id)
        for (const [asset, person] of rows) run('INSERT OR IGNORE INTO face_index (owner_id, album_id, asset_id, person_id) VALUES (?, ?, ?, ?)', account.userId, album.id, asset, person)
      })
      await pickCovers(account, album.id, names)
    }
    const keep = albums.map(x => x.id)
    const outside = keep.length ? ` AND album_id NOT IN (${marks(keep)})` : ''
    run('DELETE FROM face_index WHERE owner_id = ?' + outside, account.userId, ...keep)
    run('DELETE FROM face_covers WHERE owner_id = ?' + outside, account.userId, ...keep)
    run('UPDATE face_people SET indexed_at = ? WHERE user_id = ?', nowIso(), account.userId)
  } catch (e) {
    log.warn('Could not refresh faces: ' + (e as Error).message)
  } finally {
    running.delete(account.userId)
  }
}

/** Find one clear face to show for each group that doesn't have one yet. */
async function pickCovers (account: Account, albumId: string, names: Map<string, string>): Promise<void> {
  run(`DELETE FROM face_covers WHERE owner_id = ? AND album_id = ? AND NOT EXISTS (
    SELECT 1 FROM face_index i WHERE i.album_id = face_covers.album_id AND i.person_id = face_covers.person_id AND i.asset_id = face_covers.asset_id)`, account.userId, albumId)
  const missing = all<{ person_id: string, asset_id: string }>(`SELECT person_id, MIN(asset_id) AS asset_id FROM face_index
    WHERE owner_id = ? AND album_id = ? AND person_id NOT IN (SELECT person_id FROM face_covers WHERE owner_id = ? AND album_id = ?)
    GROUP BY person_id HAVING COUNT(*) >= ?`, account.userId, albumId, account.userId, albumId, MIN_PHOTOS)
  for (const m of missing) {
    const faces = await immichCall<Face[]>('GET', '/faces?id=' + m.asset_id, undefined, { bearer: account.token }).catch((): Face[] => [])
    const f = faces.find(x => x.person?.id === m.person_id)
    if (!f || !f.imageWidth || !f.imageHeight) continue
    run('INSERT OR REPLACE INTO face_covers (owner_id, album_id, person_id, person_name, asset_id, x, y, w, h, ratio) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      account.userId, albumId, m.person_id, names.get(m.person_id) || '', m.asset_id,
      f.boundingBoxX1 / f.imageWidth, f.boundingBoxY1 / f.imageHeight,
      (f.boundingBoxX2 - f.boundingBoxX1) / f.imageWidth, (f.boundingBoxY2 - f.boundingBoxY1) / f.imageHeight,
      f.imageWidth / f.imageHeight)
  }
}

// ----- is this you? -------------------------------------------------------------------------

export interface FaceQuestion {
  ownerId: string
  personId: string
  assetId: string
  count: number
  // Where the face is, as fractions of the photo, and the photo's shape
  box: { x: number, y: number, w: number, h: number, ratio: number }
}

/** Groups this viewer may look in: their own photos, or a friend's who said yes. */
const ALLOWED = '(i.owner_id = ? OR i.owner_id IN (SELECT user_id FROM face_people WHERE shares = 1))'

/**
 * Faces to ask about, best guesses first: groups the photo's owner already
 * named after this person, then whoever is in the most photos.
 */
export function faceQuestions (account: Account, albumIds: string[]): FaceQuestion[] {
  if (!albumIds.length) return []
  const rows = all<{ owner_id: string, person_id: string, person_name: string, asset_id: string, n: number, x: number, y: number, w: number, h: number, ratio: number }>(`
    SELECT i.owner_id, i.person_id, COUNT(DISTINCT i.asset_id) AS n, c.person_name, c.asset_id, c.x, c.y, c.w, c.h, c.ratio
    FROM face_index i JOIN face_covers c ON c.owner_id = i.owner_id AND c.person_id = i.person_id AND c.album_id IN (${marks(albumIds)})
    WHERE i.album_id IN (${marks(albumIds)}) AND ${ALLOWED}
      AND NOT EXISTS (SELECT 1 FROM face_answers a WHERE a.user_id = ? AND a.owner_id = i.owner_id AND a.person_id = i.person_id)
    GROUP BY i.owner_id, i.person_id HAVING n >= ?`, ...albumIds, ...albumIds, account.userId, account.userId, MIN_PHOTOS)
  const first = account.name.trim().split(/\s+/)[0].toLowerCase()
  const named = (n: string) => !!first && n.toLowerCase().split(/\s+/).includes(first) ? 1 : 0
  return rows
    .sort((p, q) => named(q.person_name) - named(p.person_name) || q.n - p.n)
    .slice(0, MAX_QUESTIONS)
    .map(r => ({ ownerId: r.owner_id, personId: r.person_id, assetId: r.asset_id, count: Number(r.n), box: { x: r.x, y: r.y, w: r.w, h: r.h, ratio: r.ratio } }))
}

export function answerFace (userId: string, ownerId: string, personId: string, isMe: boolean): void {
  run('INSERT OR REPLACE INTO face_answers (user_id, owner_id, person_id, is_me) VALUES (?, ?, ?, ?)', userId, ownerId, personId, isMe ? 1 : 0)
}

/** Ask again about faces this person said no to. */
export function forgetNotMe (userId: string): void {
  run('DELETE FROM face_answers WHERE user_id = ? AND is_me = 0', userId)
}

export function hasSkipped (userId: string): boolean {
  return !!one('SELECT 1 FROM face_answers WHERE user_id = ? AND is_me = 0 LIMIT 1', userId)
}

/** Photos of this person in one album they belong to. */
export function photosOf (userId: string, album: AlbumInfo): Set<string> {
  if (!roleIn(album, userId) || !faceSettings(userId).finds) return new Set()
  return new Set(all<{ asset_id: string }>(`SELECT DISTINCT i.asset_id FROM face_index i
    JOIN face_answers a ON a.owner_id = i.owner_id AND a.person_id = i.person_id AND a.user_id = ? AND a.is_me = 1
    WHERE i.album_id = ? AND ${ALLOWED}`, userId, album.id, userId).map(r => r.asset_id))
}
