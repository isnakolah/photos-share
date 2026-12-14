/*
  A small stand-in for Immich with the permission rules the living album
  depends on: only an asset's owner can trash it; an editor can take their own
  photos out of an album, the album owner anyone's; viewers can't edit albums.
*/

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const ALBUM = '11111111-2222-4333-8444-555555555555'
export const OTHER_ALBUM = '11111111-2222-4333-8444-666666666666'
export const DANIEL = uuid(901)
export const AMINA = uuid(902)
export const OTIENO = uuid(903)
export const WANJIRU = uuid(904)
export const KAMAU = uuid(905) // has an account, isn't in the album

export interface FakeAsset { id: string, owner: string, at: string, ratio: number, face?: string }
interface FakeAlbum { id: string, name: string, key: string, users: Array<{ id: string, role: 'owner' | 'editor' | 'viewer' }>, assets: string[] }

export const users = [
  { id: DANIEL, name: 'Daniel', email: 'daniel@example.com', isAdmin: true },
  { id: AMINA, name: 'Amina', email: 'amina@example.com', isAdmin: false },
  { id: OTIENO, name: 'Otieno', email: 'otieno@example.com', isAdmin: false },
  { id: WANJIRU, name: 'Wanjiru', email: 'wanjiru@example.com', isAdmin: false },
  { id: KAMAU, name: 'Kamau', email: 'kamau@example.com', isAdmin: false }
]

export class FakeImmich {
  assets: FakeAsset[] = []
  albums: FakeAlbum[] = []
  trashed: string[] = []
  // Photos hold one face at most: person group id -> name its owner gave it
  faceNames: Record<string, string> = {}

  constructor (perPerson = 2) {
    const members = [DANIEL, AMINA, OTIENO, WANJIRU]
    const ratios = [1.5, 0.75, 1.33, 1, 0.67, 1.78]
    for (let i = 0; i < perPerson * members.length; i++) {
      const day = 10 + (i % 3)
      this.assets.push({ id: uuid(i + 1), owner: members[i % members.length], at: `2026-12-${day}T${String(8 + (i % 12)).padStart(2, '0')}:15:00`, ratio: ratios[i % ratios.length] })
    }
    this.albums = [{
      id: ALBUM,
      name: 'Lake weekend',
      key: 'lake-key',
      users: [{ id: DANIEL, role: 'owner' }, { id: AMINA, role: 'editor' }, { id: OTIENO, role: 'editor' }, { id: WANJIRU, role: 'viewer' }],
      assets: this.assets.map(a => a.id)
    }, { id: OTHER_ALBUM, name: 'Just Daniel', key: 'solo-key', users: [{ id: DANIEL, role: 'owner' }], assets: [] }]
  }

  private albumInfo (a: FakeAlbum) {
    return {
      id: a.id,
      albumName: a.name,
      assetCount: a.assets.length,
      albumThumbnailAssetId: a.assets[0] || null,
      startDate: '2026-12-10',
      endDate: '2026-12-12',
      order: 'desc',
      albumUsers: a.users.map(u => ({ user: { id: u.id, name: users.find(x => x.id === u.id)!.name }, role: u.role }))
    }
  }

