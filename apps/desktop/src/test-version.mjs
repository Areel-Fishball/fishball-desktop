/**
 * The developer option: whether the app takes test versions, and what becomes of the user's data when it goes to one and back.
 *
 *   test-version.json    `test`: the user wants test versions. `restore`: the next one gets the data that the last one left
 *   data-copies/<name>/  `dsh` is a whole DSH home, and `copy.json` says which kernel had it last, and what it is:
 *                        `before`  as it was before a test version had it, for the way back to the release
 *                        `test`    what a test version left when the user went back to a release that cannot read it. Only the user removes it
 *   data-copies/moving.json  one home is taking the place of another. A start that finds it ends that first
 *
 * The numbers inside DSH's and Fishball's files do not say reliably whether an older version can read them, so the versions decide: a release can read
 * what a test version wrote when it has at least its number, and came after the release that the user had before. docs/KERNEL.md has the reasons.
 */
import { existsSync, mkdirSync, readdirSync, readlinkSync, rmSync, symlinkSync } from 'node:fs'
import { constants, copyFile, lstat, mkdir, readdir, rm, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from './platform.mjs'
import { dataRuntime, readJson, setDataRuntime, writeJson } from './state.mjs'
import { hasSameOrHigherNumbers, isAsNew, isNewer, isTest, partsOf } from './versions.mjs'

const BEFORE = 'before'
const TEST = 'test'
const MARKER = 'copy.json'
const HOME = 'dsh'
const PARTIAL = '.partial-'
const movingFile = (paths) => join(paths.copies, 'moving.json')

export const wantsTest = (paths) => readJson(paths.testFile)?.test === true
/** @param {{ restore?: boolean }} [options] `restore`: the next test version gets the data that the last one left */
export const setWantsTest = (paths, test, { restore = false } = {}) => writeJson(paths.testFile, { test, ...restore && { restore } })

/** @typedef {{ name: string, kind: 'before' | 'test', id: string, time: number }} Copy */
/** @returns {Copy[]} the newest first */
function copiesIn(paths) {
  if (!existsSync(paths.copies)) return []
  return readdirSync(paths.copies).flatMap((name) => {
    const { kind, id, time } = readJson(join(paths.copies, name, MARKER)) ?? {}
    return !name.startsWith('.') && [BEFORE, TEST].includes(kind) && partsOf(id) && existsSync(join(paths.copies, name, HOME)) ? [{ name, kind, id, time }] : []
  }).sort((a, b) => b.time - a.time)
}

/** Whether a kernel can read what another has written. */
function canRead(id, data, copies) {
  if (isTest(id)) return hasSameOrHigherNumbers(id, data)
  if (!isTest(data)) return isAsNew(id, data)
  // The release that the user had before is older than the test version, also where nobody has raised the number yet.
  const release = copies.find((copy) => copy.kind === BEFORE && !isTest(copy.id))
  return hasSameOrHigherNumbers(id, data) && (!release || isNewer(id, release.id))
}
const copyFor = (id, copies) => (isTest(id) ? undefined : copies.find((copy) => copy.kind === BEFORE && canRead(id, copy.id, copies)))

/**
 * What a kernel would find if it started now.
 * @returns {{ kind: 'current' } | { kind: 'copy', copy: Copy } | undefined} undefined: nothing here that it can read
 */
export function dataFor(paths, id) {
  const data = dataRuntime(paths)
  const copies = copiesIn(paths)
  if (!data || canRead(id, data, copies)) return { kind: 'current' }
  const copy = copyFor(id, copies)
  return copy && { kind: 'copy', copy }
}
/** What a test version left here, when a release runs: the newest. */
export const dataOfTest = (paths) => copiesIn(paths).find(({ kind }) => kind === TEST)

/** Copies a folder as it is. Where the disk can share the bytes of two files, it takes no space. A link stays the same link; sockets are left out. */
async function copyFolder(from, to) {
  await mkdir(to, { recursive: true, mode: 0o700 })
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const [source, target] = [join(from, entry.name), join(to, entry.name)]
    if (entry.isDirectory()) await copyFolder(source, target)
    // Windows lets users make no other kind of link to a folder.
    else if (entry.isSymbolicLink()) symlinkSync(readlinkSync(source), target, 'junction')
    else if (entry.isFile()) {
      await copyFile(source, target, constants.COPYFILE_FICLONE)
      const { atime, mtime } = await lstat(source)
      await utimes(target, atime, mtime)
    }
  }
}
/** What a copy of the user's data needs, in bytes. */
export async function sizeOfData(paths) {
  const sizeOf = async (folder) => {
    let bytes = 0
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) bytes += await sizeOf(path)
      else if (entry.isFile()) bytes += (await lstat(path)).size
    }
    return bytes
  }
  return existsSync(paths.dshHome) ? sizeOf(paths.dshHome) : 0
}

