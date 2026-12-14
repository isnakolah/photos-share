import { AlbumContext, albumRules } from './album'
import { all, cleanText, LivingError, marks, nowIso, one, run } from './rows'
import { notify, takeBack } from './notices'
import { names } from './when'

/* Comments and stickers on a photo, seen by everyone in the album. */

export const STICKERS = ['love', 'ha', 'wow'] as const
export type StickerKind = typeof STICKERS[number]
export const STICKER_LABELS: Record<StickerKind, string> = { love: 'Love it', ha: 'Ha!', wow: 'Wow' }

const MAX_LENGTH = 1000
const PER_MINUTE = 20
const UNDO_MS = 10 * 60e3

interface CommentRow {
  id: number
  album_id: string
  asset_id: string
  asset_owner_id: string
  user_id: string
  user_name: string
  text: string
  created_at: string
  edited_at: string | null
  deleted_at: string | null
  deleted_by: string | null
}

export interface CommentView { id: number, userId: string, name: string, text: string, at: string, edited: boolean, mine: boolean }

export interface PhotoTalk {
  comments: CommentView[]
  stickers: Array<{ kind: StickerKind, label: string, count: number, mine: boolean, who: string }>
  canComment: boolean
  // Why not, in words for the person
  closed: string
}

function isPaused (albumId: string, userId: string): boolean {
  return !!one('SELECT 1 FROM comment_pauses WHERE album_id = ? AND user_id = ?', albumId, userId)
}

function whyClosed (ctx: AlbumContext): string {
  if (!albumRules(ctx.album.id).comments) return 'Comments are off in this album.'
  if (isPaused(ctx.album.id, ctx.account.userId)) return 'Your comments are paused in this album.'
  return ''
}

const view = (r: CommentRow, me: string): CommentView =>
  ({ id: r.id, userId: r.user_id, name: r.user_name, text: r.text, at: r.created_at, edited: !!r.edited_at, mine: r.user_id === me })

export function photoTalk (ctx: AlbumContext, assetId: string): PhotoTalk {
  const me = ctx.account.userId
  const stickers = all<{ kind: StickerKind, user_id: string, user_name: string }>(
    'SELECT kind, user_id, user_name FROM stickers WHERE album_id = ? AND asset_id = ? ORDER BY created_at', ctx.album.id, assetId)
  const closed = whyClosed(ctx)
  return {
    comments: all<CommentRow>('SELECT * FROM comments WHERE album_id = ? AND asset_id = ? AND deleted_at IS NULL ORDER BY id', ctx.album.id, assetId)
      .map(r => view(r, me)),
    stickers: STICKERS.map(kind => {
      const of = stickers.filter(s => s.kind === kind)
      return { kind, label: STICKER_LABELS[kind], count: of.length, mine: of.some(s => s.user_id === me), who: of.length ? names(of.map(s => s.user_name)) : '' }
    }),
    canComment: !closed,
    closed
  }
}

function requireOpen (ctx: AlbumContext): void {
  const closed = whyClosed(ctx)
  if (closed) throw new LivingError(403, closed)
}

export function addComment (ctx: AlbumContext, assetId: string, assetOwnerId: string, rawText: unknown): CommentView {
  requireOpen(ctx)
  const { account, album } = ctx
  const text = cleanText(rawText, MAX_LENGTH)
  if (!text) throw new LivingError(400, 'Write something first')
  const recent = one<{ n: number }>('SELECT COUNT(*) AS n FROM comments WHERE user_id = ? AND created_at > ?', account.userId, nowIso(-60e3))
  if (Number(recent?.n) >= PER_MINUTE) throw new LivingError(429, 'That\'s a lot of comments. Wait a minute.')
  const { id } = run('INSERT INTO comments (album_id, asset_id, asset_owner_id, user_id, user_name, text) VALUES (?, ?, ?, ?, ?, ?)',
    album.id, assetId, assetOwnerId, account.userId, account.name, text)

  // Tell whoever added the photo, and people already in the conversation
  const others = all<{ user_id: string }>('SELECT DISTINCT user_id FROM comments WHERE album_id = ? AND asset_id = ? AND deleted_at IS NULL', album.id, assetId)
  const members = new Set(album.albumUsers.map(u => u.user.id))
  for (const userId of new Set([assetOwnerId, ...others.map(o => o.user_id)])) {
    if (userId === account.userId || !members.has(userId)) continue
    notify({
      userId,
      kind: 'comments',
      albumId: album.id,
      key: 'comment:' + id,
      title: userId === assetOwnerId ? `${account.name} commented on your photo` : `${account.name} also commented`,
      body: text,
      url: `/open/${album.id}/${assetId}?talk=1`
    })
  }
  return view(one<CommentRow>('SELECT * FROM comments WHERE id = ?', id)!, account.userId)
}

