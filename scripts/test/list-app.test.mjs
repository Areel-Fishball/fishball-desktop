/** The lists by which an app finds its newer version: written here, and read by the app's own code. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { integrityOf } from '../lib/packages.mjs'
import { listApps } from '../list-app.mjs'

const build = (platform) => platform
const folderWith = (t, ...names) => {
  const folder = mkdtempSync(join(tmpdir(), 'fishball-lists-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  for (const name of names) writeFileSync(join(folder, name), name)
  return folder
}

test('each system whose file is there gets a list, and a release and a test build have their own addresses', (t) => {
  const names = { darwin: 'Fishball-Desktop-mac-arm64.zip', win32: 'Fishball-Desktop-1.6.0-test-setup.exe', linux: 'Fishball-Desktop-1.6.0-amd64.deb' }
  const folder = folderWith(t, ...Object.values(names), 'Fishball-Desktop-1.6.0-mac-arm64.dmg', 'SHA256SUMS')
  assert.deepEqual(listApps(folder, '1.6.0', build), ['app-darwin-arm64.json', 'app-win32-x64.json', 'app-linux-x64.json'])
  const list = (name) => JSON.parse(readFileSync(join(folder, name), 'utf8'))
  assert.deepEqual(list('app-linux-x64.json'), {
    format: 1, version: '1.6.0', build: 'linux', file: names.linux, integrity: integrityOf(Buffer.from(names.linux)), size: names.linux.length,
    url: `https://github.com/Areel-Fishball/fishball-desktop/releases/download/v1.6.0/${names.linux}`,
  })
  assert.equal(list('app-darwin-arm64.json').file, names.darwin)
  const staging = folderWith(t, names.darwin)
  assert.deepEqual(listApps(staging, '1.6.0-staging.20270102093000.1a2b3c4', build), ['app-darwin-arm64.json'])
  assert.match(JSON.parse(readFileSync(join(staging, 'app-darwin-arm64.json'), 'utf8')).url, /\/releases\/download\/staging-build\/Fishball-Desktop-mac-arm64\.zip$/)
})

test('two files for one system are refused, and none gives no list', (t) => {
  assert.throws(() => listApps(folderWith(t, 'a-amd64.deb', 'b-amd64.deb'), '1.6.0', build), /a-amd64\.deb, b-amd64\.deb/)
  assert.deepEqual(listApps(folderWith(t, 'x.dmg'), '1.6.0', build), [])
})
