// Forms and switches that talk to the JSON API, described in the markup:
//
//   <form data-api="POST /asks/1/decide" data-next="/asks">   send, then go there
//   <form data-api="…" data-stay>                             send, then reload
//   <input type="checkbox" data-api="PATCH /notice-prefs" name="asks">
//
// A field called "remove[]" becomes the array `remove` (empty when nothing is
// ticked), and data-bool turns "true"/"false" into a real yes or no.

import { api, showError, toast } from './common.js'

function split (spec: string): [string, string] {
  const i = spec.indexOf(' ')
  return [spec.slice(0, i), spec.slice(i + 1)]
}

export function formBody (form: HTMLFormElement, submitter?: HTMLElement | null): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  for (const field of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[name], textarea[name]')) {
    const checkable = field instanceof HTMLInputElement && (field.type === 'checkbox' || field.type === 'radio')
    if (field.name.endsWith('[]')) {
      const list = (body[field.name.slice(0, -2)] ??= []) as string[]
      if (!checkable || field.checked) list.push(field.value)
    } else if (checkable) {
      if (field.checked) body[field.name] = field.value
    } else {
      body[field.name] = 'bool' in field.dataset ? field.value === 'true' : field.value
    }
  }
  if (submitter instanceof HTMLButtonElement && submitter.name) body[submitter.name] = submitter.value
  return body
}

export function setupApiForms () {
  document.addEventListener('submit', async (e) => {
    const form = e.target as HTMLFormElement
    if (!form.dataset.api) return
    e.preventDefault()
    const submitter = (e as SubmitEvent).submitter
    const [method, path] = split(form.dataset.api)
    const error = form.querySelector<HTMLElement>('[data-error]')
    const buttons = form.querySelectorAll('button')
    showError(error, null)
    const body = formBody(form, submitter)
    buttons.forEach(b => { b.disabled = true })
    try {
      const r = await api<{ url?: string }>(method, path, body)
      const next = form.dataset.next || ('stay' in form.dataset ? undefined : r.url)
      if (next && next !== location.pathname + location.search) location.href = next
      else location.reload()
    } catch (err) {
      if (error) showError(error, (err as Error).message)
      else toast((err as Error).message)
      buttons.forEach(b => { b.disabled = false })
    }
  })

  document.addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement
    if (input.type !== 'checkbox' || !input.dataset.api) return
    const [method, path] = split(input.dataset.api)
    try {
      await api(method, path, { [input.name]: input.checked })
      toast('Saved')
    } catch (err) {
      input.checked = !input.checked
      toast((err as Error).message)
    }
  })
}
