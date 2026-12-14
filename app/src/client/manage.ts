// Album management on the album page: delete photos (from the selection
// toolbar or the lightbox), and for the owner, album settings (rename,
// people, delete album). The server re-checks every permission.

import { state } from './state.js'
import { enterSelectMode, exitSelectMode } from './selection.js'
import { computeLayoutAndRender } from './virtualisation.js'
import { showAfterChange } from './lightbox.js'
import type { GalleryItem, InitParams } from '../shared/types.js'
import { $, api, showError, toast } from './common.js'
import { avatar, mountPeoplePicker, plural, type Person } from './people.js'

const init: InitParams = JSON.parse(document.getElementById('ipp-init')?.textContent || '{}')
const albumId = init.albumId || ''

// ----- helpers -----------------------------------------------------------------

for (const d of document.querySelectorAll('dialog')) {
  d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => (d as HTMLDialogElement).close()))
  d.addEventListener('click', (e) => { if (e.target === d) (d as HTMLDialogElement).close() })
}

// ----- photo count in the header ------------------------------------------------

function setCount (n: number) {
  const sticker = document.querySelector('.album-head-count .sticker')
  if (sticker) sticker.textContent = plural(n, 'photo', 'photos')
}

// ----- deleting photos --------------------------------------------------------------

let pending: string[] = []
let fromViewer = false // deleting the photo that's open

function openDelete (ids: string[]) {
  const dialog = $<HTMLDialogElement>('delete-dialog')
  const summary = $('delete-summary')
  if (!dialog || !summary) return
  const items = ids.map(id => state.items.find(it => it.id === id)).filter(it => it?.deleteKind)
  pending = items.map(it => it!.id)
  if (!pending.length) {
    toast('You can only delete photos you added.')
    return
  }
  const trash = items.filter(it => it!.deleteKind === 'trash').length
  const remove = items.length - trash
  const skipped = ids.length - items.length
  const line = (text: string) => { const li = document.createElement('li'); li.textContent = text; summary.append(li) }
  summary.replaceChildren()
  fromViewer = ids.length === 1 && !!state.lightbox?.pswp
  if (fromViewer) {
    $('delete-title')!.textContent = 'Delete this photo?'
    line(trash
      ? 'It goes to your trash. You can restore it for 30 days.'
      : `It comes out of the album. ${items[0]!.uploadedBy || 'Whoever added it'} keeps their own copy.`)
  } else {
    $('delete-title')!.textContent = 'Delete ' + plural(items.length, 'photo', 'photos') + '?'
    if (trash) line(`${plural(trash, 'photo', 'photos')} you added will go to the trash. You can restore them for 30 days.`)
    if (remove) line(`${plural(remove, 'photo', 'photos')} other people added will be taken out of this album. They stay in their owner's account.`)
    if (skipped) line(`${plural(skipped, 'photo isn\'t', 'photos aren\'t')} yours, so ${skipped === 1 ? 'it' : 'they'}'ll stay.`)
  }
  showError('delete-error', null)
  const confirm = $<HTMLButtonElement>('delete-confirm')!
  confirm.textContent = fromViewer ? 'Delete' : 'Delete ' + plural(items.length, 'photo', 'photos')
  confirm.disabled = false
  $('delete-keep')!.textContent = items.length === 1 ? 'Keep it' : 'Keep them'
  dialog.showModal()
  confirm.focus() // so Enter confirms
}

/**
 * Photos came or went: redraw the grid. With a photo open, the viewer stays
 * open and shows the one at `viewerIndex`.
 */
function itemsChanged (viewerIndex: number) {
  state.lastContainerW = 0 // force a full re-layout
  computeLayoutAndRender()
  showAfterChange(viewerIndex)
  setCount(state.items.length)
}

/**
 * Take photos out of the grid and the viewer without a reload. If the open
 * photo is one of them, the viewer moves to the previous one (or, for the
 * first photo, the next).
 */
export function removeFromPage (ids: string[]) {
  const gone = new Set(ids)
  const open = state.lightbox?.pswp?.currIndex ?? 0
  const before = state.items.slice(0, open).filter(it => !gone.has(it.id)).length
  const openStays = !!state.items[open] && !gone.has(state.items[open].id)
  state.items = state.items.filter(it => !gone.has(it.id))
  for (const id of ids) state.selected.delete(id)
  exitSelectMode()
  itemsChanged(openStays ? before : before - 1)
}

