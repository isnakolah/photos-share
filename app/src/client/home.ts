// Home page: the "New album" dialog, in two steps. Step 1 names the album
// and creates it (with its invite link). Step 2 picks who's in it, since
// that's the obvious next thing to do, then opens the album.

import { mountPeoplePicker, plural, type Person } from './people.js'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null

async function api<T> (method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch('/api' + path, {
    method,
    headers: { 'X-Requested-With': 'photos-share', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store'
  })
  const data = await res.json().catch(() => ({}))
  if (res.status === 401) location.href = '/login'
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.')
  return data as T
}

function showError (el: HTMLElement | null, message: string | null) {
  if (!el) return
  el.textContent = message || ''
  el.hidden = !message
}

function setupNewAlbum () {
  const button = $<HTMLButtonElement>('new-album')
  const dialog = $<HTMLDialogElement>('album-dialog')
  const form = $<HTMLFormElement>('album-form')
  const input = $<HTMLInputElement>('album-name')
  const error = $('album-error')
  const step2 = $<HTMLFormElement>('album-people')
  const pickerRoot = $('new-album-people')
  const openLink = $<HTMLAnchorElement>('album-open')
  if (!button || !dialog || !form || !input || !step2 || !pickerRoot || !openLink) return

  // The album being set up, once step 1 has created it
  let created: { id: string, url: string } | null = null
  let added = 0

  const picker = mountPeoplePicker(pickerRoot, async (userIds, role, names) => {
    if (!created) return
    try {
      await api('POST', `/albums/${created.id}/people`, { userIds, role })
    } catch (e) {
      showError($('album-people-error'), (e as Error).message)
      throw e
    }
    showError($('album-people-error'), null)
    added += names.length
    openLink.textContent = `Open the album (${plural(added, 'person', 'people')} added)`
    await loadPeople()
  })

  async function loadPeople () {
    if (!created) return
    const { others } = await api<{ others: Person[] }>('GET', `/albums/${created.id}/people`)
    picker.setPeople(others)
    $('album-people-none')!.hidden = others.length > 0
  }

  button.addEventListener('click', () => {
    created = null
    added = 0
    input.value = ''
    showError(error, null)
    form.hidden = false
    step2.hidden = true
    dialog.setAttribute('aria-labelledby', 'album-dialog-title')
    dialog.showModal()
    input.focus()
  })
  dialog.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => dialog.close()))
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close() })
  // Closing during step 2 still lands in the new album: it exists already
  dialog.addEventListener('close', () => { if (created) location.href = created.url })

  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    const name = input.value.trim()
    if (!name) return
    const submit = form.querySelector('button[type=submit]') as HTMLButtonElement
    submit.disabled = true
    submit.textContent = 'Creating…'
    try {
      created = await api<{ id: string, url: string }>('POST', '/albums', { name })
    } catch (err) {
      showError(error, (err as Error).message)
      submit.disabled = false
      submit.textContent = 'Next: add people'
      return
    }
    $('album-people-name')!.textContent = '“' + name + '”'
    openLink.href = created.url
    openLink.textContent = 'Open the album'
    picker.reset()
    form.hidden = true
    step2.hidden = false
    dialog.setAttribute('aria-labelledby', 'album-people-title')
    try {
      await loadPeople()
      picker.focus()
    } catch (err) {
      showError($('album-people-error'), (err as Error).message)
    }
  })

  // Enter in step 2 is handled by the picker; never submit the form
  step2.addEventListener('submit', (e) => e.preventDefault())

  $('album-copy-link')?.addEventListener('click', async () => {
    if (!created) return
    const copy = $<HTMLButtonElement>('album-copy-link')!
    try {
      await navigator.clipboard.writeText(location.origin + created.url)
      copy.textContent = 'Copied!'
    } catch {
      copy.textContent = location.origin + created.url
    }
    window.setTimeout(() => { copy.textContent = 'Copy invite link' }, 2400)
  })
}

setupNewAlbum()
