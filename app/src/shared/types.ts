/*
 * Types shared between the server (Preact SSR) and the client (gallery).
 * Only put a type here if it crosses the server/client boundary - i.e. it
 * describes data the server serialises into the gallery's init JSON block.
 */

/**
 * Per-asset EXIF / location metadata shown in the info sidebar. Each field
 * is optional - the server only includes a field when either the group's
 * `enableAll` is true (`ipp.showMetadata.exif.enableAll` /
 * `.location.enableAll`) or the field's own per-field flag is true.
 * Strings are plain text (the client uses `textContent`, not `innerHTML`).
 */

export type GroupByDateMode = 'month' | 'day'

export interface GalleryExif {
  dateTimeOriginal?: string // ISO date string; client formats with Intl.DateTimeFormat
  timeZone?: string
  fileName?: string
  width?: number
  height?: number
  fileSizeInByte?: number // raw bytes; client formats for display
  make?: string
  model?: string
  lensModel?: string
  exposureTime?: string
  iso?: number
  fNumber?: number
  focalLength?: number
  city?: string
  state?: string
  country?: string
  latitude?: number
  longitude?: number
}

export interface GalleryItem {
  id: string
  // Display name of whoever added this asset
  uploadedBy?: string
  // What the viewer may do to it: 'trash' (their own photo), 'remove' (album
  // owner taking someone else's photo out of the album), or undefined (nothing)
  deleteKind?: 'trash' | 'remove'
  // Who added it (album member id), and whether that's the viewer
  ownerId?: string
  mine?: boolean
  // How many comments it has, for the badge on its tile
  comments?: number
  // The take-down request this photo is waiting on, if the viewer is part of it
  waiting?: string
  type: 'IMAGE' | 'VIDEO'
  previewUrl: string
  fullUrl?: string
  thumbnailUrl: string
  downloadUrl?: string
  // Pre-stringified JSON describing the video source (used to build a <video>
  // element for video slides in the PhotoSwipe lightbox)
  videoData?: string
  // Playback URL for a motion photo's clip, when the asset has one and
  // ipp.motionPhotos is enabled. Drives the tile badge + lightbox toggle.
  motionUrl?: string
  // Immich uses "description" but this is our caption
  description?: string
  downloadFilename: string
  width?: number
  height?: number
  thumbhash?: string
  fileCreatedAt?: string
  // Photographer's local wall-clock timestamp, used for date grouping. See
  // Asset.localDateTime. Falls back to fileCreatedAt when absent.
  localDateTime?: string
  exif?: GalleryExif
  // True for album "grid" items whose exif / description / real download
  // filename haven't been loaded yet. The client fetches them from the
  // `/meta/` route the first time the item opens in the lightbox.
  needsDetail?: boolean
}

/**
 * Per-asset detail fetched on demand from the `/meta/` route when a lazy
 * (`needsDetail`) album item opens in the lightbox. Mirrors the subset of a
 * full asset the gallery actually renders. All fields respect the share's
 * `showMetadata` toggle and the operator's `ipp.showMetadata.*` config.
 */
export interface AssetMetadata {
  exif?: GalleryExif
  description?: string
  downloadFilename?: string
}

export interface LightboxConfig {
  showArrows: boolean
  showDownload: boolean
  mobileArrows: boolean
  autoPlayVideos: boolean
  options?: Record<string, unknown>
}

/**
 * Metadata-rendering decisions made server-side and forwarded to the client.
 * Whether to render description in each surface, and whether the sidebar
 * has any content the operator wants surfaced (when false, the client skips
 * registering the sidebar + its toolbar toggle entirely).
 */
export interface MetadataConfig {
  descriptionInCaption: boolean
  descriptionInSidebar: boolean
  sidebarHasContent: boolean
  locationWebLink: boolean
}

/** What the living-album scripts need to know about the album and the viewer. */
export interface LivingInit {
  me: string
  isOwner: boolean
  // Album owner or admin: gets a delete button on every open photo
  canDeleteAll: boolean
  albumOwner: { id: string, name: string }
  members: Array<{ id: string, name: string }>
  comments: boolean
  asks: boolean
  hideWaiting: boolean
  // People whose comments the owner has paused (owner only)
  paused: string[]
}

/**
 * Shape of the JSON init block embedded in `gallery.tsx` and consumed by
 * `client/init.ts`. The server writes it via `jsonForInlineScript`; the
 * client reads it via `readInitParams()`.
 */
export interface InitParams {
  items?: GalleryItem[]
  // Album the page shows, for delete requests (photos-share)
  albumId?: string
  openItem?: number
  lightboxConfig?: LightboxConfig
  metadataConfig?: MetadataConfig
  groupByDate?: GroupByDateMode | false
  metaBase?: string
  living?: LivingInit
}