/** Put a photo back where it was, e.g. when deleting it didn't work. */
function putBack (item: GalleryItem, followers: string[]) {
  if (state.items.some(it => it.id === item.id)) return
  const here = new Map(state.items.map((it, i) => [it.id, i]))
  const next = followers.find(id => here.has(id))
  const at = next === undefined ? state.items.length : here.get(next)!
  const open = state.lightbox?.pswp?.currIndex ?? 0
  state.items.splice(at, 0, item)
  itemsChanged(at <= open ? open + 1 : open)
}

interface Deleted { trashed: string[], removed: string[], refused: string[] }
const deletePath = `/albums/${albumId}/assets/delete`

/** From the open photo: move on at once and delete in the background. */
async function deleteOpenPhoto (id: string) {
  const at = state.items.findIndex(it => it.id === id)
  if (at < 0) return
  const item = state.items[at]
  const followers = state.items.slice(at + 1).map(it => it.id)
  removeFromPage([id])
  try {
    const r = await api<Deleted>('POST', deletePath, { ids: [id] }, true)
    if (r.refused.includes(id)) throw new Error('That one couldn\'t be deleted')
    toast('Deleted')
  } catch (e) {
    putBack(item, followers)
    toast((e as Error).message.replace(/\.$/, '') + '. The photo is back.')
  }
}

async function confirmDelete () {
  if (fromViewer) {
    $<HTMLDialogElement>('delete-dialog')?.close()
    deleteOpenPhoto(pending[0])
    return
  }
  const confirm = $<HTMLButtonElement>('delete-confirm')!
  confirm.disabled = true
  confirm.textContent = 'Deleting…'
  try {
    const r = await api<Deleted>('POST', deletePath, { ids: pending })
    $<HTMLDialogElement>('delete-dialog')?.close()
    removeFromPage([...r.trashed, ...r.removed])
    const done = r.trashed.length + r.removed.length
    toast(done ? `Deleted ${plural(done, 'photo', 'photos')}` + (r.refused.length ? `, ${r.refused.length} skipped` : '') : 'Nothing was deleted')
  } catch (e) {
    showError('delete-error', (e as Error).message)
    confirm.disabled = false
    confirm.textContent = 'Try again'
  }
}

function setupDelete () {
  $('select-start')?.addEventListener('click', () => enterSelectMode())
  const toolbarDelete = $<HTMLButtonElement>('select-delete')
  if (toolbarDelete) {
    toolbarDelete.addEventListener('click', () => openDelete([...state.selected]))
    document.addEventListener('ipp:selection', () => {
      toolbarDelete.disabled = ![...state.selected].some(id => state.items.find(it => it.id === id)?.deleteKind)
    })
  }
  document.addEventListener('ipp:delete-request', (e) => openDelete((e as CustomEvent<{ ids: string[] }>).detail.ids))
  $('delete-confirm')?.addEventListener('click', confirmDelete)
}

// ----- album settings (owner) -----------------------------------------------------

const picker = (() => {
  const root = $('add-person')
  return root
    ? mountPeoplePicker(root, async (userIds, role, names) => {
      try {
        await api('POST', `/albums/${albumId}/people`, { userIds, role })
      } catch (e) {
        showError('people-error', (e as Error).message)
        throw e
      }
      toast(names.length === 1 ? `${names[0]} is in the album` : `${plural(names.length, 'person', 'people')} added to the album`)
      showError('people-error', null)
      await loadPeople()
    })
    : undefined
})()

