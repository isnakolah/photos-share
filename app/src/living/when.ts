import type { Request } from 'express-serve-static-core'

/*
  Dates as people say them. Pages set a small `tz` cookie (see view/layout.tsx)
  so "Today" means the viewer's today, not the server's.
*/

export function validTz (tz: unknown): string | undefined {
  if (typeof tz !== 'string' || !tz || tz.length > 60) return undefined
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz })
    return tz
  } catch {
    return undefined
  }
}

export function viewerTz (req: Request): string {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)tz=([^;]+)/)
  let raw = ''
  try { raw = m ? decodeURIComponent(m[1]) : '' } catch { /* malformed cookie */ }
  return validTz(raw) || 'UTC'
}

/** "2026-12-14" in the given zone: sortable and comparable. */
export function localDay (at: Date | string, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at))
}

export function localTime (at: Date, tz: string): { hour: number, minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at)
  const get = (t: string) => Number(parts.find(p => p.type === t)?.value || 0)
  return { hour: get('hour'), minute: get('minute') }
}

function daysApart (at: string, tz: string, now: Date): number {
  return Math.round((Date.parse(localDay(now, tz)) - Date.parse(localDay(at, tz))) / 86400e3)
}

/** Today, Yesterday, Saturday, 3 December */
export function dayName (at: string, tz: string, now = new Date()): string {
  const days = daysApart(at, tz, now)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days > 1 && days < 7) return new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'long' }).format(new Date(at))
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'long' }).format(new Date(at))
}

export function clock (at: string, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(at)).toLowerCase()
}

/** Just now, 10 minutes ago, 2 hours ago, then the clock time. */
export function ago (at: string, tz: string, now = new Date()): string {
  const min = Math.floor((now.getTime() - Date.parse(at)) / 60e3)
  if (min < 1) return 'just now'
  if (min < 60) return min === 1 ? '1 minute ago' : min + ' minutes ago'
  const h = Math.floor(min / 60)
  if (h < 12 && daysApart(at, tz, now) === 0) return h === 1 ? '1 hour ago' : h + ' hours ago'
  return clock(at, tz)
}

export function plural (n: number, one: string, many: string): string {
  return n + ' ' + (n === 1 ? one : many)
}

/** "Kamau", "Kamau and Amina", "Kamau and 2 others" */
export function names (list: string[]): string {
  const unique = [...new Set(list)]
  if (unique.length < 2) return unique[0] || 'Someone'
  if (unique.length === 2) return unique[0] + ' and ' + unique[1]
  return unique[0] + ' and ' + (unique.length - 1) + ' others'
}
