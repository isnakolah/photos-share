import type { Account } from '../account/session'
import { all, one, run } from './rows'

/*
  Which photos a person shouldn't see. Two reasons:

  - they hid it for themselves; or
  - someone asked for it to come down and chose "hide it while we wait".
    Then only the person who asked, whoever added it and the album owner still
    see it, because they're the ones sorting it out.

  Every route that can reveal a photo (page, image, download, thumbnail,
  activity) goes through here. Hiding it in the page alone would be a curtain,
  not a lock.
*/

export interface Viewer { userId: string }

const WAITING = 'hide = 1 AND status IN (\'open\', \'escalated\')'

export function hiddenFrom (viewer: Viewer, albumId: string): Set<string> {
  const rows = all<{ asset_id: string }>(`
    SELECT asset_id FROM hidden_photos WHERE user_id = ? AND album_id = ?
    UNION
    SELECT asset_id FROM takedowns WHERE album_id = ? AND ${WAITING}
      AND requester_id != ? AND asset_owner_id != ? AND album_owner_id != ?
  `, viewer.userId, albumId, albumId, viewer.userId, viewer.userId, viewer.userId)
  return new Set(rows.map(r => r.asset_id))
}

/** For routes that only know the photo, not the album it was opened from. */
export function isWaitingHidden (viewer: Viewer, assetId: string): boolean {
  return !!one(`
    SELECT 1 FROM takedowns WHERE asset_id = ? AND ${WAITING}
      AND requester_id != ? AND asset_owner_id != ? AND album_owner_id != ? LIMIT 1
  `, assetId, viewer.userId, viewer.userId, viewer.userId)
}

/** Copy of a share without the photos this viewer shouldn't see. The share itself is cached and shared, so never edit it. */
export function visibleShare<T extends { assets: Array<{ id: string }>, album?: { id: string } }> (share: T, account: Account | undefined): T {
  if (!account || !share.album?.id) return share
  const hidden = hiddenFrom(account, share.album.id)
  return hidden.size ? { ...share, assets: share.assets.filter(a => !hidden.has(a.id)) } : share
}

export function hideForMe (userId: string, albumId: string, assetIds: string[]): void {
  for (const id of assetIds) run('INSERT OR IGNORE INTO hidden_photos (user_id, album_id, asset_id) VALUES (?, ?, ?)', userId, albumId, id)
}

/** Bring back photos hidden with "just for me": some of them, or all in the album. */
export function unhideForMe (userId: string, albumId: string, assetIds?: string[]): void {
  if (!assetIds) {
    run('DELETE FROM hidden_photos WHERE user_id = ? AND album_id = ?', userId, albumId)
    return
  }
  for (const id of assetIds) run('DELETE FROM hidden_photos WHERE user_id = ? AND album_id = ? AND asset_id = ?', userId, albumId, id)
}

export function hiddenForMeCount (userId: string, albumId: string): number {
  return Number(one<{ n: number }>('SELECT COUNT(*) AS n FROM hidden_photos WHERE user_id = ? AND album_id = ?', userId, albumId)?.n || 0)
}
