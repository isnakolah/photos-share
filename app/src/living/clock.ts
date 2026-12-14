import { Account } from '../account/session'
import { albumForUser, roleIn } from '../account/access'
import { log } from '../utils/log'
import { feed, seenAlbums } from './activity'
import { albumOwners, albumRules } from './album'
import { devicesOf, mutedAlbums, noticePrefs, sendDue, Sender } from './notices'
import { all, nowIso, run } from './rows'
import { escalateOverdue } from './takedowns'
import { hiddenFrom } from './visibility'
import { localDay, localTime, plural } from './when'

/* Things that happen on their own: sending notices, passing on unanswered
   requests after 3 days, and the 6 pm round-up. */

const TICK_MS = 15_000
const ROUND_UP_HOUR = 18

/** Everyone with a device, with their own newest sign-in (used only for themselves). */
function reachable (): Account[] {
  return all<{ immich_token: string, user_id: string, name: string, email: string, is_admin: number }>(`
    SELECT s.immich_token, s.user_id, s.name, s.email, s.is_admin, MAX(s.created_at) FROM sessions s
    WHERE s.expires_at > ? AND s.sid_hash IN (SELECT sid_hash FROM push_devices) GROUP BY s.user_id`, nowIso())
    .map(r => ({ token: r.immich_token, userId: r.user_id, name: r.name, email: r.email, isAdmin: !!r.is_admin }))
}

/** One message per album a day, at 6 pm where the person is. */
export async function roundUps (now = new Date()): Promise<number> {
  let queued = 0
  for (const account of reachable()) {
    const tz = devicesOf(account.userId)[0]?.tz
    if (!tz || localTime(now, tz).hour !== ROUND_UP_HOUR) continue
    const key = 'roundup:' + account.userId
    const today = localDay(now, tz)
    const claimed = run(`INSERT INTO living_settings (key, value) VALUES (?, ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE value != excluded.value`, key, today).changes
    if (!claimed) continue
    const prefs = noticePrefs(account.userId)
    if (!prefs.photos && !prefs.stickers) continue
    const muted = mutedAlbums(account.userId)
    for (const { id } of seenAlbums(account.userId)) {
      if (muted.has(id) || !albumRules(id).roundUp) continue
      const album = await albumForUser(account, id)
      if (!album || !roleIn(album, account.userId)) continue
      const view = { album, owners: await albumOwners(account, id), hidden: hiddenFrom(account, id) }
      const items = feed(account, view, new Date(now.getTime() - 24 * 3600e3).toISOString())
      const count = (kind: string) => items.filter(i => i.kind === kind).reduce((n, i) => n + i.thumbs.length + i.more, 0)
      const photos = prefs.photos ? count('photos') : 0
      const comments = prefs.photos ? items.filter(i => i.kind === 'comment').length : 0
      const stickers = prefs.stickers ? items.filter(i => i.kind === 'sticker').length : 0
      const parts = [
        photos && plural(photos, 'new photo', 'new photos'),
        comments && plural(comments, 'comment', 'comments'),
        stickers && 'stickers on ' + plural(stickers, 'photo', 'photos') + ' of yours'
      ].filter(Boolean) as string[]
      if (!parts.length) continue
      const body = parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0]
      run('INSERT INTO notices (user_id, merge_key, title, body, url, send_after) VALUES (?, ?, ?, ?, ?, ?)',
        account.userId, 'roundup:' + id, 'Today in ' + album.albumName, body, '/open/' + id, now.toISOString())
      queued++
    }
  }
  return queued
}

export async function tick (now = new Date(), send?: Sender): Promise<void> {
  escalateOverdue(now)
  await roundUps(now)
  await sendDue(now, send)
}

export function startClock (): void {
  let busy = false
  setInterval(() => {
    if (busy) return
    busy = true
    tick().catch(e => log.error('Living album clock: ' + e)).finally(() => { busy = false })
  }, TICK_MS).unref()
}
