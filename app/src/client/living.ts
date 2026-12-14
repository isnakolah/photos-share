// The living album on the album page: each photo's menu, hiding a photo just
// for you, asking for photos to come down, and asking friends for a photo.

import { state } from './state.js'
import { $, api, el, listNames, showError, toast } from './common.js'
import { plural } from './people.js'
import { enterSelectMode, exitSelectMode } from './selection.js'
import { removeFromPage } from './manage.js'
import { openTalk } from './talk.js'
import { setupApiForms } from './api-forms.js'
import type { GalleryItem } from '../shared/types.js'

const living = state.living!
const album = () => '/albums/' + state.albumId
const find = (id: string) => state.items.find(it => it.id === id)

/** Whoever added a photo. If they left the album, the owner answers for it. */
function uploaderOf (item: GalleryItem): { id: string, name: string } {
  return living.members.find(m => m.id === item.ownerId) || living.albumOwner
}

// ----- the photo's menu ----------------------------------------------------------------

function openPhotoMenu (item: GalleryItem) {
  const dialog = $<HTMLDialogElement>('photo-menu')
  const list = $('photo-menu-list')
  if (!dialog || !list) return
  const who = item.mine ? 'you' : item.uploadedBy || uploaderOf(item).name
  $('photo-menu-sub')!.textContent = 'Added by ' + who
  const option = (label: string, sub: string, run: () => void) => {
    const b = el('button', 'menu-item')
    b.type = 'button'
    b.append(el('strong', '', label), el('small', '', sub))
    b.addEventListener('click', () => { dialog.close(); run() })
    return b
  }
  list.replaceChildren()
  if (living.comments) list.append(option('Comment', 'Everyone in the album sees it', openTalk))
  if (state.lightboxConfig.showDownload && item.downloadUrl) {
    list.append(option('Download', 'Save the full-size photo', () => {
      const a = el('a')
      a.href = item.downloadUrl!
      a.download = item.downloadFilename || ''
      document.body.append(a)
      a.click()
      a.remove()
    }))
  }
  if (!item.mine) list.append(option('Hide it just for me', 'You won\'t see it in this album again', () => hide([item.id])))
  if (item.deleteKind) {
    list.append(item.deleteKind === 'trash'
      ? option('Delete it', 'It goes to your trash for 30 days', () => requestDelete(item.id))
      : option('Take it out of the album', `${who} keeps their own copy`, () => requestDelete(item.id)))
  }
  if (item.waiting) {
    list.append(el('hr'), option('See the request', 'Someone asked for this one to come down', () => { location.href = '/asks/' + item.waiting }))
  } else if (!item.mine && living.asks) {
    const decider = uploaderOf(item)
    list.append(el('hr'), option('Ask to take it down', decider.id === living.me ? 'You decide this one' : `Private. ${decider.name} decides, not the group`, () => openAsk([item.id])))
  }
  dialog.showModal()
}

function requestDelete (id: string) {
  document.dispatchEvent(new CustomEvent('ipp:delete-request', { detail: { ids: [id] } }))
}

// ----- hide just for me --------------------------------------------------------------------

async function hide (ids: string[]) {
  try {
    await api('POST', album() + '/hidden', { ids, hidden: true })
  } catch (e) {
    toast((e as Error).message)
    return
  }
  removeFromPage(ids)
  toast(plural(ids.length, 'photo', 'photos') + ' hidden just for you', {
    label: 'Undo',
    run: () => { api('POST', album() + '/hidden', { ids, hidden: false }).then(() => location.reload(), e => toast(e.message)) }
  })
}

// ----- ask to take it down -------------------------------------------------------------------

let asking: string[] = []

