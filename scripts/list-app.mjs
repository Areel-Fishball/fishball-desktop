#!/usr/bin/env node
/**
 * Writes the lists by which an app finds its newer version, one for each system whose file is in a folder: `app-<system>-<processor>.json`. They go onto
 * the same page on GitHub as the files, see docs/RELEASING.md. apps/desktop/src/app-update.mjs reads them.
 *
 *   node scripts/list-app.mjs <folder>     in the checkout that has built the files, after the last change to them, such as a signature
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { listName } from '../apps/desktop/src/app-update.mjs'
import { GITHUB, TAG } from '../apps/desktop/src/test-builds.mjs'
import { isTestVersion } from '../apps/desktop/src/versions.mjs'
import { buildId, shellVersion } from './lib/app.mjs'
import { integrityOf } from './lib/packages.mjs'

/** The end of each file's name. On a Mac it is the .zip: the .dmg is for people. */
const FILES = { 'mac-arm64.zip': ['darwin', 'arm64'], 'setup.exe': ['win32', 'x64'], 'amd64.deb': ['linux', 'x64'] }

/** @returns {string[]} the names of the lists */
export function listApps(folder, version = shellVersion(), build = buildId) {
  return Object.entries(FILES).flatMap(([end, [platform, arch]]) => {
    const found = readdirSync(folder).filter((name) => name.endsWith(end))
    if (found.length === 0) return []
    if (found.length > 1) throw new Error(`which one is for ${platform}? ${found.join(', ')}`)
    const [file] = found
    const data = readFileSync(join(folder, file))
    // `url` is for the Mac alone: Electron's updater reads this list too, and wants the whole address.
    const url = `${GITHUB}fishball-desktop/releases/download/${isTestVersion(version) ? TAG : `v${version}`}/${file}`
    const name = listName(platform, arch)
    writeFileSync(join(folder, name), JSON.stringify({ format: 1, version, build: build(platform), file, integrity: integrityOf(data), size: data.length, url }, null, 2) + '\n')
    return [name]
  })
}

if (import.meta.main) {
  const [folder] = process.argv.slice(2)
  if (!folder) { console.error('usage: see the head of scripts/list-app.mjs'); process.exit(2) }
  const names = listApps(resolve(folder))
  if (names.length === 0) throw new Error(`no app is in ${folder}`)
  console.log(names.join('\n'))
}