export function commentAlbum (id: number): string | undefined {
  return one<{ album_id: string }>('SELECT album_id FROM comments WHERE id = ?', id)?.album_id
}

function commentIn (ctx: AlbumContext, id: number): CommentRow {
  const row = one<CommentRow>('SELECT * FROM comments WHERE id = ? AND album_id = ?', id, ctx.album.id)
  if (!row) throw new LivingError(404, 'That comment is gone')
  return row
}

export function editComment (ctx: AlbumContext, id: number, rawText: unknown): CommentView {
  requireOpen(ctx)
  const row = commentIn(ctx, id)
  if (row.user_id !== ctx.account.userId || row.deleted_at) throw new LivingError(403, 'You can only change your own comments')
  const text = cleanText(rawText, MAX_LENGTH)
  if (!text) throw new LivingError(400, 'Write something first')
  if (text !== row.text) run('UPDATE comments SET text = ?, edited_at = ? WHERE id = ?', text, nowIso(), id)
  return view(one<CommentRow>('SELECT * FROM comments WHERE id = ?', id)!, ctx.account.userId)
}

/** Delete your own comment, or anyone's if the album is yours. */
export function deleteComment (ctx: AlbumContext, id: number): void {
  const row = commentIn(ctx, id)
  const mine = row.user_id === ctx.account.userId
  if (!mine && ctx.role !== 'owner') throw new LivingError(403, 'You can only delete your own comments')
  if (row.deleted_at) return
  run('UPDATE comments SET deleted_at = ?, deleted_by = ? WHERE id = ?', nowIso(), ctx.account.userId, id)
  takeBack('comment:' + id)
  if (!mine) {
    notify({
      userId: row.user_id,
      kind: 'comments',
      albumId: row.album_id,
      key: 'comment-removed:' + id,
      title: `${ctx.account.name} removed your comment`,
      body: row.text,
      url: `/open/${row.album_id}/${row.asset_id}?talk=1`
    })
  }
}

/** Undo a delete: only by whoever deleted it, and only for a little while. */
export function restoreComment (ctx: AlbumContext, id: number): void {
  const row = commentIn(ctx, id)
  if (!row.deleted_at) return
  if (row.deleted_by !== ctx.account.userId || Date.parse(row.deleted_at) < Date.now() - UNDO_MS) {
    throw new LivingError(403, 'It\'s too late to undo that')
  }
  run('UPDATE comments SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', id)
  takeBack('comment-removed:' + id)
}

export function setSticker (ctx: AlbumContext, assetId: string, assetOwnerId: string, kind: unknown, on: boolean): void {
  requireOpen(ctx)
  if (!STICKERS.includes(kind as StickerKind)) throw new LivingError(400, 'Unknown sticker')
  if (on) {
    run('INSERT OR IGNORE INTO stickers (album_id, asset_id, asset_owner_id, user_id, user_name, kind) VALUES (?, ?, ?, ?, ?, ?)',
      ctx.album.id, assetId, assetOwnerId, ctx.account.userId, ctx.account.name, kind as string)
  } else {
    run('DELETE FROM stickers WHERE album_id = ? AND asset_id = ? AND user_id = ? AND kind = ?', ctx.album.id, assetId, ctx.account.userId, kind as string)
  }
}

export function setPaused (ctx: AlbumContext, userId: string, paused: boolean): void {
  if (ctx.role !== 'owner') throw new LivingError(403, 'Only the album owner can pause comments')
  if (userId === ctx.account.userId || !ctx.album.albumUsers.some(u => u.user.id === userId)) throw new LivingError(400, 'Pick someone else in the album')
  if (paused) run('INSERT OR IGNORE INTO comment_pauses (album_id, user_id) VALUES (?, ?)', ctx.album.id, userId)
  else run('DELETE FROM comment_pauses WHERE album_id = ? AND user_id = ?', ctx.album.id, userId)
}

export function pausedIn (albumId: string): string[] {
  return all<{ user_id: string }>('SELECT user_id FROM comment_pauses WHERE album_id = ?', albumId).map(r => r.user_id)
}

/** asset id -> number of comments, for the badges on the album page. */
export function commentCounts (albumId: string): Map<string, number> {
  return new Map(all<{ asset_id: string, n: number }>(
    'SELECT asset_id, COUNT(*) AS n FROM comments WHERE album_id = ? AND deleted_at IS NULL GROUP BY asset_id', albumId).map(r => [r.asset_id, Number(r.n)]))
}

/** A photo left the album (or, with no album, was deleted): its talk goes too. */
export function forgetPhotoTalk (assetIds: string[], albumId?: string): void {
  if (!assetIds.length) return
  const where = `asset_id IN (${marks(assetIds)})` + (albumId ? ' AND album_id = ?' : '')
  const args = albumId ? [...assetIds, albumId] : assetIds
  run('DELETE FROM comments WHERE ' + where, ...args)
  run('DELETE FROM stickers WHERE ' + where, ...args)
}
