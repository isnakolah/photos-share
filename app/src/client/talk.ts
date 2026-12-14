// Comments and stickers beside the open photo: a docked panel on computers, a
// sheet from the bottom on phones. Also the photo's three-dots button.

import { state, MOBILE_BREAKPOINT } from './state.js'
import { $, api, el, showError, toast } from './common.js'
import { avatar } from './people.js'
import { updateTileBadge } from './tile-badge.js'
import type { GalleryItem } from '../shared/types.js'

interface Comment { id: number, userId: string, name: string, text: string, at: string, edited: boolean, mine: boolean }
interface Talk {
  comments: Comment[]
  stickers: Array<{ kind: string, label: string, count: number, mine: boolean, who: string }>
  canComment: boolean
  closed: string
}

const ICON = {
  talk: '<svg class="pswp__icn" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="currentColor" d="M9,22A1,1 0 0,1 8,21V18H4A2,2 0 0,1 2,16V4C2,2.89 2.9,2 4,2H20A2,2 0 0,1 22,4V16A2,2 0 0,1 20,18H13.9L10.2,21.71C10,21.9 9.75,22 9.5,22H9M10,16V19.08L13.08,16H20V4H4V16H10Z"/></svg>',
  more: '<svg class="pswp__icn" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="currentColor" d="M12,16A2,2 0 0,1 14,18A2,2 0 0,1 12,20A2,2 0 0,1 10,18A2,2 0 0,1 12,16M12,10A2,2 0 0,1 14,12A2,2 0 0,1 12,14A2,2 0 0,1 10,12A2,2 0 0,1 12,10M12,4A2,2 0 0,1 14,6A2,2 0 0,1 12,8A2,2 0 0,1 10,6A2,2 0 0,1 12,4Z"/></svg>',
  dots: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12,16A2,2 0 0,1 14,18A2,2 0 0,1 12,20A2,2 0 0,1 10,18A2,2 0 0,1 12,16M12,10A2,2 0 0,1 14,12A2,2 0 0,1 12,14A2,2 0 0,1 10,12A2,2 0 0,1 12,10M12,4A2,2 0 0,1 14,6A2,2 0 0,1 12,8A2,2 0 0,1 10,6A2,2 0 0,1 12,4Z"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M2,21L23,12L2,3V10L17,12L2,14V21Z"/></svg>'
}

// PhotoSwipe has no bundled types here; only what we touch
interface Pswp {
  currIndex: number
  element: HTMLElement
  on: (event: string, cb: () => void) => void
  updateSize: (force: boolean) => void
}

let openOnce = new URLSearchParams(location.search).get('talk') === '1'
let pswp: Pswp | null = null
let panel: HTMLElement | null = null
let showTalk: ((open: boolean) => void) | null = null

const current = (): GalleryItem | undefined => pswp ? state.items[pswp.currIndex] : undefined
const path = (item: GalleryItem) => `/albums/${state.albumId}/photos/${item.id}`

