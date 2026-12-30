/** The Fishball fish, as fishball-core draws it (MIT, `ui/client.brand.js`). */
export const FISH = {
  viewBox: '0 0 24 24',
  body: 'M7.4 16.6 L7.4 9.9 L11.3 5.6 L18.4 5.6 L18.4 12.7 L14.1 16.6 Z M7.4 16.6 L2.6 21.4 L7.4 21.4 Z',
  eye: 'M14.6 7.4 h2 v2 h-2 Z',
  accent: '#EC0A6E',
} as const

/** Stand-alone file for the tab icon; it follows the system's light or dark theme. */
export const FISH_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${FISH.viewBox}">`
  + '<style>.b{fill:#111}@media(prefers-color-scheme:dark){.b{fill:#fff}}</style>'
  + `<path class="b" d="${FISH.body}"/><path fill="${FISH.accent}" d="${FISH.eye}"/></svg>`
