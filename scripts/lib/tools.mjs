/** Copies the command line tools that the app brings along into its `lib`. */
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { npmGlobals } from '../../apps/desktop/src/tools.mjs'

/** Documentation, and programs for other systems. */
const NOT_NEEDED = {
  pnpm: /^(README\.md|CHANGELOG\.md|dist\/vendor|dist\/node_modules\/@reflink\/reflink-[^/]+|.*\.cmd)$/,
  npm: /^(README\.md|docs|man|bin\/[^/]+\.(cmd|ps1))$/,
}

/** The lowest of npm's settings, so the user's own `.npmrc` still decides. The app's npm must not offer to replace itself. */
const npmrcFor = (platform) => `prefix=${npmGlobals(platform)}\nupdate-notifier=false\n`

/**
 * @param {string} modules where the pinned packages are installed
 * @param {string} lib
 * @param {{ platform?: NodeJS.Platform, arch?: string }} [system] what they are for
 */
export function copyTools(modules, lib, { platform = process.platform, arch = process.arch } = {}) {
  /** Copies files quickly, where the file system can. */
  const reflink = `/@reflink/reflink-${platform}-${arch}`
  for (const [name, notNeeded] of Object.entries(NOT_NEEDED)) {
    const from = join(modules, name)
    const { version } = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'))
    const target = join(lib, name)
    rmSync(target, { recursive: true, force: true })
    // Links stay relative. Otherwise they lead out of the app, which breaks its signature.
    cpSync(from, target, { recursive: true, verbatimSymlinks: true, filter: (file) => {
      const path = relative(from, file).split(sep).join('/')
      return path.includes(reflink) || !notNeeded.test(path)
    } })
    console.log(`${name} ${version}`)
  }
  writeFileSync(join(lib, 'npm/npmrc'), npmrcFor(platform))
}
