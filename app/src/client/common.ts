// Small helpers shared by the album page and the living-album pages.

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null

export function el<K extends keyof HTMLElementTagNameMap> (tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

let toastTimer: number | undefined
/** A short message. With `action` it stays longer, so there's time to press it. */
export function toast (message: string, action?: { label: string, run: () => void }) {
  const box = $('toast')
  if (!box) return
  box.replaceChildren(message)
  if (action) {
    const button = el('button', 'toast-action', action.label)
    button.type = 'button'
    button.addEventListener('click', () => { box.hidden = true; action.run() })
    box.append(button)
  }
  box.hidden = false
  box.classList.remove('toast-out')
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    box.classList.add('toast-out')
    window.setTimeout(() => { box.hidden = true }, 250)
  }, action ? 8000 : Math.max(3200, message.length * 70))
}

/** `keepalive` lets a small request finish even if the page is closed right after. */
export async function api<T> (method: string, path: string, body?: unknown, keepalive = false): Promise<T> {
  const res = await fetch('/api' + path, {
    method,
    headers: { 'X-Requested-With': 'photos-share', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    keepalive
  })
  const data = await res.json().catch(() => ({}))
  if (res.status === 401) location.href = '/login?next=' + encodeURIComponent(location.pathname)
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.')
  return data as T
}

export function showError (target: string | HTMLElement | null, message: string | null) {
  const box = typeof target === 'string' ? $(target) : target
  if (!box) return
  box.textContent = message || ''
  box.hidden = !message
}

/** "Amina", "Amina and Kamau", "Amina, Kamau and Otieno" */
export function listNames (names: string[]): string {
  return names.length < 2 ? names[0] || '' : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]
}
