# App icon

`fishball-icon-256.svg` is Fishball's official logo, an unchanged copy:

- Source: <https://github.com/Areel-Fishball/dsh-fishball>, `docs/design/install-page/src/fishball-icon-256.svg`
- Version: tag `v1.3.1`, commit [`4f9e71b`](https://github.com/Areel-Fishball/dsh-fishball/commit/4f9e71b378c15617e6ae0c157642e68925981ee6), blob `9f2a9c10e5a65bda18cd71e990b4c8bdbfc9f7b9`
- License: MIT, Copyright (c) 2026 Arrosin. The full text is in `node_modules/fishball-core/LICENSE`, which the app ships.

It is the icon of the whole Fishball set. `fishball-core` 1.3.1 draws the same fish as its logo (`ui/client.brand.js`). The icons
of the single packages add a badge to it.

`icon.icns` is made from it with `npm run icon`: scaled, clipped to a rounded tile and given Apple's margin. `icon.png` (Linux) and `icon.ico`
(Windows) are made with `scripts/make-icon-other.cjs`, without the margin. Do not edit them.

# The window of the .dmg

`disk-image/background.svg` is ours, in the shapes and colours of <https://www.areel.org/dsh-fishball/>. The two PNG files are drawn from it with librsvg, `rsvg-convert -z 1` and `-z 2`, and
reduced to 128 colours. `scripts/package-dmg.mjs` puts both into one file. `scripts/lib/disk-image.mjs` has the places of the icons and the size of the window; change them together.
