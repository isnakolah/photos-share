// Turning notifications on and off for this phone or computer.

import { api, showError } from './common.js'

type PushState = 'on' | 'off' | 'ios' | 'blocked' | 'unsupported'

// iPads say they're Macs, but Macs have no touch screen
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const onHomeScreen = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

function keyBytes (base64url: string): Uint8Array<ArrayBuffer> {
  const raw = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

async function currentSubscription (): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration('/')
  return reg ? reg.pushManager.getSubscription() : null
}

function save (sub: PushSubscription): Promise<unknown> {
  return api('POST', '/push/devices', { ...sub.toJSON(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone })
}

async function pushState (): Promise<PushState> {
  if (!supported) return isIos && !onHomeScreen ? 'ios' : 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  if (Notification.permission !== 'granted') return 'off'
  const sub = await currentSubscription()
  if (!sub) return 'off'
  // Signing in again starts a new session; tie this device to it
  await save(sub)
  return 'on'
}

async function turnOn (): Promise<PushState> {
  // Ask first: Safari only allows it straight from the tap
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'off'
  await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  const reg = await navigator.serviceWorker.ready
  const { key } = await api<{ key: string }>('GET', '/push/key')
  const sub = await reg.pushManager.getSubscription() ||
    await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) })
  await save(sub)
  return 'on'
}

async function turnOff (): Promise<PushState> {
  const sub = await currentSubscription()
  if (sub) {
    await api('DELETE', '/push/devices', { endpoint: sub.endpoint })
    await sub.unsubscribe()
  }
  return 'off'
}

const problem = 'Couldn\'t turn on notifications. Try again.'

/** The device card on the notifications page. */
export async function setupPushDevice () {
  const card = document.querySelector<HTMLElement>('[data-push-device]')
  if (!card) return
  const error = card.querySelector<HTMLElement>('[data-error]')
  const show = (state: PushState) => {
    card.querySelectorAll<HTMLElement>('[data-push-state]').forEach(s => { s.hidden = s.dataset.pushState !== state })
  }
  const act = (fn: () => Promise<PushState>) => async () => {
    showError(error, null)
    try { show(await fn()) } catch (e) { showError(error, problem) }
  }
  card.querySelector('[data-push-on]')?.addEventListener('click', act(turnOn))
  card.querySelector('[data-push-off]')?.addEventListener('click', act(turnOff))
  show(await pushState().catch((): PushState => 'off'))
}

const LATER_KEY = 'push-later'

/** The "Want to know when they answer?" offer after asking for something. */
export async function setupPushPrompt () {
  const box = document.querySelector<HTMLElement>('[data-push-prompt]')
  if (!box) return
  const later = () => { try { return Number(localStorage.getItem(LATER_KEY)) > Date.now() - 14 * 86400e3 } catch { return false } }
  const state = await pushState().catch((): PushState => 'unsupported')
  if ((state !== 'off' && state !== 'ios') || later()) return
  const ask = box.querySelector<HTMLElement>('[data-push-ask]')!
  const ios = box.querySelector<HTMLElement>('[data-push-ios]')!
  ask.hidden = state !== 'off'
  ios.hidden = state !== 'ios'
  box.hidden = false
  box.querySelectorAll('[data-push-later]').forEach(b => b.addEventListener('click', () => {
    try { localStorage.setItem(LATER_KEY, String(Date.now())) } catch { /* private window */ }
    box.hidden = true
  }))
  ask.querySelector('[data-push-on]')?.addEventListener('click', async () => {
    const error = ask.querySelector<HTMLElement>('[data-error]')
    try {
      const now = await turnOn()
      if (now === 'on') ask.replaceChildren(Object.assign(document.createElement('h2'), { textContent: 'Done. We\'ll tell you.' }))
      else showError(error, now === 'blocked' ? 'Notifications are blocked for this site in your browser\'s settings.' : 'Notifications are still off.')
    } catch { showError(error, problem) }
  })
}
