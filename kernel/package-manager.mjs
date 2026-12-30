/**
 * DSH runs this in place of `pnpm`, in the profile folder. Uninstalling a plugin that ships with the kernel needs no
 * package manager: it is a link, and a line in the profile's manifest. All else goes to the pnpm in the app, never to one of
 * the user's: DSH and fishball-core are tested with this one.
 */
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** The app says where its pnpm is. */
const { FISHBALL_PNPM: PNPM } = process.env

/**
 * Forget a linked package. Only the link goes; the package behind it, inside the kernel, is not touched.
 * @returns {boolean} false when it is not one of the kernel's linked packages
 */
export function removeLinked(profile, name) {
  const manifestPath = join(profile, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (!manifest.fishballDesktop?.seen?.includes(name) || !manifest.dependencies?.[name]?.startsWith('link:')) return false
  const link = join(profile, 'node_modules', name)
  if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(link)
  delete manifest.dependencies[name]
  writeFileSync(`${manifestPath}.tmp`, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  renameSync(`${manifestPath}.tmp`, manifestPath)
  return true
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const [command, ...names] = args.filter((item) => !item.startsWith('-'))
  if (command === 'remove' && names.length === 1 && removeLinked(process.cwd(), names[0])) {
    console.log(`removed ${names[0]}`)
  } else if (PNPM && existsSync(PNPM)) {
    // In this process, so that arguments, output, exit code and signals are pnpm's own.
    process.argv[1] = PNPM
    // Its hint, which DSH would show, tells people to install another pnpm.
    process.env.pnpm_config_update_notifier ??= 'false'
    await import(pathToFileURL(PNPM).href)
  } else {
    // DSH and fishball-core know this code. Only a checkout that was not built, or DSH without the app, gets here.
    console.error('The pnpm that belongs to this app is missing.')
    process.exitCode = 127
  }
}
