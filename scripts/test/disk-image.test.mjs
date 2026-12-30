/** The window of the .dmg. Only a Mac can show it, but what the Finder reads can be compared anywhere. */
import assert from 'node:assert/strict'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { contentsOf, PICTURE, windowLayout } from '../lib/disk-image.mjs'

const time = (text) => BigInt(Date.parse(text)) * 1_000_000n

test('the layout has the same bytes as the one of dmgbuild', () => {
  // Written with ds_store 1.3.4 and mac_alias 2.2.4, the libraries of dmgbuild 2.0.0, for a volume with these numbers. The Finder is known to read those.
  const expected = readFileSync(new URL('fixtures/disk-image-layout.bin', import.meta.url))
  const volume = { name: 'Fishball Desktop', path: '/Volumes/Fishball Desktop', created: time('2026-12-31T01:02:03.500Z') }
  const picture = { name: '.background.tiff', folder: 2, id: 21, created: time('2026-12-31T01:02:04.250Z') }
  assert.ok(windowLayout(volume, picture, 'Fishball Desktop.app').equals(expected))
  assert.ok(!expected.includes('pBBk'), 'with that record the window stays white from macOS 26.2 on')
})

test('the picture is there for both kinds of screen, in the size that the window expects', () => {
  for (const [name, scale] of [['background.png', 1], ['background@2x.png', 2]]) {
    const png = readFileSync(new URL(`../../apps/desktop/assets/disk-image/${name}`, import.meta.url))
    assert.deepEqual({ width: png.readUInt32BE(16) / scale, height: png.readUInt32BE(20) / scale }, PICTURE)
  }
})

test('a copy of the app that differs anywhere is noticed', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'fishball-image-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const app = join(temp, 'app')
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true })
  writeFileSync(join(app, 'Contents/MacOS/Fishball Desktop'), 'program', { mode: 0o755 })
  symlinkSync('MacOS', join(app, 'Contents/Current'))
  const changed = (change) => {
    const copy = mkdtempSync(join(temp, 'copy-'))
    cpSync(app, copy, { recursive: true, verbatimSymlinks: true })
    assert.deepEqual(contentsOf(copy), contentsOf(app))
    change(copy)
    assert.notDeepEqual(contentsOf(copy), contentsOf(app))
  }
  changed((copy) => writeFileSync(join(copy, 'Contents/MacOS/Fishball Desktop'), 'another'))
  changed((copy) => chmodSync(join(copy, 'Contents/MacOS/Fishball Desktop'), 0o644))
  changed((copy) => writeFileSync(join(copy, 'more'), ''))
  changed((copy) => { unlinkSync(join(copy, 'Contents/Current')); symlinkSync('elsewhere', join(copy, 'Contents/Current')) })
})