async function loadPeople () {
  const list = $('people-list')
  if (!list) return
  try {
    const { members, others } = await api<{ members: Person[], others: Person[] }>('GET', `/albums/${albumId}/people`)
    list.replaceChildren()
    for (const m of members) {
      const li = document.createElement('li')
      const who = document.createElement('span')
      who.className = 'person-name'
      who.append(avatar(m.name), document.createTextNode(m.name))
      li.append(who)
      if (m.role === 'owner') {
        const tag = document.createElement('span')
        tag.className = 'role-tag'
        tag.textContent = 'Owner'
        li.append(tag)
      } else {
        const select = document.createElement('select')
        select.setAttribute('aria-label', 'What ' + m.name + ' can do')
        for (const [value, label] of [['editor', 'Can add photos'], ['viewer', 'View only']]) {
          const o = document.createElement('option')
          o.value = value
          o.textContent = label
          o.selected = m.role === value
          select.append(o)
        }
        select.addEventListener('change', async () => {
          try {
            await api('PATCH', `/albums/${albumId}/people/${m.id}`, { role: select.value })
            toast(`${m.name} ${select.value === 'viewer' ? 'can now only view' : 'can add photos again'}`)
          } catch (e) { showError('people-error', (e as Error).message) }
        })
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'icon-btn person-remove'
        remove.setAttribute('aria-label', 'Remove ' + m.name + ' from this album')
        remove.title = 'Remove from album'
        remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z"/></svg>'
        remove.addEventListener('click', async () => {
          // Two taps: the first turns into an explicit "Remove?" confirmation
          if (remove.dataset.armed !== '1') {
            remove.dataset.armed = '1'
            remove.className = 'btn btn-danger btn-sm person-remove'
            remove.textContent = 'Remove?'
            return
          }
          try {
            await api('DELETE', `/albums/${albumId}/people/${m.id}`)
            toast(`${m.name} can't see this album any more`)
            loadPeople()
          } catch (e) { showError('people-error', (e as Error).message) }
        })
        li.append(select, remove)
      }
      list.append(li)
    }
    picker?.setPeople(others)
  } catch (e) {
    list.replaceChildren()
    showError('people-error', (e as Error).message)
  }
}

function setupSettings () {
  const dialog = $<HTMLDialogElement>('album-settings')
  if (!dialog) return
  $('album-settings-open')?.addEventListener('click', () => {
    showError('people-error', null)
    showError('rename-error', null)
    picker?.reset()
    dialog.showModal()
    loadPeople()
  })

  $<HTMLFormElement>('rename-form')?.addEventListener('submit', async (e) => {
    e.preventDefault()
    const name = $<HTMLInputElement>('album-rename')!.value.trim()
    if (!name) return
    try {
      await api('PATCH', `/albums/${albumId}`, { name })
      document.querySelector('.album-title-xl')!.textContent = name
      document.title = name + ' · Photos'
      toast('Album renamed')
      showError('rename-error', null)
    } catch (err) { showError('rename-error', (err as Error).message) }
  })

  const del = $<HTMLButtonElement>('delete-album')
  del?.addEventListener('click', async () => {
    if (del.dataset.armed !== '1') {
      del.dataset.armed = '1'
      del.textContent = 'Yes, delete this album'
      return
    }
    del.disabled = true
    del.textContent = 'Deleting…'
    try {
      const r = await api<{ url: string }>('POST', `/albums/${albumId}/delete`, { trashMine: $<HTMLInputElement>('delete-album-mine')?.checked === true })
      location.href = r.url
    } catch (e) {
      showError('delete-album-error', (e as Error).message)
      del.disabled = false
      del.textContent = 'Delete album'
      del.dataset.armed = ''
    }
  })
  dialog.addEventListener('close', () => {
    if (del) { del.dataset.armed = ''; del.textContent = 'Delete album' }
  })
}

// ----- Momento (admins) -------------------------------------------------------------

// An album can seed any number of Momento projects; the photos are shared.
const BOOK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19,2L14,6.5V17.5L19,13V2M6.5,5C4.55,5 2.45,5.4 1,6.5V21.16C1,21.41 1.25,21.66 1.5,21.66C1.6,21.66 1.65,21.59 1.75,21.59C3.1,20.94 5.05,20.5 6.5,20.5C8.45,20.5 10.55,20.9 12,22C13.35,21.15 15.8,20.5 17.5,20.5C19.15,20.5 20.85,20.81 22.25,21.56C22.35,21.61 22.4,21.59 22.5,21.59C22.75,21.59 23,21.34 23,21.09V6.5C22.4,6.05 21.75,5.75 21,5.5V19C19.9,18.65 18.7,18.5 17.5,18.5C15.8,18.5 13.35,19.15 12,20V6.5C10.55,5.4 8.45,5 6.5,5Z"/></svg>'
interface MomentoProject { id: string, title: string, updatedAt: string, photoCount: number, coverUrl: string | null, url: string }

