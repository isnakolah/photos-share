import type { ComponentChildren } from 'preact'
import type { Account } from '../account/session'
import type { FeedItem, Headline } from '../living/activity'
import type { AlbumRules } from '../living/album'
import type { Lookup } from '../living/lookups'
import type { NoticeKind } from '../living/notices'
import { Ask, AskStatus, needsMe, waitingIds, WHYS } from '../living/takedowns'
import type { FaceQuestion } from '../living/faces'
import { ago, clock, dayName, names, plural } from '../living/when'
import { ASSET_VERSION } from '../version'
import { Avatar, Page, Sticker } from './layout'

/*
  Pages of the living album: what's new, photo requests, notifications, photos
  of you, and photos friends are looking for. Forms with `data-api` are sent by
  client/living-pages.ts, so a page only describes its form and where it goes.
*/

export const Glyph = {
  back: <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M15.41,16.58L10.83,12L15.41,7.41L14,6L8,12L14,18L15.41,16.58Z"/></svg>,
  close: <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z"/></svg>,
  lock: <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12,17A2,2 0 0,0 14,15A2,2 0 0,0 12,13A2,2 0 0,0 10,15A2,2 0 0,0 12,17M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10A2,2 0 0,1 6,8H7V6A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3Z"/></svg>,
  check: <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z"/></svg>,
  share: <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12,1L8,5H11V14H13V5H16M18,23H6C4.89,23 4,22.1 4,21V9A2,2 0 0,1 6,7H9V9H6V21H18V9H15V7H18A2,2 0 0,1 20,9V21A2,2 0 0,1 18,23Z"/></svg>,
  plus: <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z"/></svg>
}

const thumb = (id: string) => '/thumb/' + id
const large = (id: string) => '/thumb/' + id + '?size=preview'

function LivingPage (props: { title: string, account: Account, back?: { href: string, label: string }, wide?: boolean, children: ComponentChildren }) {
  return (
    <Page title={props.title + ' · Photos'} account={props.account} bodyClass="living-page"
          scripts={<script type="module" src={`/share/static/${ASSET_VERSION}/js/client/living-pages.js`}></script>}>
      <main class={'container living-main' + (props.wide ? ' living-wide' : '')}>
        {props.back && <a class="back-link" href={props.back.href}>{Glyph.back}<span>{props.back.label}</span></a>}
        {props.children}
      </main>
      <div id="toast" role="status" aria-live="polite" hidden></div>
    </Page>
  )
}

const FormError = () => <p class="form-error" data-error role="alert" hidden></p>

function Private (props: { children: ComponentChildren }) {
  return <p class="private-note">{Glyph.lock}<span>{props.children}</span></p>
}

// ----- what's new ---------------------------------------------------------------------------

/** One line saying what a request needs from this person. */
export function askLine (ask: Ask, me: string): string {
  const photo = ask.photos.length === 1 ? 'a photo' : plural(ask.photos.length, 'photo', 'photos')
  if (ask.uploader.id === me) return `${ask.asker.name} asked you about ${photo}`
  if (ask.asker.id === me) return `${ask.decidedBy?.name || ask.uploader.name} would like to keep ${ask.photos.length === 1 ? 'the photo' : 'some photos'}`
  return `${ask.asker.name} asked ${ask.uploader.name} about ${photo}. It's up to you now`
}

/** Who else can see a request, said to the person reading it. */
function privacy (ask: Ask, me: string): string {
  const others = [...new Map([ask.asker, ask.uploader, ask.albumOwner].filter(p => p.id !== me).map(p => [p.id, p.name])).values()]
  return others.length > 1 ? `Between you, ${others.slice(0, -1).join(', ')} and ${others[others.length - 1]}` : `Between you and ${others[0]}`
}

export function NeedsYou (props: { asks: Ask[], me: string }) {
  return (
    <>
      {props.asks.slice(0, 5).map(ask => (
        <section class="needs-card">
          <div class="needs-text">
            <h2>{askLine(ask, props.me)}</h2>
            <p>{privacy(ask, props.me)} · {ask.albumName}</p>
          </div>
          <a class="btn btn-secondary" href={'/asks/' + ask.id}>Take a look</a>
        </section>
      ))}
    </>
  )
}