function openAsk (ids: string[]) {
  const dialog = $<HTMLDialogElement>('ask-dialog')
  if (!dialog) return
  const items = ids.map(find).filter((it): it is GalleryItem => !!it)
  const ask = items.filter(it => !it.mine && !it.waiting)
  if (!ask.length) {
    toast(items.every(it => it.mine) ? 'You added ' + (items.length === 1 ? 'this one' : 'these') + '. You can delete ' + (items.length === 1 ? 'it' : 'them') + ' yourself.' : 'There\'s already a request about ' + (items.length === 1 ? 'this one' : 'these'))
    return
  }
  if (ask.length > 50) {
    toast('You can ask about 50 photos at a time')
    return
  }
  asking = ask.map(it => it.id)
  const n = ask.length
  const groups = new Map<string, { name: string, count: number }>()
  for (const it of ask) {
    const p = uploaderOf(it)
    groups.set(p.id, { name: p.name, count: (groups.get(p.id)?.count || 0) + 1 })
  }
  const people = [...groups.values()]
  const one = people.length === 1 ? people[0].name : ''
  const what = n === 1 ? 'this' : 'these ' + n + ' photos'
  $('ask-title')!.textContent = one ? `Ask ${one} to take ${what} down?` : `Ask to take ${n} photos down?`
  const owner = living.albumOwner
  const seers = [...new Set([...people.map(p => p.name), ...(owner.id === living.me ? [] : [owner.name])])]
  $('ask-private')!.textContent = one ? `Only ${listNames(seers)} ${seers.length === 1 ? 'sees' : 'see'} this` : 'Not shown to the group. They each get one message'

  if (ask.length < items.length) {
    const skipped = items.length - ask.length
    $('ask-private')!.textContent += `. We left out ${skipped} you added or that already ${skipped === 1 ? 'has' : 'have'} a request.`
  }

  const list = $('ask-people')!
  list.hidden = people.length < 2
  list.replaceChildren(...people.map(p => {
    const li = el('li')
    li.append(el('strong', '', p.name), el('span', 'muted', plural(p.count, 'photo', 'photos')))
    return li
  }))
  $('ask-out')!.textContent = `Take ${n === 1 ? 'it' : 'them'} out of this album`
  $('ask-out-sub')!.textContent = one ? `${one} keeps their own copy` : 'They keep their own copies'
  $('ask-delete')!.textContent = `Delete ${n === 1 ? 'it' : 'them'} completely`
  const hideSub = $('ask-hide-sub')
  if (hideSub) hideSub.textContent = `Nobody else sees ${n === 1 ? 'it' : 'them'} until ${one || 'they'} ${one ? 'answers' : 'answer'}`
  const send = $<HTMLButtonElement>('ask-send')!
  send.textContent = 'Ask ' + listNames(people.map(p => p.name))
  send.disabled = false
  $<HTMLFormElement>('ask-form')!.reset()
  showError('ask-error', null)
  dialog.showModal()
}

async function sendAsk (e: SubmitEvent) {
  e.preventDefault()
  const form = e.target as HTMLFormElement
  const picked = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value
  const send = $<HTMLButtonElement>('ask-send')!
  send.disabled = true
  try {
    const r = await api<{ url: string }>('POST', album() + '/asks', {
      ids: asking,
      want: picked('want'),
      why: picked('why'),
      note: $<HTMLTextAreaElement>('ask-note')!.value,
      hide: $<HTMLInputElement>('ask-hide')?.checked
    })
    location.href = r.url
  } catch (err) {
    showError('ask-error', (err as Error).message)
    send.disabled = false
  }
}

// ----- several at once -------------------------------------------------------------------------

function setupSelectMenu () {
  const more = $<HTMLButtonElement>('select-more')
  const dialog = $<HTMLDialogElement>('select-menu')
  const answer = $<HTMLButtonElement>('select-answer')
  if (!more || !dialog) return
  document.addEventListener('ipp:selection', () => {
    more.disabled = !state.selected.size
    if (answer) answer.disabled = !state.selected.size
    if (!state.selectMode) stopPicking()
  })
  more.addEventListener('click', () => {
    $('select-menu-title')!.textContent = plural(state.selected.size, 'photo', 'photos')
    dialog.showModal()
  })
  $('select-hide')?.addEventListener('click', () => { dialog.close(); hide([...state.selected]) })
  $('select-ask')?.addEventListener('click', () => { dialog.close(); openAsk([...state.selected]) })
}

