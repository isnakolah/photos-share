// The small marks on a photo's tile: how many comments it has, and "hidden
// for now" when it's waiting on a take-down request this viewer is part of.

import { state } from './state.js'
import type { GalleryItem } from '../shared/types.js'

export function setTileBadge (tile: HTMLElement, item: GalleryItem) {
  tile.querySelector('.tile-talk')?.remove()
  if (!item.comments) return
  const badge = document.createElement('span')
  badge.className = 'tile-talk'
  badge.setAttribute('aria-label', item.comments + (item.comments === 1 ? ' comment' : ' comments'))
  badge.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9,22A1,1 0 0,1 8,21V18H4A2,2 0 0,1 2,16V4C2,2.89 2.9,2 4,2H20A2,2 0 0,1 22,4V16A2,2 0 0,1 20,18H13.9L10.2,21.71C10,21.9 9.75,22 9.5,22H9Z"/></svg>'
  badge.append(String(item.comments))
  tile.append(badge)
}

/** Redraw the badge if the photo's tile is on the page right now. */
export function updateTileBadge (item: GalleryItem) {
  const tile = state.renderedTiles.get(state.items.indexOf(item))
  if (tile) setTileBadge(tile, item)
}
