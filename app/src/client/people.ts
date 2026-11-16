// The "add people" picker (markup: src/view/people.tsx). Everyone with an
// account who isn't in the album yet, as a searchable list of tickable rows:
// pick several, choose what they can do, add them in one go. Shared by album
// settings and the second step of "New album".

export interface Person { id: string, name: string, email?: string, role?: 'owner' | 'editor' | 'viewer' }
export type Role = 'editor' | 'viewer'

const COLOURS = ['pink', 'sun', 'mint', 'grape', 'sky', 'coral']

/** Same colour and initials as the server-rendered avatars (view/layout.tsx). */
export function avatar (name: string): HTMLSpanElement {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0
  const parts = name.trim().split(/\s+/)
  const span = document.createElement('span')
  span.className = 'avatar avatar-sm c-' + COLOURS[h % COLOURS.length]
  span.textContent = (parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] || '?')[0]).toUpperCase()
  span.setAttribute('aria-hidden', 'true')
  return span
}

export function plural (n: number, one: string, many: string): string {
  return n + ' ' + (n === 1 ? one : many)
}

/**
 * Does this person match what the owner typed in the search box?
 * `query` is already trimmed and lower-cased, and never empty.
 */
function matchesPerson (person: Person, query: string): boolean {
  // Anywhere in the name, or in the email before the @ (so "gmail" doesn't
  // match everyone); accents ignored; every word typed has to match somewhere.
  const haystack = fold(person.name + ' ' + (person.email || '').split('@')[0])
  return fold(query).split(/\s+/).every(word => haystack.includes(word))
}

/** Lower-case and strip accents, so "zoe" finds "Zoë". */
function fold (s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

export interface PeoplePicker {
  /** Show these people as addable (clears ticks for anyone no longer listed). */
  setPeople (people: Person[]): void
  /** Untick everyone and clear the search. */
  reset (): void
  focus (): void
}

/**
 * Wire up one picker. `onAdd` does the actual adding; when it resolves the
 * picker resets, when it throws the selection is kept so nothing is lost.
 */
export function mountPeoplePicker (root: HTMLElement, onAdd: (userIds: string[], role: Role, names: string[]) => Promise<void>): PeoplePicker {
  const search = root.querySelector<HTMLInputElement>('[data-pick-search]')!
  const list = root.querySelector<HTMLElement>('[data-pick-list]')!
  const empty = root.querySelector<HTMLElement>('[data-pick-empty]')!
  const button = root.querySelector<HTMLButtonElement>('[data-pick-add]')!
  let people: Person[] = []
  const picked = new Set<string>()

  const updateButton = () => {
    button.disabled = picked.size === 0
    button.textContent = picked.size === 0 ? 'Pick people to add' : `Add ${plural(picked.size, 'person', 'people')}`
  }

  const render = () => {
    const query = search.value.trim().toLowerCase()
    // Ticked people stay in view while searching, so a selection is never hidden
    const shown = people.filter(p => picked.has(p.id) || !query || matchesPerson(p, query))
    list.replaceChildren(...shown.map(p => {
      const li = document.createElement('li')
      const label = document.createElement('label')
      label.className = 'pick-row'
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.value = p.id
      box.checked = picked.has(p.id)
      box.addEventListener('change', () => {
        if (box.checked) picked.add(p.id)
        else picked.delete(p.id)
        updateButton()
      })
      const text = document.createElement('span')
      text.className = 'pick-text'
      const name = document.createElement('span')
      name.className = 'pick-name'
      name.textContent = p.name
      text.append(name)
      if (p.email) {
        const email = document.createElement('span')
        email.className = 'pick-email'
        email.textContent = p.email
        text.append(email)
      }
      const tick = document.createElement('span')
      tick.className = 'pick-tick'
      tick.setAttribute('aria-hidden', 'true')
      label.append(box, avatar(p.name), text, tick)
      li.append(label)
      return li
    }))
    empty.hidden = shown.length > 0
    empty.textContent = query ? `No one matches “${search.value.trim()}”. Someone new? Send them the invite link.` : ''
    updateButton()
  }

  search.addEventListener('input', render)
  // Enter ticks the only match instead of submitting the surrounding form
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const open = [...list.querySelectorAll<HTMLInputElement>('input:not(:checked)')]
    if (open.length === 1) open[0].click()
  })

  button.addEventListener('click', async () => {
    if (!picked.size) return
    const userIds = [...picked]
    const names = people.filter(p => picked.has(p.id)).map(p => p.name)
    const role = (root.querySelector<HTMLInputElement>('input[type=radio]:checked')?.value || 'editor') as Role
    button.disabled = true
    button.textContent = 'Adding…'
    try {
      await onAdd(userIds, role, names)
      reset()
    } catch {
      updateButton()
    }
  })

  function reset () {
    picked.clear()
    search.value = ''
    render()
  }

  return {
    setPeople (next) {
      people = next
      for (const id of [...picked]) if (!next.some(p => p.id === id)) picked.delete(id)
      root.hidden = next.length === 0
      render()
    },
    reset,
    focus: () => search.focus()
  }
}