async function openInMomento (opts: { draftId?: string, fresh?: boolean, title?: string }) {
  // Open the tab right away (inside the click) so pop-up blockers allow it,
  // then point it at the project once Momento has it ready.
  const tab = window.open('about:blank', '_blank')
  if (tab) {
    tab.document.title = 'Opening in Momento…'
    tab.document.body.style.cssText = 'font: 600 18px system-ui; display: grid; place-items: center; height: 100vh; margin: 0; color: #241A4D'
    tab.document.body.textContent = opts.fresh ? 'Setting up your new project in Momento…' : 'Opening your project in Momento…'
  }
  toast(opts.fresh ? 'Starting a new project…' : 'Opening in Momento…')
  try {
    const r = await api<{ url: string, existed: boolean, imported: number }>('POST', `/albums/${albumId}/momento`, opts)
    if (tab) tab.location.href = r.url
    else location.href = r.url
    const button = $('momento-open')
    if (button) {
      button.dataset.hasDraft = '1'
      const label = button.querySelector('span')
      if (label) label.textContent = 'Momento projects'
    }
    toast(r.existed
      ? (r.imported ? `Opened your project with ${plural(r.imported, 'new photo', 'new photos')}` : 'Opened your project')
      : `Created a project with ${plural(r.imported, 'photo', 'photos')}`)
    return true
  } catch (e) {
    tab?.close()
    toast((e as Error).message)
    return false
  }
}

function editedAgo (iso: string) {
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000
  if (!Number.isFinite(seconds)) return ''
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  const steps: Array<[number, Intl.RelativeTimeFormatUnit]> = [[60, 'second'], [60, 'minute'], [24, 'hour'], [7, 'day'], [4.35, 'week'], [12, 'month'], [Infinity, 'year']]
  let value = -seconds
  for (const [size, unit] of steps) {
    if (Math.abs(value) < size) return 'edited ' + rtf.format(Math.round(value), unit)
    value /= size
  }
  return ''
}

function renderMomentoProjects (list: HTMLElement, projects: MomentoProject[], dialog: HTMLDialogElement) {
  list.replaceChildren()
  if (projects.length === 0) {
    const empty = document.createElement('li')
    empty.className = 'muted'
    empty.textContent = 'No projects yet. Start one below.'
    list.append(empty)
    return
  }
  for (const project of projects) {
    const item = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'momento-project'
    let cover: HTMLElement
    if (project.coverUrl) {
      const img = document.createElement('img')
      img.src = project.coverUrl
      img.alt = ''
      img.loading = 'lazy'
      cover = img
    } else {
      // Static icon markup only; project data is always set as text
      cover = document.createElement('span')
      cover.innerHTML = BOOK_ICON
    }
    cover.classList.add('momento-cover')
    const info = document.createElement('span')
    info.className = 'momento-info'
    const title = document.createElement('span')
    title.className = 'momento-title'
    title.textContent = project.title
    const meta = document.createElement('span')
    meta.className = 'momento-meta'
    meta.textContent = [plural(project.photoCount, 'photo', 'photos'), editedAgo(project.updatedAt)].filter(Boolean).join(' · ')
    info.append(title, meta)
    const go = document.createElement('span')
    go.className = 'momento-go'
    go.textContent = 'Open →'
    button.append(cover, info, go)
    button.addEventListener('click', async () => {
      button.disabled = true
      if (await openInMomento({ draftId: project.id })) dialog.close()
      button.disabled = false
    })
    item.append(button)
    list.append(item)
  }
}

async function loadMomentoProjects (dialog: HTMLDialogElement) {
  const list = $('momento-projects')
  if (!list) return
  list.replaceChildren(Object.assign(document.createElement('li'), { className: 'muted', textContent: 'Loading…' }))
  try {
    const r = await api<{ projects: MomentoProject[] }>('GET', `/albums/${albumId}/momento/projects`)
    renderMomentoProjects(list, r.projects, dialog)
  } catch (e) {
    list.replaceChildren(Object.assign(document.createElement('li'), { className: 'muted', textContent: (e as Error).message }))
  }
}

function setupMomento () {
  const button = $('momento-open')
  const dialog = $<HTMLDialogElement>('momento-dialog')
  if (!button) return
  button.addEventListener('click', () => {
    // First design for this album: straight in. Otherwise pick or start a project.
    if (button.dataset.hasDraft === '1' && dialog) {
      dialog.showModal()
      loadMomentoProjects(dialog)
    } else {
      openInMomento({ fresh: true })
    }
  })
  const create = $<HTMLButtonElement>('momento-new')
  const name = $<HTMLInputElement>('momento-new-title')
  create?.addEventListener('click', async () => {
    create.disabled = true
    const ok = await openInMomento({ fresh: true, title: name?.value.trim() || undefined })
    create.disabled = false
    if (ok) {
      if (name) name.value = ''
      dialog?.close()
    }
  })
  name?.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault()
      create?.click()
    }
  })
}

setupDelete()
setupSettings()
setupMomento()
