import webpush from 'web-push'
import { log } from '../utils/log'
import { all, nowIso, one, run } from './rows'
import { localTime } from './when'

/*
  Notifications to people's phones and computers (Web Push).

  Nothing is sent while handling a request. Notices go into an outbox and a
  timer (see clock.ts) sends whatever is due, which gives us quiet hours, lets
  an undone comment take its notice back, and survives restarts.

  The signing keys are made once and kept in the database: there's no secret to
  set up, and changing them would silently cut off every subscribed device.
*/

export type NoticeKind = 'asks' | 'comments' | 'lookups' | 'photos' | 'stickers'

export const NOTICE_DEFAULTS: Record<NoticeKind, boolean> = {
  asks: true, comments: true, lookups: true, photos: true, stickers: false
}

const QUIET_FROM = 22
const QUIET_TO = 7

export interface Device { endpoint: string, p256dh: string, auth: string, tz: string }

// ----- keys ----------------------------------------------------------------------

function setting (key: string): string | undefined {
  return one<{ value: string }>('SELECT value FROM living_settings WHERE key = ?', key)?.value
}

export function pushKeys (): { publicKey: string, privateKey: string } {
  const saved = setting('vapid')
  if (saved) return JSON.parse(saved)
  const keys = webpush.generateVAPIDKeys()
  run('INSERT OR IGNORE INTO living_settings (key, value) VALUES (?, ?)', 'vapid', JSON.stringify(keys))
  return JSON.parse(setting('vapid') as string)
}

// ----- devices ----------------------------------------------------------------------

// The server posts to whatever address a device registers, so only accept the
// browsers' own push services. Otherwise it could be pointed at our network.
const PUSH_HOSTS = [/(^|\.)googleapis\.com$/, /(^|\.)google\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/]

export function isPushEndpoint (value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1000) return false
  try {
    const u = new URL(value)
    return u.protocol === 'https:' && !u.port && !u.username && PUSH_HOSTS.some(h => h.test(u.hostname))
  } catch {
    return false
  }
}

/** `sidHash` ties the device to a sign-in: signing out stops its messages. */
export function saveDevice (userId: string, sidHash: string, d: Device): void {
  run(`INSERT INTO push_devices (endpoint, user_id, sid_hash, p256dh, auth, tz) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, sid_hash = excluded.sid_hash,
      p256dh = excluded.p256dh, auth = excluded.auth, tz = excluded.tz`,
  d.endpoint, userId, sidHash, d.p256dh, d.auth, d.tz)
}

export function removeDevice (userId: string, endpoint: string): void {
  run('DELETE FROM push_devices WHERE user_id = ? AND endpoint = ?', userId, endpoint)
}

export function devicesOf (userId: string): Device[] {
  return all<Device>(`SELECT d.endpoint, d.p256dh, d.auth, d.tz FROM push_devices d
    JOIN sessions s ON s.sid_hash = d.sid_hash AND s.user_id = d.user_id
    WHERE d.user_id = ? AND s.expires_at > ? ORDER BY d.created_at DESC`, userId, nowIso())
}

// ----- what people want to hear about ------------------------------------------------

export function noticePrefs (userId: string): Record<NoticeKind, boolean> {
  const prefs = { ...NOTICE_DEFAULTS }
  for (const r of all<{ kind: NoticeKind, enabled: number }>('SELECT kind, enabled FROM notice_prefs WHERE user_id = ?', userId)) {
    if (r.kind in prefs) prefs[r.kind] = !!r.enabled
  }
  return prefs
}

export function setNoticePref (userId: string, kind: NoticeKind, enabled: boolean): void {
  run('INSERT INTO notice_prefs (user_id, kind, enabled) VALUES (?, ?, ?) ON CONFLICT (user_id, kind) DO UPDATE SET enabled = excluded.enabled',
    userId, kind, enabled ? 1 : 0)
}

export function mutedAlbums (userId: string): Set<string> {
  return new Set(all<{ album_id: string }>('SELECT album_id FROM album_mutes WHERE user_id = ?', userId).map(r => r.album_id))
}

