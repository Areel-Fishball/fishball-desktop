/** Renames the page DSH serves, so the DeepSeek name and icon do not show while the browser half loads. */
import { FISH_ICON } from './fish.ts'
import { PRODUCT, UPSTREAM } from './product.ts'

export function rebrandIndex(html: string): string {
  return html
    .replace(`<title>${UPSTREAM}</title>`, `<title>${PRODUCT}</title>`)
    .replace(/(<meta name="apple-mobile-web-app-title" content=")[^"]*/, `$1${PRODUCT}`)
    // The manifest and the touch icon are static files with DeepSeek's name and whale.
    .replace(/\s*<link rel="(?:icon|manifest|apple-touch-icon)"[^>]*>/g, '')
    .replace('</head>', `  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(FISH_ICON)}" />\n  </head>`)
}
