import type { SQLInputValue } from 'node:sqlite'
import { openDb } from '../attribution/db'

/** Thin typed wrappers so the feature modules read as SQL, not plumbing. */

export function all<T> (sql: string, ...args: SQLInputValue[]): T[] {
  return openDb().prepare(sql).all(...args) as unknown as T[]
}

export function one<T> (sql: string, ...args: SQLInputValue[]): T | undefined {
  return openDb().prepare(sql).get(...args) as unknown as T | undefined
}

export function run (sql: string, ...args: SQLInputValue[]): { changes: number, id: number } {
  const r = openDb().prepare(sql).run(...args)
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) }
}

export function transaction<T> (fn: () => T): T {
  const db = openDb()
  db.exec('BEGIN')
  try {
    const value = fn()
    db.exec('COMMIT')
    return value
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

/** "?,?,?" for an IN (...) list. */
export function marks (list: unknown[]): string {
  return list.map(() => '?').join(',')
}

export function nowIso (offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString()
}

/** One line of text from a person: control characters out, length capped. */
export function cleanText (value: unknown, max: number): string {
  // eslint-disable-next-line no-control-regex
  return String(value ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max)
}

/** Person-facing problem with a request; routes turn it into { error }. */
export class LivingError extends Error {
  constructor (public status: number, message: string) {
    super(message)
  }
}
