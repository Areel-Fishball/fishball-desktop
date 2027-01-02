/** Prepares a profile and becomes the ordinary `dsh` command line with `process.argv`. For the host and for the local DSH. */
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { prepareProfile } from './profile.mjs'
import { repairProfile, undoRepair } from './repair.mjs'
import { leaveOutPlugins, removePatch } from './without-plugins.mjs'

const here = dirname(fileURLToPath(import.meta.url))

/** Trouble with the user's plugins must not keep a DSH from starting. */
const warn = (error) => console.error(`the plugins could not be repaired: ${error.message}`)

/**
 * @param {object} options
 * @param {string} options.packages the folder with DSH and our plugins
 * @param {string} options.dshHome
 * @param {string} options.profile
 * @param {object} options.template the shipped profile `package.json`
 * @param {boolean} [options.required] see `prepareProfile`
 * @param {string[]} [options.without] see `prepareProfile`
 * @param {boolean} [options.withoutPlugins] this start leaves out the user's plugins
 */
export async function runDsh({ packages, dshHome, profile, template, required, without, withoutPlugins = false }) {
  const load = (file) => import(pathToFileURL(join(packages, file)).href)
  const { runCli } = await load('@deepseek-ai/dsh/lib/bin.js')
  const boot = await load('@deepseek-ai/dsh-app-boot/lib/index.js')
  try { undoRepair(boot.resolveProfileDir(profile, dshHome)) } catch (error) { warn(error) }
  const folder = prepareProfile({ boot, dshHome, profile, template, required, without, locate: (name) => join(packages, name) })
  removePatch(dshHome)
  if (withoutPlugins) {
    const patch = leaveOutPlugins({ boot, installAnchor: join(packages, '@deepseek-ai/dsh/package.json'), dshHome, folder, shipped: template.dsh.profile.bundles })
    process.argv.splice(process.argv.indexOf('--patch'), 0, '--patch', patch)
  } else await repairProfile(folder).catch(warn)
  await runCli({
    packageManager: {
      command: process.execPath,
      args: [join(here, 'package-manager.mjs')],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    },
  })
}