// ----- looking for a photo ------------------------------------------------------------------------

/** The last few days with photos, as choices for "Which day?". */
function dayChoices (): string[] {
  const days = new Set<string>()
  for (const it of state.items) {
    const at = it.localDateTime || it.fileCreatedAt
    if (at) days.add(at.slice(0, 10))
  }
  return [...days].sort().slice(-4).map(d =>
    new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z')))
}

function setupLookFor () {
  const dialog = $<HTMLDialogElement>('lookfor-dialog')
  const form = $<HTMLFormElement>('lookfor-form')
  if (!dialog || !form) return
  const days = $('lookfor-days')!
  for (const label of [...dayChoices(), 'Not sure']) {
    const wrap = el('label')
    const input = el('input')
    input.type = 'radio'
    input.name = 'day'
    input.value = label === 'Not sure' ? '' : label
    input.defaultChecked = label === 'Not sure'
    wrap.append(input, el('span', '', label))
    days.append(wrap)
  }
  const send = $<HTMLButtonElement>('lookfor-send')!
  const update = () => {
    const to = form.querySelector<HTMLInputElement>('input[name="to"]:checked')
    send.textContent = to?.value ? 'Ask ' + to.parentElement!.textContent : 'Ask everyone'
  }
  form.addEventListener('change', update)
  $('lookfor-open')?.addEventListener('click', () => {
    form.reset()
    update()
    showError('lookfor-error', null)
    dialog.showModal()
  })
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    send.disabled = true
    try {
      await api('POST', album() + '/lookups', {
        text: $<HTMLTextAreaElement>('lookfor-text')!.value,
        day: form.querySelector<HTMLInputElement>('input[name="day"]:checked')?.value,
        to: form.querySelector<HTMLInputElement>('input[name="to"]:checked')?.value
      })
      location.reload()
    } catch (err) {
      showError('lookfor-error', (err as Error).message)
      send.disabled = false
    }
  })
}

let picking = '' // question being answered from photos already here
let asker = ''

function stopPicking () {
  picking = ''
  document.body.classList.remove('picking-answer')
  const b = $('select-answer')
  if (b) b.hidden = true
}

function setupAnswers () {
  const dialog = $<HTMLDialogElement>('have-dialog')
  if (!dialog) return
  let lookup = ''
  for (const b of document.querySelectorAll<HTMLElement>('[data-have]')) {
    b.addEventListener('click', () => {
      lookup = b.dataset.have!
      asker = b.dataset.asker || 'your friend'
      dialog.showModal()
    })
  }
  $('have-upload')?.addEventListener('click', () => {
    dialog.close()
    // Picked up by extras.ts, so the server links these uploads to the question
    state.answering = lookup
    $('upload-input')?.click()
  })
  $('have-pick')?.addEventListener('click', () => {
    dialog.close()
    exitSelectMode()
    enterSelectMode()
    picking = lookup
    document.body.classList.add('picking-answer')
    $('select-answer')!.hidden = false
    $('gallery')?.scrollIntoView({ behavior: 'smooth' })
    toast(`Tap the photo ${asker} is looking for`)
  })
  $('select-answer')?.addEventListener('click', async () => {
    try {
      await api('POST', `/lookups/${picking}/answers`, { ids: [...state.selected] })
      const name = asker
      exitSelectMode()
      toast(`Sent to ${name}`)
      setTimeout(() => location.reload(), 900)
    } catch (e) { toast((e as Error).message) }
  })
}

function setup () {
  document.addEventListener('ipp:photo-menu', e => openPhotoMenu((e as CustomEvent<GalleryItem>).detail))
  $('ask-form')?.addEventListener('submit', sendAsk)
  $('unhide-all')?.addEventListener('click', () => {
    api('POST', album() + '/hidden', { hidden: false }).then(() => location.reload(), e => toast(e.message))
  })
  setupApiForms()
  setupSelectMenu()
  setupLookFor()
  setupAnswers()
  // "Pick some" on the photos-of-you page
  if (new URLSearchParams(location.search).get('pick') === '1') enterSelectMode()
}

if (state.living) setup()
