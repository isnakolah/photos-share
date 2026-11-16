import { Page, Sticker } from './layout'
import type { Account } from '../account/session'

export interface PasswordPageProps {
  account: Account
  // Where to go afterwards (always a same-site path)
  next: string
  // The host reset this password, so Immich wants a new one before carrying on
  required?: boolean
  changed?: boolean
  error?: string
}

/**
 * Change your password. Reached from the account menu, and straight after
 * signing in when the host has reset someone's password in Immich (Immich
 * flags those accounts with shouldChangePassword).
 */
export function PasswordPage (props: PasswordPageProps) {
  if (props.changed) {
    return (
      <Page title="Password changed · Photos" account={props.account} bodyClass="account-page">
        <main class="container account-wrap">
          <section class="auth-card">
            <Sticker tone="mint" tilt="right">All set</Sticker>
            <h1 class="auth-title">Password changed</h1>
            <p class="auth-meta">Use your new password next time you sign in. Any other phones or computers you were signed in on have been signed out.</p>
            <a class="btn btn-primary btn-lg" href={props.next}>{props.next === '/' ? 'Go to your albums' : 'Carry on'}</a>
          </section>
        </main>
      </Page>
    )
  }

  return (
    <Page title="Change password · Photos" account={props.account} bodyClass="account-page">
      <main class="container account-wrap">
        <section class="auth-card" aria-labelledby="pw-title">
          {props.required && <Sticker tone="sun" tilt="left">One more step</Sticker>}
          <h1 id="pw-title" class="auth-title">{props.required ? 'Choose a new password' : 'Change your password'}</h1>
          <p class="auth-meta">
            {props.required
              ? 'Your password was reset for you. Pick a new one that only you know.'
              : 'You\'ll stay signed in here. Other phones and computers will need the new password.'}
          </p>

          {props.error && <p class="form-error" role="alert">{props.error}</p>}

          <form class="auth-form" method="post" action="/account/password">
            <input type="hidden" name="next" value={props.next}/>
            {props.required && <input type="hidden" name="required" value="1"/>}
            {/* Lets password managers save the new password against the right account */}
            <input type="email" name="username" value={props.account.email} autoComplete="username" hidden readOnly/>
            <label class="field">
              <span>{props.required ? 'Password you were given' : 'Current password'}</span>
              <input name="current" type="password" required autoComplete="current-password"/>
            </label>
            <label class="field">
              <span>New password</span>
              <input name="password" type="password" required minLength={8} autoComplete="new-password" aria-describedby="new-pw-hint"/>
              <small id="new-pw-hint">At least 8 characters.</small>
            </label>
            <label class="field">
              <span>New password again</span>
              <input name="confirm" type="password" required minLength={8} autoComplete="new-password"/>
            </label>
            <button class="btn btn-primary btn-block btn-lg" type="submit">Save new password</button>
          </form>
          {!props.required && <p class="auth-foot"><a href={props.next}>Cancel</a></p>}
        </section>
      </main>
    </Page>
  )
}
