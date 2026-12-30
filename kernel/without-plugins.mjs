/**
 * One start without the user's plugins. The same rule as in fishball-core's instance ("Disable third-party plugins"), from its
 * `src/native-runtime/overlay.js` and `installation.js`: nothing is uninstalled or switched off in the profile, a patch for this
 * start alone switches off the plugins' rows and puts back what they changed in ours.
 */
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const PATCH = 'without-plugins.patch.yml'

/** Every row of a composed profile by id, those inside groups included. */
function rowsById(entries, rows = new Map()) {
  for (const row of entries) {
    rows.set(row.id, row)
    if (row.group && Array.isArray(row.config)) rowsById(row.config, rows)
  }
  return rows
}
/** What a patch writes for an option that the kept row does not have. */
const ABSENT = { config: {}, disabled: false }

/**
 * The patch that turns the composition `all` back into `kept`: a row that only `all` has is switched off, and an option of a kept
 * row gets its kept value. A group's own rows are compared one by one, unless the plugins replaced its config and a kept row
 * went with it: then the group gets it back whole.
 */
export function rowsOff(all, kept) {
  const keptRows = rowsById(kept)
  const allRows = rowsById(all)
  const lost = (row) => row.group && Array.isArray(row.config) && row.config.some((inner) => !allRows.has(inner.id) || lost(inner))
  const restored = new Set()
  const operations = []
  for (const [id, row] of allRows) {
    if (id === undefined || restored.has(id)) continue
    const own = keptRows.get(id)
    if (own && row.group && own.group && Array.isArray(row.config) && lost(own)) for (const inner of rowsById(row.config).keys()) restored.add(inner)
    if (own === undefined) { operations.push({ id, disabled: true }); continue }
    const changed = Object.keys({ ...row, ...own })
      .filter((key) => key !== 'name' && !(key === 'config' && row.group && own.group && !lost(own)) && !isDeepStrictEqual(row[key], own[key]))
      .map((key) => [key, own[key] ?? ABSENT[key] ?? null])
    if (changed.length > 0) operations.push({ id, ...Object.fromEntries(changed) })
  }
  return operations
}

/** How many rows run without an id, those inside running groups included. No patch can name such a row. */
const unnamed = (rows) => rows.filter(({ disabled }) => disabled !== true)
  .reduce((count, row) => count + (row.id ? 0 : 1) + (row.group && Array.isArray(row.config) ? unnamed(row.config) : 0), 0)

/** Call it at every start, so that no patch of an earlier one is left. */
export const removePatch = (dshHome) => rmSync(join(dshHome, PATCH), { force: true })

/**
 * Writes the patch. It must come before our own `overlay.patch.yml`, which has the last word. A plugin with a row that no patch can
 * name is switched off in the profile instead; it stays installed, and the user can switch it on again.
 * @param {object} options
 * @param {any} options.boot DSH's `dsh-app-boot`
 * @param {string} options.installAnchor the `package.json` of the DSH that will run
 * @param {string} options.dshHome
 * @param {string} options.folder the profile's
 * @param {string[]} options.shipped the bundles that are ours. Every other one is the user's plugin
 * @returns {string} the patch file
 */
export function leaveOutPlugins({ boot, installAnchor, dshHome, folder, shipped }) {
  const profile = boot.loadProfileDirectory('fishball', folder, installAnchor)
  const home = boot.loadOptionalPatches('fishball', join(dshHome, boot.PROFILE_PATCH_FILENAME)) ?? []
  const compose = (layers) => boot.composeEntries([...layers.map((layer) => layer.patches), profile.patches, home])
  const own = ({ packageName }) => shipped.includes(packageName)
  const kept = compose(profile.layers.filter(own))
  const stays = (plugin) => {
    const all = compose(profile.layers.filter((layer) => own(layer) || layer === plugin))
    return unnamed(boot.composeEntries([[{ insert: all }], rowsOff(all, kept)])) > unnamed(kept)
  }
  const off = profile.layers.filter((layer) => !own(layer) && stays(layer)).map(({ packageName }) => packageName)
  if (off.length > 0) {
    const manifest = boot.readProfileManifest('fishball', folder)
    boot.writeProfileBundles(folder, manifest, manifest.dsh.profile.bundles.filter((name) => !off.includes(name)))
  }
  const file = join(dshHome, PATCH)
  // JSON is YAML too. The rows can hold the user's settings.
  writeFileSync(file, JSON.stringify(rowsOff(compose(profile.layers.filter(({ packageName }) => !off.includes(packageName))), kept)), { mode: 0o600 })
  return file
}