/** Keeps the data as it is now, in place of an earlier copy from the same kernel. */
async function copyData(paths, id) {
  for (const name of existsSync(paths.copies) ? readdirSync(paths.copies) : []) if (name.startsWith(PARTIAL)) await rm(join(paths.copies, name), { recursive: true, force: true, maxRetries: 3 })
  const old = copiesIn(paths).filter((copy) => copy.kind === BEFORE && copy.id === id)
  const time = Date.now()
  const partial = join(paths.copies, `${PARTIAL}${time}`)
  try {
    await copyFolder(paths.dshHome, join(partial, HOME))
    writeJson(join(partial, MARKER), { kind: BEFORE, id, time })
    renameWithRetry(partial, join(paths.copies, `${BEFORE}-${time}`))
  } catch (error) {
    await rm(partial, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    throw error
  }
  for (const { name } of old) await rm(join(paths.copies, name), { recursive: true, force: true, maxRetries: 3 })
}

/** Puts a copy in the place of the data, which becomes a copy itself. Each step can be the last one: the next start goes on from there. */
function exchange(paths, copy, kind) {
  const time = Date.now()
  writeJson(movingFile(paths), { out: { name: `${kind}-${time}`, kind, id: dataRuntime(paths), time }, in: { name: copy.name, id: copy.id } })
  finishExchange(paths)
}
function finishExchange(paths) {
  const moving = readJson(movingFile(paths))
  if (!moving) return
  const { name, ...marker } = moving.out
  const out = join(paths.copies, name)
  const back = join(paths.copies, moving.in.name)
  if (!existsSync(join(out, HOME)) && existsSync(paths.dshHome)) {
    mkdirSync(out, { recursive: true, mode: 0o700 })
    writeJson(join(out, MARKER), marker)
    renameWithRetry(paths.dshHome, join(out, HOME))
  }
  if (existsSync(join(back, HOME))) renameWithRetry(join(back, HOME), paths.dshHome)
  setDataRuntime(paths, moving.in.id)
  rmSync(back, { recursive: true, force: true })
  rmSync(movingFile(paths))
}

/** Call it before a kernel starts, while nothing uses the data. Afterwards the data is something that this kernel can read, and a way back is kept. */
export async function prepareData(paths, id) {
  finishExchange(paths)
  const data = dataRuntime(paths)
  if (!data || !existsSync(paths.dshHome)) return
  if (isTest(id)) {
    const left = readJson(paths.testFile)?.restore && !isTest(data) ? dataOfTest(paths) : undefined
    if (left && hasSameOrHigherNumbers(id, left.id)) exchange(paths, left, BEFORE)
    // A test version with a higher number than the one before it is a new step, and a release may come in between.
    else if (!isTest(data) || !hasSameOrHigherNumbers(data, id)) await copyData(paths, data)
    return
  }
  const found = dataFor(paths, id)
  if (!found) throw new Error('This version cannot read the data that is here.')
  if (found.kind === 'copy') exchange(paths, found.copy, TEST)
}

/** Once a release runs, what was kept for the way back to it is not needed any more. */
export async function forgetWayBack(paths, id) {
  if (isTest(id)) return
  for (const { kind, name } of copiesIn(paths)) if (kind === BEFORE) await rm(join(paths.copies, name), { recursive: true, force: true, maxRetries: 3 })
}