export function setMuted (userId: string, albumId: string, muted: boolean): void {
  if (muted) run('INSERT OR IGNORE INTO album_mutes (user_id, album_id) VALUES (?, ?)', userId, albumId)
  else run('DELETE FROM album_mutes WHERE user_id = ? AND album_id = ?', userId, albumId)
}

// ----- outbox -------------------------------------------------------------------------

/** Move a time that falls at night to 7 the next morning, where the person is. */
export function afterQuietHours (at: Date, tz: string): Date {
  const { hour, minute } = localTime(at, tz)
  if (hour >= QUIET_TO && hour < QUIET_FROM) return at
  const hours = hour >= QUIET_FROM ? 24 - hour + QUIET_TO : QUIET_TO - hour
  return new Date(at.getTime() + (hours * 60 - minute) * 60e3)
}

export interface Notice {
  userId: string
  kind: NoticeKind
  albumId: string
  // A newer notice with the same key replaces an unsent one
  key: string
  title: string
  body: string
  url: string
}

/** Queue a notice, unless this person has no device or doesn't want it. */
export function notify (n: Notice, now = new Date()): void {
  const device = devicesOf(n.userId)[0]
  if (!device || !noticePrefs(n.userId)[n.kind]) return
  // Muting an album never hides a request someone is waiting on
  if (n.kind !== 'asks' && mutedAlbums(n.userId).has(n.albumId)) return
  takeBack(n.key, n.userId)
  run('INSERT INTO notices (user_id, merge_key, title, body, url, send_after) VALUES (?, ?, ?, ?, ?, ?)',
    n.userId, n.key, n.title.slice(0, 120), n.body.slice(0, 240), n.url, afterQuietHours(now, device.tz).toISOString())
}

/** Drop unsent notices, e.g. when a comment is deleted before anyone was told. */
export function takeBack (key: string, userId?: string): void {
  if (userId) run('DELETE FROM notices WHERE sent_at IS NULL AND merge_key = ? AND user_id = ?', key, userId)
  else run('DELETE FROM notices WHERE sent_at IS NULL AND merge_key = ?', key)
}

interface NoticeRow { id: number, user_id: string, merge_key: string, title: string, body: string, url: string }

export type Sender = (device: Device, payload: string) => Promise<void>

const sendPush: Sender = async (device, payload) => {
  const { publicKey, privateKey } = pushKeys()
  const base = process.env.PUBLIC_BASE_URL || ''
  await webpush.sendNotification({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, payload, {
    TTL: 24 * 3600,
    timeout: 10_000,
    // Push services want a contact: the site itself, never anyone's email
    vapidDetails: { subject: base.startsWith('https://') ? base : 'https://photos.invalid', publicKey, privateKey }
  })
}

/** Send everything that's due. Marked sent first, so a crash can't repeat a message. */
export async function sendDue (now = new Date(), send: Sender = sendPush): Promise<number> {
  const due = all<NoticeRow>('SELECT id, user_id, merge_key, title, body, url FROM notices WHERE sent_at IS NULL AND send_after <= ? ORDER BY id LIMIT 100', now.toISOString())
  let sent = 0
  for (const n of due) {
    if (!run('UPDATE notices SET sent_at = ? WHERE id = ? AND sent_at IS NULL', now.toISOString(), n.id).changes) continue
    const payload = JSON.stringify({ title: n.title, body: n.body, url: n.url, tag: n.merge_key })
    for (const device of devicesOf(n.user_id)) {
      try {
        await send(device, payload)
        sent++
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode
        // Gone: the browser unsubscribed or was reset
        if (status === 404 || status === 410) run('DELETE FROM push_devices WHERE endpoint = ?', device.endpoint)
        else log.warn('Notification not delivered: ' + (status || (e as Error).message))
      }
    }
  }
  run('DELETE FROM notices WHERE sent_at < ?', new Date(now.getTime() - 7 * 86400e3).toISOString())
  return sent
}
