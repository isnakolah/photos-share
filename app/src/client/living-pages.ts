// Scripts for the living-album pages (src/view/living.tsx): requests, what's
// new, notifications and photos of you.

import { setupApiForms } from './api-forms.js'
import { setupPushDevice, setupPushPrompt } from './push.js'

/** Keep the big button saying exactly what will happen. */
function setupDecide () {
  const form = document.querySelector<HTMLFormElement>('[data-decide]')
  const cta = form?.querySelector<HTMLButtonElement>('[data-cta]')
  if (!form || !cta) return
  const picks = [...form.querySelectorAll<HTMLInputElement>('input[name="remove[]"]')]
  const update = () => {
    const choice = form.querySelector<HTMLInputElement>('input[name="choice"]:checked')?.value || 'out'
    const verb = choice === 'delete' ? 'Delete' : 'Take out'
    if (!picks.length) {
      cta.textContent = choice === 'keep' ? 'Keep it' : choice === 'delete' ? 'Delete it' : 'Take it out'
      return
    }
    const out = picks.filter(p => p.checked).length
    const keep = picks.length - out
    cta.textContent = !out ? `Keep all ${keep}` : !keep ? `${verb} all ${out}` : `${verb} ${out}, keep ${keep}`
  }
  form.addEventListener('change', update)
  update()
}

setupApiForms()
setupDecide()
setupPushDevice()
setupPushPrompt()
