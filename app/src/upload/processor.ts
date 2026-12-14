import fs from 'fs'
import path from 'path'
import { invalidateAllShares } from '../immich'
import { getSessionByRef } from '../account/session'
import { log } from '../utils/log'
import { isProcessed, markDone, markError, recordPending } from '../attribution/db'
import { addToAlbum, uploadAsset } from './immichAdmin'
import { fileDate } from './validate'
import { forgetAlbumOwners } from '../living/album'
import { answerFromUpload } from '../living/lookups'

/*
  Hands finished tus uploads to Immich in the background.

  The last PATCH of a tus upload returns as soon as the bytes are on disk.
  Pushing a multi-GB video into Immich can take longer than Cloudflare's 100s
  origin timeout, so that work happens here and the browser polls
  /share/upload/status for the outcome.
*/

export interface UploadMeta {
  // Always 'member': a signed-in account (uploads before accounts are gone)
  mode: 'member'
  // Hash of the uploader's session id, to look up their Immich token
  accountRef: string
  albumId: string
  albumName: string
  uploader: string
  filename: string
  filetype: string
  lastModified: string
  // Question this photo answers (living/lookups.ts), or ''
  lookup?: string
  ip: string
  userAgent: string
}

export interface Job {
  uploadId: string
  filePath: string
  size: number
  meta: UploadMeta
}

const CONCURRENCY = 2
const MAX_ATTEMPTS = 3
const queue: Job[] = []
const queued = new Set<string>()
let running = 0

export function enqueue (job: Job): void {
  if (queued.has(job.uploadId)) return
  recordPending({
    uploadId: job.uploadId,
    uploader: job.meta.uploader,
    shareKey: '',
    albumId: job.meta.albumId,
    albumName: job.meta.albumName,
    filename: job.meta.filename,
    size: job.size,
    mimeType: job.meta.filetype,
    ip: job.meta.ip,
    userAgent: job.meta.userAgent
  })
  queued.add(job.uploadId)
  queue.push(job)
  pump()
}

function pump (): void {
  while (running < CONCURRENCY && queue.length) {
    const job = queue.shift() as Job
    running++
    run(job)
      .catch(e => log.error('Upload job crashed: ' + e))
      .finally(() => {
        running--
        queued.delete(job.uploadId)
        pump()
      })
  }
}

async function run (job: Job): Promise<void> {
  let lastError = ''
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await processJob(job)
      return
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      log.warn(`Upload ${job.uploadId} attempt ${attempt} failed: ${lastError}`)
      await new Promise(resolve => setTimeout(resolve, attempt * 3000))
    }
  }
  markError(job.uploadId, lastError)
  log.error(`Upload ${job.uploadId} (${job.meta.filename} from ${job.meta.uploader}) gave up: ${lastError}`)
}

export async function processJob (job: Job): Promise<void> {
  const { meta } = job
  const account = getSessionByRef(meta.accountRef)
  if (!account) throw new Error('Signed out before the upload was saved')
  const auth = { bearer: account.token }
  // Uploaded with the person's own token, so Immich records them as the owner
  const result = await uploadAsset(job.filePath, {
    filename: meta.filename,
    mimeType: meta.filetype,
    fileCreatedAt: fileDate(meta.lastModified)
  }, auth)
  // Uploading doesn't touch any album; add it explicitly.
  // Already-in-album comes back as a per-id error, which is fine.
  await addToAlbum(meta.albumId, [result.id], auth)

  const duplicate = result.status === 'duplicate'
  markDone(job.uploadId, result.id, duplicate)
  invalidateAllShares()
  forgetAlbumOwners(meta.albumId)
  if (meta.lookup) answerFromUpload(account, Number(meta.lookup), meta.albumId, result.id)
  log(`Upload ${meta.filename} from ${meta.uploader} -> asset ${result.id}${duplicate ? ' (duplicate)' : ''}`)
  removeFiles(job.filePath)
}

function removeFiles (filePath: string): void {
  for (const f of [filePath, filePath + '.json']) {
    fs.rm(f, { force: true }, () => {})
  }
}

/**
 * After a restart, re-queue uploads that finished transferring but never made
 * it into Immich. FileStore keeps `<id>` (bytes) and `<id>.json` (metadata)
 * side by side.
 */
export function recoverPending (directory: string): void {
  let entries: string[] = []
  try {
    entries = fs.readdirSync(directory).filter(f => f.endsWith('.json'))
  } catch (e) {
    return
  }
  for (const file of entries) {
    try {
      const info = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'))
      const id = String(info.id)
      const filePath = path.join(directory, id)
      if (!fs.existsSync(filePath)) continue
      const size = fs.statSync(filePath).size
      if (typeof info.size !== 'number' || size !== info.size) continue
      if (isProcessed(id)) {
        removeFiles(filePath)
        continue
      }
      log('Recovering finished upload ' + id)
      enqueue({ uploadId: id, filePath, size, meta: info.metadata as UploadMeta })
    } catch (e) {
      log.warn('Skipping unreadable upload record ' + file + ': ' + e)
    }
  }
}