  /** Answer one API call. `undefined` means "not part of the stand-in". */
  handle (method: string, url: URL, headers: Record<string, string>, body?: Record<string, unknown>): { status: number, body: unknown } | undefined {
    const ok = (v: unknown) => ({ status: 200, body: v })
    const no = { status: 400, body: { message: 'Not found or no access' } }
    const p = url.pathname.replace(/^\/api/, '')
    const q = url.searchParams
    const bearer = (headers.authorization || headers.Authorization || '').replace('Bearer tok-', '')
    const me = headers['x-api-key'] || headers['X-Api-Key'] ? users[0] : users.find(u => u.id === bearer)
    const byKey = this.albums.find(a => a.key === q.get('key'))
    const roleOf = (a: FakeAlbum | undefined) => a?.users.find(u => u.id === me?.id)?.role
    const ids = (body?.ids || []) as string[]
    const ownerOf = (id: string) => this.assets.find(a => a.id === id)?.owner

    if (p === '/server/ping') return ok({ res: 'pong' })
    if (p === '/server/version') return ok({ major: 3, minor: 2, patch: 4 })
    if (p === '/users' && me) return ok(users)
    if (p === '/users/me' && me) return ok(me)
    if (p === '/shared-links/me') return byKey ? ok({ id: uuid(800), key: byKey.key, type: 'ALBUM', album: this.albumInfo(byKey), assets: [], allowUpload: true, allowDownload: true, showMetadata: true, expiresAt: null }) : { status: 401, body: {} }
    if (p === '/shared-links' && me) return ok(this.albums.filter(a => roleOf(a) === 'owner').map(a => ({ id: uuid(800), key: a.key, type: 'ALBUM', album: this.albumInfo(a), allowUpload: true, allowDownload: true, expiresAt: null })))
    if (p === '/albums' && me && method === 'GET') {
      const owned = q.get('isOwned')
      return ok(this.albums.filter(a => roleOf(a) && (owned === null || (roleOf(a) === 'owner') === (owned === 'true'))).map(a => this.albumInfo(a)))
    }
    if (p.startsWith('/timeline/')) {
      const album = this.albums.find(a => a.id === q.get('albumId'))
      if (!album || (!roleOf(album) && byKey !== album)) return no
      const list = this.assets.filter(a => album.assets.includes(a.id))
      if (p === '/timeline/buckets') return ok(list.length ? [{ timeBucket: '2026-12-01', count: list.length }] : [])
      return ok({
        id: list.map(a => a.id),
        ownerId: list.map(a => a.owner),
        ratio: list.map(a => a.ratio),
        isImage: list.map(() => true),
        isTrashed: list.map(() => false),
        fileCreatedAt: list.map(a => a.at),
        localOffsetHours: list.map(() => 3),
        thumbhash: list.map(() => null),
        livePhotoVideoId: list.map(() => null)
      })
    }
    if (p === '/assets' && method === 'DELETE') {
      if (!ids.every(id => ownerOf(id) === me?.id)) return no
      this.trashed.push(...ids)
      this.assets = this.assets.filter(a => !ids.includes(a.id))
      for (const a of this.albums) a.assets = a.assets.filter(id => !ids.includes(id))
      return ok({})
    }
    let m = p.match(/^\/albums\/([\w-]+)$/)
    if (m) {
      const album = this.albums.find(a => a.id === m![1])
      if (!roleOf(album)) return no
      if (method === 'GET') return ok(this.albumInfo(album!))
      if (roleOf(album) !== 'owner') return no
      if (method === 'DELETE') this.albums = this.albums.filter(a => a !== album)
      return ok({})
    }
    m = p.match(/^\/albums\/([\w-]+)\/assets$/)
    if (m && method === 'DELETE') {
      const album = this.albums.find(a => a.id === m![1])
      const role = roleOf(album)
      if (!album || !role || role === 'viewer') return no
      const gone = ids.filter(id => role === 'owner' || ownerOf(id) === me?.id)
      album.assets = album.assets.filter(id => !gone.includes(id))
      return ok(ids.map(id => ({ id, success: gone.includes(id) })))
    }
    if (p === '/search/metadata' && me) {
      const album = this.albums.find(a => a.id === (body?.albumIds as string[])?.[0])
      if (!roleOf(album)) return no
      // Face groups belong to one account, so people only come back on your own photos
      const items = this.assets.filter(a => album!.assets.includes(a.id)).map(a => ({
        id: a.id, ownerId: a.owner, people: a.owner === me.id && a.face ? [{ id: a.face, name: this.faceNames[a.face] || '', isHidden: false }] : []
      }))
      return ok({ assets: { items, nextPage: null } })
    }
    if (p === '/faces' && me) {
      const a = this.assets.find(x => x.id === q.get('id'))
      if (!a || a.owner !== me.id) return no
      return ok(a.face ? [{ imageWidth: 1500, imageHeight: 1000, boundingBoxX1: 600, boundingBoxY1: 250, boundingBoxX2: 840, boundingBoxY2: 550, person: { id: a.face } }] : [])
    }
    m = p.match(/^\/assets\/([\w-]+)$/)
    if (m && method === 'GET') {
      const a = this.assets.find(x => x.id === m![1])
      return a ? ok({ id: a.id, ownerId: a.owner, type: 'IMAGE', originalFileName: 'IMG_' + Number(a.id.slice(-4)) + '.jpg', originalMimeType: 'image/jpeg', fileCreatedAt: a.at + '.000Z', localDateTime: a.at + '.000Z', width: 1500, height: Math.round(1500 / a.ratio), exifInfo: { make: 'Pixel', model: '9' } }) : no
    }
    return undefined
  }
}
