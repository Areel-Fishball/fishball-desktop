/**
 * Creates or refreshes the `fishball` profile in a DSH_HOME of our own, from `kernel/profile.json`.
 * Packages are linked from this checkout. The user's bundle choices and their own patch file are kept.
 *
 *   npm run profile -- [--dsh-home <dir>]
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { DEFAULT_DSH_HOME, ROOT, safeDshHome } from './lib/dsh.mjs'

/**
 * @param {string} dshHome
 * @param {{ without?: string[] }} [options] bundles to leave out, for testing that they are removable
 * @returns {Promise<string>} the profile folder
 */
export async function buildProfile(dshHome, { without = [] } = {}) {
  const home = safeDshHome(dshHome)
  const { prepareProfile } = await import('../kernel/profile.mjs')
  return prepareProfile({
    boot: await import('@deepseek-ai/dsh-app-boot'),
    dshHome: home,
    template: JSON.parse(readFileSync(join(ROOT, 'kernel/profile.json'), 'utf8')),
    without,
    locate(name) {
      const target = join(ROOT, 'node_modules', name)
      if (!existsSync(join(target, 'package.json'))) throw new Error(`${name} is not installed; run npm ci`)
      return target
    },
  })
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { 'dsh-home': { type: 'string', default: DEFAULT_DSH_HOME } } })
  console.log(`profile ready: ${await buildProfile(resolve(values['dsh-home']))}`)
}