export function WhatsNewPage (props: { account: Account, tz: string, needs: Ask[], items: FeedItem[], albumName?: string, back: { href: string, label: string }, manyAlbums: boolean }) {
  const days: Array<{ day: string, items: FeedItem[] }> = []
  for (const item of props.items) {
    const day = dayName(item.at, props.tz)
    if (days[days.length - 1]?.day === day) days[days.length - 1].items.push(item)
    else days.push({ day, items: [item] })
  }
  return (
    <LivingPage title="What's new" account={props.account} back={props.back}>
      <h1 class="page-title">What's new{props.albumName ? <small> in {props.albumName}</small> : ''}</h1>
      <NeedsYou asks={props.needs} me={props.account.userId}/>
      {days.map(d => (
        <section class="feed-day">
          <h2>{d.day}</h2>
          <ul class="feed">
            {d.items.map(i => {
              const href = i.url || (i.assetId ? `/open/${i.albumId}/${i.assetId}${i.kind === 'comment' || i.kind === 'sticker' ? '?talk=1' : ''}` : '/open/' + i.albumId)
              return (
                <li>
                  <a href={href}>
                    <Avatar name={i.who} size="md" title=""/>
                    <div class="feed-body">
                      <p><strong>{i.who}</strong> {i.text}</p>
                      <p class="feed-when">{d.day === 'Today' ? ago(i.at, props.tz) : clock(i.at, props.tz)}{props.manyAlbums ? ' · ' + i.albumName : ''}</p>
                      {i.quote && <p class="feed-quote">{i.quote}</p>}
                      {i.kind === 'photos' && i.thumbs.length > 0 && (
                        <span class="feed-thumbs">
                          {i.thumbs.map((id, n) => (
                            <span class="feed-thumb"><img src={thumb(id)} alt="" loading="lazy"/>{n === i.thumbs.length - 1 && i.more > 0 && <span class="feed-more">+{i.more}</span>}</span>
                          ))}
                        </span>
                      )}
                    </div>
                    {i.kind !== 'photos' && i.thumbs[0] && <img class="feed-side" src={thumb(i.thumbs[0])} alt="" loading="lazy"/>}
                  </a>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
      {!props.items.length && !props.needs.length && (
        <div class="empty-state">
          <Sticker tone="mint" tilt="left">All caught up</Sticker>
          <p class="empty-title">Nothing new yet</p>
          <p>New photos, comments and stickers from the last two weeks show up here.</p>
        </div>
      )}
    </LivingPage>
  )
}

/** "Since you last looked" on the album page. */
export function SinceCard (props: { lines: Headline[], needs: Ask[], me: string, albumId: string }) {
  if (!props.lines.length && !props.needs.length) return null
  return (
    <section class="since-card" aria-labelledby="since-title">
      <div class="since-head">
        <h2 id="since-title">Since you last looked</h2>
        <a href={'/whats-new?album=' + props.albumId}>See all</a>
      </div>
      <ul>
        {props.needs.map(ask => <li class="since-needs"><a href={'/asks/' + ask.id}><Avatar name={ask.asker.name} size="sm" title=""/><span><strong>{askLine(ask, props.me)}</strong></span></a></li>)}
        {props.lines.map(l => <li><Avatar name={l.who} size="sm" title=""/><span><strong>{l.who}</strong> {l.text}</span></li>)}
      </ul>
    </section>
  )
}

// ----- photo requests ---------------------------------------------------------------------------

function AskPhotos (props: { ids: string[] }) {
  return (
    <div class={'ask-photos' + (props.ids.length === 1 ? ' ask-photos-one' : '')}>
      {props.ids.map(id => <img src={props.ids.length === 1 ? large(id) : thumb(id)} alt="The photo this is about" loading="lazy"/>)}
    </div>
  )
}

function Quote (props: { name: string, text: string }) {
  return (
    <blockquote class="said">
      <Avatar name={props.name} size="sm" title=""/>
      <div><strong>{props.name}</strong><p>{props.text}</p></div>
    </blockquote>
  )
}

function Choice (props: { name: string, value: string, title: string, sub: string, checked?: boolean }) {
  return (
    <label class="choice">
      <input type="radio" name={props.name} value={props.value} checked={props.checked}/>
      <span><strong>{props.title}</strong><small>{props.sub}</small></span>
    </label>
  )
}

const it = (n: number) => n === 1 ? 'it' : 'them'

function Asked (props: { ask: Ask, account: Account, tz: string }) {
  const { ask, tz } = props
  const waiting = waitingIds(ask)
  const me = props.account.userId
  const escalated = ask.photos.some(p => p.status === 'escalated')
  const canEscalate = ask.albumOwner.id !== ask.uploader.id && ask.albumOwner.id !== me
  return (
    <>
      {ask.hide && <Sticker tone="sun" tilt="left">Hidden for now</Sticker>}
      <h1 class="page-title">{escalated ? `Now it's up to ${ask.albumOwner.name}` : `Asked. Now it's up to ${ask.uploader.name}`}</h1>
      <p class="page-sub">{ask.hide
        ? `Nobody else in the album can see ${waiting.length === 1 ? 'the photo' : 'the photos'} or that you asked.`
        : `${waiting.length === 1 ? 'The photo stays' : 'The photos stay'} in the album until it's decided. Nobody else knows you asked.`}</p>
      <AskPhotos ids={waiting}/>
      <ol class="steps">
        <li class="done"><strong>You asked</strong><span>{dayName(ask.createdAt, tz)}, {clock(ask.createdAt, tz)}</span></li>
        <li class={escalated ? 'done' : 'now'}><strong>{ask.uploader.name} decides</strong>
          <span>{!escalated ? 'They can see your message now' : ask.appealed ? 'They would like to keep it' : 'No answer in time'}</span></li>
        {canEscalate && (escalated || ask.escalateAt) && (
          <li class={escalated ? 'now' : ''}><strong>{ask.albumOwner.name} steps in</strong>
            <span>{escalated ? 'They can see your message now' : `Only if ${ask.uploader.name} hasn't answered by ${dayName(ask.escalateAt!, tz)}`}</span></li>
        )}
      </ol>
      <PushPrompt who={escalated ? ask.albumOwner.name : ask.uploader.name}/>
      <div class="page-actions">
        <a class="btn btn-primary btn-lg" href={'/open/' + ask.albumId}>Back to the album</a>
        <form data-api={`POST /asks/${ask.id}/cancel`} data-next={'/open/' + ask.albumId}>
          <button class="btn btn-ghost" type="submit">Never mind, cancel it</button>
          <FormError/>
        </form>
      </div>
    </>
  )
}

function Decide (props: { ask: Ask, account: Account, as: 'uploader' | 'owner' }) {
  const { ask } = props
  const ids = props.as === 'owner' ? ask.photos.filter(p => p.status === 'escalated').map(p => p.id) : waitingIds(ask)
  const many = ids.length > 1
  const why = [ask.why, ask.note].filter(Boolean).join('. ')
  const last = props.as === 'owner' || ask.albumOwner.id === props.account.userId || ask.albumOwner.id === ask.asker.id
  return (
    <>
      <Private>{privacy(ask, props.account.userId)}</Private>
      <h1 class="page-title">{ask.asker.name} would like {many ? ids.length + ' photos' : 'this photo'} taken down</h1>
      {props.as === 'owner' && (
        <p class="page-sub">{ask.appealed ? `${ask.uploader.name} would like to keep ${it(ids.length)}, so ${ask.asker.name} asked you.` : `${ask.uploader.name} added ${it(ids.length)} and hasn't answered.`}</p>
      )}
      {why && <Quote name={ask.asker.name} text={why}/>}
      {props.as === 'owner' && ask.reply && <Quote name={ask.uploader.name} text={ask.reply}/>}
      {ask.want === 'delete' && props.as === 'uploader' && <p class="page-sub">They'd like {it(ids.length)} deleted completely, not only taken out of this album.</p>}
      <form class="living-form" data-api={`POST /asks/${ask.id}/decide`} data-decide>
        {many
          ? <fieldset class="pick-photos">
            <legend>Tap any you'd like to keep</legend>
            <div class="pick-grid">
              {ids.map(id => (
                <label>
                  <input type="checkbox" name="remove[]" value={id} checked/>
                  <img src={thumb(id)} alt="" loading="lazy"/>
                  <span class="pick-out">Out</span><span class="pick-keep">Keep</span>
                </label>
              ))}
            </div>
          </fieldset>
          : <AskPhotos ids={ids}/>}
        {!(many && props.as === 'owner') && (
          <fieldset class="choices">
            <legend>{many ? 'And the ones going out?' : 'What do you want to do?'}</legend>
            <Choice name="choice" value="out" checked={props.as === 'owner' || ask.want === 'out'} title={many ? 'Take them out of the album' : 'Take it out of the album'}
                    sub={props.as === 'owner' ? `${ask.uploader.name} keeps their own copy` : 'You keep your own copy'}/>
            {props.as === 'uploader' && <Choice name="choice" value="delete" checked={ask.want === 'delete'} title={many ? 'Delete them' : 'Delete it'} sub="It goes to your trash for 30 days, then it's gone"/>}
            {!many && <Choice name="choice" value="keep" title="Keep it" sub={last ? `${ask.asker.name} sees your answer` : `${ask.asker.name} can still ask ${ask.albumOwner.name}`}/>}
          </fieldset>
        )}
        <label class="field">
          <span>Say something back</span>
          <textarea name="reply" rows={2} maxLength={500} placeholder={many ? `${ask.asker.name} hears about all of them in one message` : 'You can skip this'}></textarea>
        </label>
        <FormError/>
        <button class="btn btn-primary btn-lg btn-block" type="submit" data-cta>{many ? `Take out ${ids.length}` : 'Take it out'}</button>
      </form>
    </>
  )
}

function Outcome (props: { ask: Ask, account: Account }) {
  const { ask } = props
  const gone = ask.photos.filter(p => p.status === 'out' || p.status === 'deleted')
  const kept = ask.photos.filter(p => p.status === 'kept')
  const stays = ask.photos.filter(p => p.status === 'kept' || p.status === 'settled')
  const by = ask.decidedBy?.name || ask.uploader.name
  const mine = ask.asker.id === props.account.userId
  const n = ask.photos.length
  const title = !stays.length
    ? `${ask.decidedBy?.id === props.account.userId ? 'You' : by} took ${it(n)} down`
    : gone.length
      ? `${gone.length} taken down, ${stays.length} staying`
      : mine && kept.length ? `${by} would like to keep ${it(n)}` : `${n === 1 ? 'It stays' : 'They stay'} in the album`
  return (
    <>
      {!stays.length && <Sticker tone="mint" tilt="left">All gone!</Sticker>}
      <h1 class="page-title">{title}</h1>
      <p class="page-sub">{!stays.length
        ? `${n === 1 ? 'It\'s' : 'They\'re'} out of the album for everyone, and so are ${n === 1 ? 'its' : 'their'} comments.`
        : mine && kept.length
          ? `${stays.length === 1 ? 'It\'s' : 'They\'re'} back in the album. You still have a say.`
          : ask.decidedBy?.as === 'owner' ? `${by} made the final call.` : !mine && kept.length ? `We told ${ask.asker.name}. They can still ask ${ask.albumOwner.name} to decide.` : 'This one is sorted.'}</p>
      {stays.length > 0 && <AskPhotos ids={stays.map(p => p.id)}/>}
      {ask.reply && <Quote name={by} text={ask.reply}/>}
      {gone.length > 0 && mine && <p class="field-note">Anyone who downloaded {it(gone.length)} earlier still has their copy.</p>}
      <div class="page-actions">
        {mine && kept.length > 0
          ? <>
            <form data-api={`POST /asks/${ask.id}/okay`} data-next={'/open/' + ask.albumId}><button class="btn btn-primary btn-lg btn-block" type="submit">Okay, {kept.length === 1 ? 'it' : 'they'} can stay</button><FormError/></form>
            <form data-api={`POST /asks/${ask.id}/appeal`}><button class="btn btn-ghost btn-block" type="submit">Ask {ask.albumOwner.name} to decide</button><FormError/></form>
            <form data-api={`POST /asks/${ask.id}/hide`} data-next={'/open/' + ask.albumId}><button class="btn btn-ghost btn-block" type="submit">Hide {it(kept.length)} just for me</button><FormError/></form>
          </>
          : <>
            {mine && gone.length > 0 && !ask.thanked && ask.decidedBy?.id !== props.account.userId && (
              <form data-api={`POST /asks/${ask.id}/thanks`}><button class="btn btn-secondary btn-lg btn-block" type="submit">Say thanks</button><FormError/></form>
            )}
            <a class="btn btn-primary btn-lg" href={'/open/' + ask.albumId}>Back to the album</a>
          </>}
      </div>
    </>
  )
}

export function AskPage (props: { account: Account, ask: Ask, role: 'asker' | 'uploader' | 'owner', tz: string }) {
  const { ask, account, role } = props
  const me = account.userId
  const waiting = waitingIds(ask).length > 0
  return (
    <LivingPage title="Photo request" account={account} back={role === 'owner' ? { href: `/albums/${ask.albumId}/requests`, label: 'All requests' } : { href: '/asks', label: 'Photo requests' }}>
      <div class="living-card">
        {waiting && role === 'asker' && <Asked ask={ask} account={account} tz={props.tz}/>}
        {waiting && role !== 'asker' && needsMe(ask, me) && <Decide ask={ask} account={account} as={role}/>}
        {waiting && role !== 'asker' && !needsMe(ask, me) && <>
          <Private>{privacy(ask, me)}</Private>
          <h1 class="page-title">{role === 'owner' ? `Waiting for ${ask.uploader.name}` : `${ask.albumOwner.name} is deciding this one`}</h1>
          <p class="page-sub">{role === 'owner'
            ? (ask.escalateAt ? `It comes to you if they haven't answered by ${dayName(ask.escalateAt, props.tz)}.` : 'They\'ll answer when they\'re ready.')
            : 'You said you\'d like to keep it. You can still take it out of the album yourself.'}</p>
          <AskPhotos ids={waitingIds(ask)}/>
          {(ask.why || ask.note) && <Quote name={ask.asker.name} text={[ask.why, ask.note].filter(Boolean).join('. ')}/>}
          {role === 'uploader' && (
            <div class="page-actions"><form data-api={`POST /asks/${ask.id}/decide`}><input type="hidden" name="choice" value="out"/><button class="btn btn-ghost" type="submit">Take it out after all</button><FormError/></form></div>
          )}
        </>}
        {!waiting && <Outcome ask={ask} account={account}/>}
      </div>
    </LivingPage>
  )
}

const STATE_WORDS: Record<AskStatus, string> = { open: 'Waiting', escalated: 'Waiting', kept: 'Answered', settled: 'Stays', out: 'Taken out', deleted: 'Deleted', withdrawn: 'Cancelled' }

function AskRow (props: { ask: Ask, me: string, tz: string, host?: boolean }) {
  const { ask, me, tz } = props
  const who = (p: { id: string, name: string }, start = false) => p.id === me ? (start ? 'You' : 'you') : p.name
  const waiting = waitingIds(ask).length > 0
  const mineToDo = needsMe(ask, me)
  const escalated = ask.photos.some(p => p.status === 'escalated')
  const state = mineToDo ? 'Needs you' : waiting ? `Waiting for ${escalated ? who(ask.albumOwner) : who(ask.uploader)}` : 'Sorted'
  const by = ask.decidedBy ? (ask.decidedBy.id === me ? 'You' : ask.decidedBy.name) : who(ask.uploader, true)
  const gone = ask.photos.every(p => p.status === 'out' || p.status === 'deleted')
  const n = ask.photos.length
  const detail = escalated
    ? (ask.appealed ? `${who(ask.uploader, true)} would like to keep ${it(n)}, so ${who(ask.asker)} asked ${who(ask.albumOwner)}.` : [ask.why, ask.note].filter(Boolean).join('. ') + ` ${who(ask.uploader, true)} didn't answer in time.`)
    : waiting
      ? `Asked ${dayName(ask.createdAt, tz).toLowerCase() === 'today' ? 'today' : 'on ' + dayName(ask.createdAt, tz)}.` + (ask.escalateAt ? ` ${who(ask.uploader, true)} ${ask.uploader.id === me ? 'have' : 'has'} until ${dayName(ask.escalateAt, tz)}.` : '')
      : gone
        ? `${by} took ${it(n)} out ${ask.decidedAt ? whenWords(ask.decidedAt, tz) : ''}.`
        : ask.photos.map(p => STATE_WORDS[p.status]).filter((s, i, l) => l.indexOf(s) === i).join(', ')
  const pending = ask.photos.filter(p => p.status === 'escalated').map(p => p.id)
  return (
    <li class={'ask-row' + (mineToDo ? ' ask-row-needs' : '')}>
      <a class="ask-row-main" href={'/asks/' + ask.id}>
        {waiting || !gone ? <img src={thumb(ask.photos[0].id)} alt="" loading="lazy"/> : <span class="ask-row-gone" aria-hidden="true">{Glyph.check}</span>}
        <span class="ask-row-text">
          <span class="ask-row-title"><strong>{who(ask.asker, true)} asked {who(ask.uploader)}{n > 1 ? ` about ${n} photos` : ''}</strong><span class={'state state-' + (mineToDo ? 'needs' : waiting ? 'wait' : 'done')}>{state}</span></span>
          <span class="ask-row-detail">{detail.trim()}</span>
        </span>
      </a>
      {props.host && mineToDo && ask.uploader.id !== me && pending.length === 1 && (
        <div class="ask-row-do">
          <form data-api={`POST /asks/${ask.id}/decide`} data-stay><button class="btn btn-secondary btn-sm" type="submit" name="choice" value="out">Take it out</button><button class="btn btn-ghost btn-sm" type="submit" name="choice" value="keep">Keep it</button><FormError/></form>
        </div>
      )}
    </li>
  )
}

const whenWords = (at: string, tz: string) => { const d = dayName(at, tz); return d === 'Today' || d === 'Yesterday' ? d.toLowerCase() : 'on ' + d }

export function AsksPage (props: { account: Account, asks: Ask[], tz: string }) {
  const me = props.account.userId
  const needs = props.asks.filter(x => needsMe(x, me))
  const rest = props.asks.filter(x => !needsMe(x, me))
  return (
    <LivingPage title="Photo requests" account={props.account} back={{ href: '/', label: 'All albums' }}>
      <h1 class="page-title">Photo requests</h1>
      <p class="page-sub">Photos you asked about, and photos friends asked you about. Nobody else in the album sees these.</p>
      {needs.length > 0 && <ul class="ask-list">{needs.map(x => <AskRow ask={x} me={me} tz={props.tz}/>)}</ul>}
      {rest.length > 0 && <ul class="ask-list">{rest.map(x => <AskRow ask={x} me={me} tz={props.tz}/>)}</ul>}
      {!props.asks.length && <div class="empty-state"><p class="empty-title">No requests</p><p>If there's a photo you'd like taken down, open it and look under the three dots.</p></div>}
    </LivingPage>
  )
}

function Toggle (props: { api: string, name: string, title: string, sub: string, on: boolean }) {
  return (
    <li>
      <label class="switch switch-row">
        <span><strong>{props.title}</strong><small>{props.sub}</small></span>
        <input type="checkbox" name={props.name} checked={props.on} data-api={props.api}/>
      </label>
    </li>
  )
}

export function HostPage (props: { account: Account, album: { id: string, name: string }, asks: Ask[], rules: AlbumRules, tz: string }) {
  const me = props.account.userId
  const order = (x: Ask) => needsMe(x, me) ? 0 : waitingIds(x).length ? 1 : 2
  const api = `PATCH /albums/${props.album.id}/rules`
  return (
    <LivingPage title="Photo requests" account={props.account} wide back={{ href: '/open/' + props.album.id, label: props.album.name }}>
      <div class="host-grid">
        <section aria-labelledby="host-title">
          <h1 id="host-title" class="page-title">Photo requests</h1>
          <p class="page-sub">Friends sort these out between themselves. You only step in when they can't.</p>
          {props.asks.length
            ? <ul class="ask-list">{[...props.asks].sort((x, y) => order(x) - order(y)).map(x => <AskRow ask={x} me={me} tz={props.tz} host/>)}</ul>
            : <div class="empty-state"><p class="empty-title">No requests</p><p>When someone asks for a photo to come down, it shows up here.</p></div>}
        </section>
        <aside class="rules" aria-labelledby="rules-title">
          <h2 id="rules-title">Album rules</h2>
          <ul class="toggles">
            <Toggle api={api} name="comments" on={props.rules.comments} title="Comments" sub="Members can comment and react"/>
            <Toggle api={api} name="asks" on={props.rules.asks} title="Asking to take photos down" sub="Anyone in the album can ask"/>
            <Toggle api={api} name="hideWaiting" on={props.rules.hideWaiting} title="Hide while waiting" sub="Hidden from others until it's decided"/>
            <Toggle api={api} name="escalate" on={props.rules.escalate} title="Pass to me after 3 days" sub="If the person who added it goes quiet"/>
            <Toggle api={api} name="roundUp" on={props.rules.roundUp} title="Daily round-up" sub="One message at 6 pm with what's new"/>
          </ul>
        </aside>
      </div>
    </LivingPage>
  )
}

// ----- notifications -----------------------------------------------------------------------------

function HomeScreenSteps () {
  return (
    <ol class="steps steps-phone">
      <li><span class="step-icon">{Glyph.share}</span><strong>Tap Share</strong><span>In your browser's toolbar</span></li>
      <li><span class="step-icon">{Glyph.plus}</span><strong>Tap Add to Home Screen</strong><span>Scroll down a little to find it</span></li>
      <li><span class="step-icon">{Glyph.check}</span><strong>Open Photos from there</strong><span>Sign in once more, then come back to this page</span></li>
    </ol>
  )
}

/** Shown right after asking, when an answer is worth waiting for. Client-side decides if it applies. */
export function PushPrompt (props: { who: string }) {
  return (
    <section class="push-prompt" data-push-prompt hidden>
      <div data-push-ask hidden>
        <h2>Want to know when {props.who} answers?</h2>
        <p>We'll send a message to this device. You choose what else you hear about, and nothing arrives at night.</p>
        <div class="dialog-actions"><button class="btn btn-secondary" type="button" data-push-on>Turn on notifications</button><button class="btn btn-ghost" type="button" data-push-later>Not now</button></div>
        <FormError/>
      </div>
      <div data-push-ios hidden>
        <h2>Want to know when {props.who} answers?</h2>
        <p>iPhones only allow messages from sites on your Home Screen. It takes ten seconds.</p>
        <HomeScreenSteps/>
        <button class="btn btn-ghost" type="button" data-push-later>I'll do it later</button>
      </div>
    </section>
  )
}

export function NotificationsPage (props: { account: Account, prefs: Record<NoticeKind, boolean>, albums: Array<{ id: string, name: string, muted: boolean, roundUp: boolean }> }) {
  const p = props.prefs
  const api = 'PATCH /notice-prefs'
  return (
    <LivingPage title="Notifications" account={props.account} back={{ href: '/', label: 'All albums' }}>
      <h1 class="page-title">What should we tell you about?</h1>
      <section class="push-device" data-push-device>
        <div data-push-state="checking"><p class="muted">Checking this device…</p></div>
        <div data-push-state="on" hidden><p><strong>This device gets messages.</strong></p><button class="btn btn-ghost btn-sm" type="button" data-push-off>Turn off here</button></div>
        <div data-push-state="off" hidden><p><strong>This device doesn't get messages yet.</strong></p><button class="btn btn-primary" type="button" data-push-on>Turn on notifications</button></div>
        <div data-push-state="ios" hidden><p><strong>First, put Photos on your Home Screen.</strong> iPhones only allow messages from sites you've added there.</p><HomeScreenSteps/></div>
        <div data-push-state="blocked" hidden><p><strong>Messages are blocked on this device.</strong> Allow notifications for this site in your browser's settings, then come back.</p></div>
        <div data-push-state="unsupported" hidden><p><strong>This browser can't get messages.</strong> Try Chrome, Firefox or Safari on your phone or computer.</p></div>
        <FormError/>
      </section>
      <section class="rules" aria-labelledby="now-title">
        <h2 id="now-title">Right away</h2>
        <ul class="toggles">
          <Toggle api={api} name="asks" on={p.asks} title="Photo requests" sub="Someone asks about your photo, or answers you"/>
          <Toggle api={api} name="comments" on={p.comments} title="Comments on your photos" sub="Replies to you too"/>
          <Toggle api={api} name="lookups" on={p.lookups} title="Someone needs a photo" sub="When a friend asks, or finds yours"/>
        </ul>
      </section>
      <section class="rules" aria-labelledby="daily-title">
        <h2 id="daily-title">Once a day, at 6 pm</h2>
        <ul class="toggles">
          <Toggle api={api} name="photos" on={p.photos} title="New photos and comments" sub="One message, however many arrive"/>
          <Toggle api={api} name="stickers" on={p.stickers} title="Stickers on your photos" sub="How many photos got some"/>
        </ul>
        <p class="field-note">{props.albums.some(x => x.roundUp)
          ? `The daily message covers ${names(props.albums.filter(x => x.roundUp).map(x => x.name))}. Album owners switch it on for each album.`
          : 'None of your albums send the daily message yet. The album owner can switch it on in the album\'s rules.'}</p>
      </section>
      {props.albums.length > 0 && (
        <section class="rules" aria-labelledby="mute-title">
          <h2 id="mute-title">Mute an album</h2>
          <ul class="toggles">
            {props.albums.map(x => <Toggle api={`PATCH /albums/${x.id}/mute`} name="muted" on={x.muted} title={x.name} sub="Only photo requests come through"/>)}
          </ul>
        </section>
      )}
      <p class="page-sub">Nothing arrives between 10 pm and 7 am.</p>
    </LivingPage>
  )
}

// ----- photos of you -------------------------------------------------------------------------------

function ShareFaces (props: { on: boolean }) {
  return (
    <ul class="toggles">
      <Toggle api="PATCH /faces" name="shares" on={props.on} title="Let friends find themselves in my photos" sub="Only in albums you share with them. They never see anyone's name."/>
    </ul>
  )
}

export function FindYouPage (props: { account: Account, shares: boolean }) {
  return (
    <LivingPage title="Photos of you" account={props.account} back={{ href: '/', label: 'All albums' }}>
      <div class="living-card">
        <h1 class="page-title">See every photo you're in</h1>
        <p class="page-sub">We can look for your face in the albums you belong to and put those photos on one page.</p>
        <ul class="promises">
          <li>{Glyph.lock}<span>Only you see your page</span></li>
          <li>{Glyph.check}<span>It's off until you turn it on</span></li>
          <li>{Glyph.close}<span>Turn it off and we forget your matches</span></li>
        </ul>
        <form data-api="PATCH /faces" data-next="/you"><input type="hidden" name="finds" value="true" data-bool/><button class="btn btn-primary btn-lg btn-block" type="submit">Find me</button><FormError/></form>
        <p class="field-note">We look in photos you added, and in photos from friends who allow it.</p>
        <ShareFaces on={props.shares}/>
      </div>
    </LivingPage>
  )
}

/** A square crop around a face: the photo is scaled up and shifted inside its frame. */
function FaceCrop (props: { q: FaceQuestion }) {
  const { x, y, w, h, ratio } = props.q.box
  // Work in units of the photo's height, so a square is a square
  const side = Math.min(1, ratio, Math.max(w * ratio, h) * 1.7)
  const left = Math.min(Math.max((x + w / 2) * ratio - side / 2, 0), ratio - side)
  const top = Math.min(Math.max(y + h / 2 - side / 2, 0), 1 - side)
  const pc = (n: number) => (n * 100).toFixed(2) + '%'
  return (
    <div class="face-crop">
      <img src={large(props.q.assetId)} alt="A face from one of your albums" style={{ width: pc(ratio / side), height: pc(1 / side), left: pc(-left / side), top: pc(-top / side) }}/>
    </div>
  )
}

export function IsThisYouPage (props: { account: Account, questions: FaceQuestion[] }) {
  const q = props.questions[0]
  return (
    <LivingPage title="Is this you?" account={props.account} back={{ href: '/you?done=1', label: 'Photos of you' }}>
      <div class="living-card face-card">
        <p class="field-note">{props.questions.length === 1 ? 'Last one' : plural(props.questions.length, 'face', 'faces') + ' to look at'}</p>
        <FaceCrop q={q}/>
        <h1 class="page-title">Is this you?</h1>
        <p class="page-sub">This person is in {plural(q.count, 'photo', 'photos')}.</p>
        <form class="face-answer" data-api="POST /faces/answer" data-next="/you">
          <input type="hidden" name="ownerId" value={q.ownerId}/><input type="hidden" name="personId" value={q.personId}/>
          <button class="btn btn-ghost btn-lg" type="submit" name="answer" value="no">Not me</button>
          <button class="btn btn-primary btn-lg" type="submit" name="answer" value="yes">That's me</button>
          <FormError/>
        </form>
        <a class="quiet-link" href="/you?done=1">Stop here</a>
      </div>
    </LivingPage>
  )
}

export interface YouAlbum { id: string, name: string, photos: string[], url: string | null, download: string | null }

export function PhotosOfYouPage (props: { account: Account, albums: YouAlbum[], questions: number, shares: boolean, looking: boolean, answered: boolean }) {
  const total = props.albums.reduce((n, x) => n + x.photos.length, 0)
  return (
    <LivingPage title="Photos of you" account={props.account} wide back={{ href: '/', label: 'All albums' }}>
      <div class="album-head-row">
        <div><h1 class="page-title">Photos of you</h1><Private>Only you can see this page</Private></div>
        {total > 0 && <span class="album-head-count"><Sticker tone="sun" tilt="right">{plural(total, 'photo', 'photos')}</Sticker></span>}
      </div>
      {props.questions > 0 && (
        <section class="needs-card"><div class="needs-text"><h2>{total ? 'We may have found more of you' : 'Which of these is you?'}</h2><p>{plural(props.questions, 'face', 'faces')} to look at</p></div><a class="btn btn-secondary" href="/you">Take a look</a></section>
      )}
      {props.albums.map(x => (
        <section class="you-album">
          <div class="you-head">
            <div><h2 class="section-title">{x.name}</h2><p class="muted">{plural(x.photos.length, 'photo', 'photos')}</p></div>
            <div class="you-actions">
              {x.download && <form method="post" action={x.download}><input type="hidden" name="assets" value={JSON.stringify(x.photos)}/><button class="btn btn-secondary" type="submit">Save all {x.photos.length}</button></form>}
              {x.url && <a class="btn btn-ghost" href={x.url + '?you=1&pick=1'}>Pick some</a>}
            </div>
          </div>
          <div class="you-grid">
            {x.photos.slice(0, 24).map(id => <a href={x.url ? `${x.url}?you=1#${id}` : undefined}><img src={thumb(id)} alt="" loading="lazy"/></a>)}
          </div>
          {x.photos.length > 24 && x.url && <a class="quiet-link" href={x.url + '?you=1'}>See all {x.photos.length}</a>}
        </section>
      ))}
      {!total && !props.questions && (
        <div class="empty-state">
          <Sticker tone="sun" tilt="left">{props.looking ? 'Looking…' : 'No luck yet'}</Sticker>
          <p class="empty-title">{props.looking ? 'Give it a minute' : 'We haven\'t found you'}</p>
          <p>{props.looking ? 'We\'re going through your photos. Come back or refresh in a little while.' : 'We can only look in photos you added, and in photos from friends who allow it. Ask them to turn it on.'}</p>
        </div>
      )}
      <section class="rules you-settings">
        <h2>Settings</h2>
        <ShareFaces on={props.shares}/>
        <div class="dialog-actions">
          {props.answered && <form data-api="POST /faces/ask-again" data-next="/you"><button class="btn btn-ghost btn-sm" type="submit">Show me the faces I skipped</button></form>}
          <form data-api="PATCH /faces" data-next="/"><input type="hidden" name="finds" value="false" data-bool/><button class="btn btn-ghost btn-sm" type="submit">Turn off and forget my matches</button></form>
        </div>
      </section>
    </LivingPage>
  )
}

// ----- looking for a photo --------------------------------------------------------------------------

/** A friend's question on the album page, or your own with what came in so far. */
export function LookupCard (props: { lookup: Lookup, me: string }) {
  const l = props.lookup
  const mine = l.asker.id === props.me
  const iAnswered = l.answers.some(x => x.userId === props.me)
  const others = names(l.answers.map(x => x.name))
  return (
    <section class="looking-card" data-lookup={l.id}>
      <div class="looking-head"><Avatar name={l.asker.name} size="md" title=""/><h2>{mine ? 'You\'re looking for a photo' : `${l.asker.name} is looking for a photo`}</h2></div>
      <p class="looking-text">{l.text}{l.day ? <span class="muted"> · {l.day}</span> : ''}</p>
      {mine
        ? <div class="dialog-actions">
          {l.answers.length > 0
            ? <a class="btn btn-secondary" href={'/looking/' + l.id}>See what {others} found</a>
            : <span class="muted">Nobody has answered yet</span>}
          <form data-api={`POST /lookups/${l.id}/close`} data-stay><button class="btn btn-ghost" type="submit">Stop looking</button></form>
        </div>
        : <div class="dialog-actions">
          <button class="btn btn-primary" type="button" data-have={l.id} data-asker={l.asker.name}>{iAnswered ? 'I\'ve got another' : 'I\'ve got one'}</button>
          <form data-api={`POST /lookups/${l.id}/pass`} data-stay><button class="btn btn-ghost" type="submit">{iAnswered ? 'That\'s all I have' : 'I don\'t have it'}</button></form>
          {l.answers.length > 0 && <span class="muted">{others} found {l.answers.length} already</span>}
        </div>}
    </section>
  )
}

export function LookingPage (props: { account: Account, lookup: Lookup, back: string }) {
  const l = props.lookup
  const by = new Map<string, string[]>()
  for (const x of l.answers) by.set(x.name, [...(by.get(x.name) || []), x.assetId])
  return (
    <LivingPage title="Found some" account={props.account} back={{ href: props.back, label: l.albumName }}>
      <div class="living-card">
        {l.answers.length > 0 && <Sticker tone="mint" tilt="left">Found some!</Sticker>}
        <h1 class="page-title">{l.answers.length ? `${names([...by.keys()])} had ${l.answers.length === 1 ? 'one' : 'it'}` : 'Nobody has answered yet'}</h1>
        <p class="page-sub">{l.text}</p>
        {[...by].map(([name, ids]) => (
          <section class="found">
            <h2><Avatar name={name} size="sm" title=""/>{name}</h2>
            <div class={'ask-photos' + (ids.length === 1 ? ' ask-photos-one' : '')}>{ids.map(id => <a href={`/open/${l.albumId}/${id}`}><img src={ids.length === 1 ? large(id) : thumb(id)} alt={'Photo from ' + name} loading="lazy"/></a>)}</div>
          </section>
        ))}
        {l.open && (
          <div class="page-actions">
            {l.answers.length > 0 && <form data-api={`POST /lookups/${l.id}/close`} data-next={props.back}><input type="hidden" name="found" value="true" data-bool/><button class="btn btn-primary btn-lg btn-block" type="submit">That's the one, thanks!</button><FormError/></form>}
            <a class="btn btn-ghost" href={props.back}>Keep looking</a>
          </div>
        )}
      </div>
    </LivingPage>
  )
}

// ----- dialogs on the album page -----------------------------------------------------------------------

function DialogHead (props: { id: string, children: ComponentChildren }) {
  return <div class="dialog-head"><h2 id={props.id}>{props.children}</h2><button class="icon-btn" type="button" data-close aria-label="Close">{Glyph.close}</button></div>
}

export interface LivingProps {
  me: string
  isOwner: boolean
  rules: AlbumRules
  members: Array<{ id: string, name: string }>
  paused: string[]
  since: Headline[]
  needs: Ask[]
  lookups: Lookup[]
  hiddenForMe: number
}

/** Filled and opened by client/living.ts. */
export function LivingDialogs (props: { living: LivingProps, canUpload: boolean, albumTitle: string }) {
  const { living } = props
  const others = living.members.filter(m => m.id !== living.me)
  return (
    <>
      <dialog id="photo-menu" class="sheet" aria-labelledby="photo-menu-title">
        <DialogHead id="photo-menu-title">This photo</DialogHead>
        <p class="dialog-sub" id="photo-menu-sub"></p>
        <div class="menu-list" id="photo-menu-list"></div>
      </dialog>

      <dialog id="comment-menu" class="sheet" aria-labelledby="comment-menu-title">
        <DialogHead id="comment-menu-title">Comment</DialogHead>
        <p class="dialog-sub" id="comment-menu-sub"></p>
        <div class="menu-list" id="comment-menu-list"></div>
      </dialog>

      <dialog id="ask-dialog" aria-labelledby="ask-title">
        <form id="ask-form" method="dialog">
          <DialogHead id="ask-title">Ask to take it down?</DialogHead>
          <p class="private-note">{Glyph.lock}<span id="ask-private"></span></p>
          <ul class="ask-people" id="ask-people" hidden></ul>
          <fieldset class="choices">
            <legend>What would you like?</legend>
            <label class="choice"><input type="radio" name="want" value="out" checked/><span><strong id="ask-out">Take it out of this album</strong><small id="ask-out-sub"></small></span></label>
            <label class="choice"><input type="radio" name="want" value="delete"/><span><strong id="ask-delete">Delete it completely</strong><small>Gone from their photos too</small></span></label>
          </fieldset>
          <fieldset class="chips">
            <legend>Why? <small>You can skip this</small></legend>
            {WHYS.map(w => <label><input type="radio" name="why" value={w}/><span>{w}</span></label>)}
          </fieldset>
          <label class="field"><span>Add a note</span><textarea id="ask-note" rows={2} maxLength={500}></textarea></label>
          {living.rules.hideWaiting && (
            <label class="switch switch-row"><span><strong>Hide while we wait</strong><small id="ask-hide-sub"></small></span><input id="ask-hide" type="checkbox" checked/></label>
          )}
          <p class="form-error" id="ask-error" hidden></p>
          <button class="btn btn-primary btn-lg" type="submit" id="ask-send">Ask</button>
        </form>
      </dialog>

      {others.length > 0 && (
        <dialog id="lookfor-dialog" aria-labelledby="lookfor-title">
          <form id="lookfor-form" method="dialog">
            <DialogHead id="lookfor-title">What are you looking for?</DialogHead>
            <label class="field"><span>Describe it</span><textarea id="lookfor-text" rows={3} maxLength={300} required placeholder="The sunset, when we all jumped"></textarea></label>
            <fieldset class="chips" id="lookfor-days"><legend>Which day?</legend></fieldset>
            <fieldset class="chips">
              <legend>Who should we ask?</legend>
              <label><input type="radio" name="to" value="" checked/><span>Everyone</span></label>
              {others.map(m => <label><input type="radio" name="to" value={m.id}/><span>{m.name}</span></label>)}
            </fieldset>
            <p class="field-note">They get one message. It goes away when you've found it.</p>
            <p class="form-error" id="lookfor-error" hidden></p>
            <button class="btn btn-primary btn-lg" type="submit" id="lookfor-send">Ask friends</button>
          </form>
        </dialog>
      )}

      <dialog id="have-dialog" class="sheet" aria-labelledby="have-title">
        <DialogHead id="have-title">Where is it?</DialogHead>
        <div class="menu-list">
          {props.canUpload && <button class="menu-item" type="button" id="have-upload"><strong>On this device</strong><small>Add it to {props.albumTitle}</small></button>}
          <button class="menu-item" type="button" id="have-pick"><strong>Already in the album</strong><small>Pick it from the photos here</small></button>
        </div>
      </dialog>

      <dialog id="select-menu" class="sheet" aria-labelledby="select-menu-title">
        <DialogHead id="select-menu-title">More options</DialogHead>
        <div class="menu-list">
          <button class="menu-item" type="button" id="select-hide"><strong>Hide them just for me</strong><small>You won't see them in this album again</small></button>
          {living.rules.asks && <><hr/>
            <button class="menu-item" type="button" id="select-ask"><strong>Ask to take them down</strong><small>Private. Whoever added each one decides</small></button></>}
        </div>
      </dialog>
    </>
  )
}
