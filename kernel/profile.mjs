/** Creates and refreshes the `fishball` DSH profile. Used by the app on every start and by the dev scripts. */
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PROFILE = 'fishball'
/** DSH's own arguments for every start: which profile, and our patch above everything in it. */
export const PROFILE_ARGS = ['--profile', PROFILE, '--patch', fileURLToPath(new URL('overlay.patch.yml', import.meta.url))]
const CORE = 'fishball-core'
/** Our own field in the profile manifest. DSH keeps fields it does not know. */
const STATE = 'fishballDesktop'
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))

/** Windows refuses to rename what a virus scanner has open, usually for less than a second. */
export function renameWithRetry(from, to) {
  for (let tried = 1; ; tried++) {
    try { return renameSync(from, to) } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || tried > 10) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, tried * 200)
    }
  }
}

/**
 * Point the profile at the shipped packages and keep the user's choices. A shipped bundle is switched on only
 * the first time a profile sees it, so one that the user disabled or removed stays that way after an upgrade.
 * @param {object} options
 * @param {Pick<typeof import('@deepseek-ai/dsh-app-boot'), 'initProfile' | 'resolveProfileDir'>} options.boot from the DSH that will run
 * @param {string} options.dshHome
 * @param {object} options.template the shipped profile `package.json`
 * @param {(name: string) => string} options.locate the folder of a shipped package
 * @param {string} [options.profile]
 * @param {boolean} [options.required] every shipped bundle comes back at each start, whatever the user did with it
 * @param {string[]} [options.without] bundles to take out: what ended the local DSH, and for testing that ours are removable
 * @returns {string} the profile folder
 */
export function prepareProfile({ boot: { initProfile, resolveProfileDir }, dshHome, template, locate, profile = PROFILE, required = false, without = [] }) {
  const dir = resolveProfileDir(profile, dshHome)
  initProfile(dir, [])
  const manifestPath = join(dir, 'package.json')
  const manifest = readJson(manifestPath)
  const seen = new Set(manifest[STATE]?.seen ?? [])
  const shipped = template.dsh.profile.bundles
  // Bundles of an earlier kernel that this one does not bring. Their links lead into that kernel's folder, which an update deletes.
  const retired = [...seen].filter((name) => !shipped.includes(name))
  const current = (manifest.dsh?.profile?.bundles ?? []).filter((name) => !retired.includes(name))

  const wanted = (required ? [...shipped, ...current.filter((name) => !shipped.includes(name))]
    : [...current, ...shipped.filter((name) => !seen.has(name) && !current.includes(name))])
    .filter((name) => !without.includes(name))
  // fishball-core's patch must come last: it only reaches rows that earlier bundles insert. DSH appends a bundle
  // that is switched on again, so the order is restored here.
  const bundles = [...wanted.filter((name) => name !== CORE), ...wanted.filter((name) => name === CORE)]

  const dependencies = { ...manifest.dependencies }
  for (const name of [...retired, ...Object.keys(template.dependencies)]) {
    const removedByUser = !required && seen.has(name) && !(name in dependencies)
    delete dependencies[name]
    const link = join(dir, 'node_modules', name)
    const old = lstatSync(link, { throwIfNoEntry: false })
    // Only the link itself: behind it are the app's or the kernel's own files.
    if (old?.isSymbolicLink()) unlinkSync(link)
    else if (old) rmSync(link, { recursive: true })
    if (retired.includes(name) || removedByUser || without.includes(name)) continue
    // Linked again on every start: the app may have been moved or replaced since the last one.
    const target = locate(name)
    mkdirSync(join(dir, 'node_modules'), { recursive: true })
    symlinkSync(target, link, 'junction')
    dependencies[name] = `link:${target}`
  }

  const next = {
    ...manifest,
    dependencies,
    dsh: { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles } },
    [STATE]: { seen: shipped },
  }
  // Replaced in one step, so a crash cannot leave half a manifest.
  writeFileSync(`${manifestPath}.tmp`, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
  renameWithRetry(`${manifestPath}.tmp`, manifestPath)
  return dir
}