/** Open the comments of the photo on screen (from its menu). */
export function openTalk () {
  showTalk?.(true)
  // Phones would pop the keyboard up over the comments
  if (window.innerWidth >= MOBILE_BREAKPOINT) panel?.querySelector('textarea')?.focus()
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function registerTalk (lightbox: any) {
  const living = state.living
  if (!living) return

  // Typing in the panel, or answering a dialog, must not also drive the photo
  lightbox.on('keydown', (e: { originalEvent: KeyboardEvent, preventDefault: () => void }) => {
    const inPanel = panel?.contains(e.originalEvent.target as Node)
    if (document.querySelector('dialog[open]')) e.preventDefault()
    else if (e.originalEvent.key === 'Escape' && state.talkOpen) {
      e.preventDefault()
      showTalk?.(false)
    } else if (inPanel) e.preventDefault()
  })

  lightbox.on('uiRegister', () => {
    pswp = lightbox.pswp as Pswp
    const ui = lightbox.pswp.ui

    if (living.comments) {
      ui.registerElement({
        name: 'talk-button',
        order: 10,
        isButton: true,
        ariaLabel: 'Comments',
        html: ICON.talk + '<span class="talk-count" hidden></span>',
        onInit: (button: HTMLElement, p: Pswp) => {
          button.title = 'Comments'
          const count = button.querySelector<HTMLElement>('.talk-count')!
          const update = () => {
            const n = current()?.comments || 0
            count.textContent = String(n)
            count.hidden = !n
            button.setAttribute('aria-label', n ? `Comments (${n})` : 'Comments')
          }
          update()
          p.on('change', update)
          document.addEventListener('ipp:talk-count', update)
          p.on('destroy', () => document.removeEventListener('ipp:talk-count', update))
          button.addEventListener('click', () => showTalk?.(!state.talkOpen))
        }
      })
      mountPanel(pswp)
    }

    ui.registerElement({
      name: 'more-button',
      order: 11,
      isButton: true,
      ariaLabel: 'More options',
      html: ICON.more,
      onInit: (button: HTMLElement) => {
        button.title = 'More options'
        button.setAttribute('aria-haspopup', 'dialog')
        button.addEventListener('click', () => {
          const item = current()
          if (item) document.dispatchEvent(new CustomEvent('ipp:photo-menu', { detail: item }))
        })
      }
    })
  })
}

function mountPanel (p: Pswp) {
  const box = el('aside', 'talk')
  box.setAttribute('aria-label', 'Comments')
  panel = box
  // The photo viewer listens for taps, drags and the wheel on everything inside it
  for (const type of ['pointerdown', 'pointerup', 'pointermove', 'wheel', 'touchstart', 'touchmove', 'touchend', 'click', 'dblclick']) {
    box.addEventListener(type, e => e.stopPropagation())
  }

  const head = el('header', 'talk-head')
  const title = el('h2', '', 'Comments')
  const close = el('button', 'icon-btn')
  close.type = 'button'
  close.setAttribute('aria-label', 'Close comments')
  close.innerHTML = ICON.close
  head.append(title, close)
  const stickers = el('div', 'talk-stickers')
  const list = el('ul', 'talk-list')
  list.setAttribute('aria-live', 'polite')

  const form = el('form', 'talk-form')
  const editing = el('p', 'talk-editing')
  editing.hidden = true
  const cancel = el('button', 'quiet-link', 'Cancel')
  cancel.type = 'button'
  editing.append('Change your comment', cancel)
  const error = el('p', 'form-error')
  error.hidden = true
  const row = el('div', 'talk-row')
  const input = el('textarea')
  input.rows = 1
  input.maxLength = 1000
  input.placeholder = 'Say something'
  input.setAttribute('aria-label', 'Write a comment')
  const send = el('button', 'btn btn-primary talk-send')
  send.type = 'submit'
  send.setAttribute('aria-label', 'Post comment')
  send.innerHTML = ICON.send
  row.append(input, send)
  form.append(editing, error, row)
  const closedNote = el('p', 'talk-closed')
  closedNote.hidden = true
  box.append(head, stickers, list, form, closedNote)
  p.element.append(box)

  let shown = '' // photo the panel is showing
  let editId: number | null = null

  const setCount = (item: GalleryItem, n: number) => {
    item.comments = n || undefined
    updateTileBadge(item)
    document.dispatchEvent(new CustomEvent('ipp:talk-count'))
  }

  const stopEditing = () => {
    editId = null
    editing.hidden = true
    input.value = ''
    grow()
  }
  const grow = () => {
    input.style.height = 'auto'
    input.style.height = Math.min(input.scrollHeight + 4, 140) + 'px'
  }

  const render = (item: GalleryItem, talk: Talk) => {
    setCount(item, talk.comments.length)
    stickers.replaceChildren(...talk.stickers.map(s => {
      const b = el('button', 'talk-sticker' + (s.mine ? ' is-on' : ''))
      b.type = 'button'
      b.dataset.kind = s.kind
      b.setAttribute('aria-pressed', String(s.mine))
      b.disabled = !talk.canComment
      if (s.who) b.title = s.who
      b.append(s.label)
      if (s.count) b.append(el('span', '', String(s.count)))
      b.addEventListener('click', async () => {
        try { draw(item, await api<Talk>('POST', path(item) + '/stickers', { kind: s.kind, on: !s.mine })) } catch (e) { toast((e as Error).message) }
      })
      return b
    }))
    list.replaceChildren(...talk.comments.map(c => commentRow(item, c)))
    if (!talk.comments.length) list.append(el('li', 'talk-empty', talk.canComment ? 'No comments yet. Start it off.' : 'No comments.'))
    form.hidden = !talk.canComment
    closedNote.hidden = talk.canComment
    closedNote.textContent = talk.closed
  }
  // Answers can arrive after the person has moved to another photo
  const draw = (item: GalleryItem, talk: Talk) => { if (shown === item.id) render(item, talk); else setCount(item, talk.comments.length) }

  const load = async () => {
    const item = current()
    if (!state.talkOpen || !item || shown === item.id) return
    shown = item.id
    stopEditing()
    showError(error, null)
    stickers.replaceChildren()
    list.replaceChildren(el('li', 'talk-empty', 'Loading…'))
    try {
      draw(item, await api<Talk>('GET', path(item) + '/talk'))
    } catch (e) {
      if (shown === item.id) list.replaceChildren(el('li', 'talk-empty', (e as Error).message))
    }
  }
  const reload = () => { shown = ''; return load() }

  const commentRow = (item: GalleryItem, c: Comment) => {
    const li = el('li', 'talk-item')
    const body = el('div', 'talk-body')
    const by = el('p', 'talk-by')
    by.append(el('strong', '', c.mine ? 'You' : c.name), el('span', '', shortAgo(c.at) + (c.edited ? ' · edited' : '')))
    body.append(by, el('p', 'talk-text', c.text))
    li.append(avatar(c.name), body)
    if (c.mine || state.living?.isOwner) {
      const more = el('button', 'icon-btn talk-more')
      more.type = 'button'
      more.setAttribute('aria-label', `Options for ${c.mine ? 'your' : c.name + '\'s'} comment`)
      more.innerHTML = ICON.dots
      more.addEventListener('click', () => commentMenu(item, c))
      li.append(more)
    }
    return li
  }

  const commentMenu = (item: GalleryItem, c: Comment) => {
    const dialog = $<HTMLDialogElement>('comment-menu')
    const menu = $('comment-menu-list')
    if (!dialog || !menu) return
    $('comment-menu-title')!.textContent = c.mine ? 'Your comment' : c.name + '\'s comment'
    $('comment-menu-sub')!.textContent = c.mine ? '' : 'You can do this because it\'s your album.'
    const option = (label: string, sub: string, run: () => void | Promise<void>) => {
      const b = el('button', 'menu-item')
      b.type = 'button'
      b.append(el('strong', '', label), el('small', '', sub))
      b.addEventListener('click', async () => {
        dialog.close()
        try { await run() } catch (e) { toast((e as Error).message) }
      })
      return b
    }
    const remove = async () => {
      await api('DELETE', '/comments/' + c.id)
      await reload()
      toast(c.mine ? 'Your comment is gone' : `${c.name}'s comment is gone`, {
        label: 'Undo',
        run: () => { api('POST', `/comments/${c.id}/restore`).then(reload, e => toast(e.message)) }
      })
    }
    menu.replaceChildren()
    if (c.mine) {
      menu.append(
        option('Change it', 'Others will see it was edited', () => {
          editId = c.id
          editing.hidden = false
          input.value = c.text
          grow()
          input.focus()
        }),
        option('Delete it', 'You can undo for a moment', remove)
      )
    } else {
      const paused = !!state.living?.paused.includes(c.userId)
      const pause = async (on: boolean) => {
        await api('POST', `/albums/${state.albumId}/comment-pauses`, { userId: c.userId, paused: on })
        const living = state.living!
        living.paused = on ? [...living.paused, c.userId] : living.paused.filter(id => id !== c.userId)
        if (on) toast(`${c.name}'s comments are paused`, { label: 'Undo', run: () => { pause(false).catch(e => toast(e.message)) } })
        else toast(`${c.name} can comment again`)
      }
      menu.append(
        option('Remove it for everyone', `${c.name} is told you removed it`, remove),
        option(paused ? `Let ${c.name} comment again` : `Pause ${c.name}'s comments`, paused ? 'Their comments are paused now' : 'They can still see and add photos', () => pause(!paused))
      )
    }
    dialog.showModal()
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    const item = current()
    const text = input.value.trim()
    if (!item || !text || send.disabled) return
    send.disabled = true
    showError(error, null)
    try {
      if (editId) {
        await api('PATCH', '/comments/' + editId, { text })
        stopEditing()
        await reload()
      } else {
        const talk = await api<Talk>('POST', path(item) + '/comments', { text })
        stopEditing()
        draw(item, talk)
        list.scrollTop = list.scrollHeight
      }
    } catch (err) {
      showError(error, (err as Error).message)
    } finally {
      send.disabled = false
    }
  })
  input.addEventListener('input', grow)
  input.addEventListener('keydown', (e) => {
    // Enter posts on a computer; phones keep it for new lines
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
      e.preventDefault()
      form.requestSubmit()
    }
  })
  cancel.addEventListener('click', stopEditing)
  close.addEventListener('click', () => showTalk?.(false))

  showTalk = (open: boolean) => {
    state.talkOpen = open
    document.documentElement.classList.toggle('talk-open', open)
    box.inert = !open
    p.updateSize(true)
    load()
  }
  p.on('change', load)
  p.on('destroy', () => {
    document.documentElement.classList.remove('talk-open')
    panel = null
    pswp = null
    showTalk = null
  })
  if (openOnce) {
    openOnce = false
    state.talkOpen = true
  }
  box.inert = !state.talkOpen
  document.documentElement.classList.toggle('talk-open', state.talkOpen)
  // currIndex is only set once the viewer has finished opening
  setTimeout(() => { if (panel === box) { p.updateSize(true); load() } }, 0)
}

/** "now", "20m", "2h", "3d", "12 Dec" */
export function shortAgo (iso: string, now = Date.now()): string {
  const min = Math.floor((now - Date.parse(iso)) / 60e3)
  if (min < 1) return 'now'
  if (min < 60) return min + 'm'
  if (min < 24 * 60) return Math.floor(min / 60) + 'h'
  if (min < 7 * 24 * 60) return Math.floor(min / 1440) + 'd'
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(new Date(iso))
}
