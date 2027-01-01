/** What the app remembers about its kernels between two starts, in `runtimes/current.json`. What the fields mean is at the head of runtimes.mjs. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { renameWithRetry } from './platform.mjs'
import { partsOf } from './versions.mjs'

export function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined }
}
/** Replaces the file in one step. */
export function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flush: true })
  renameWithRetry(`${file}.tmp`, file)
}

/** @returns {{ current?: string, ready: boolean, data?: string }} */
export function readCurrent(paths) {
  const state = readJson(paths.currentFile)
  const id = (value) => (partsOf(value) ? value : undefined)
  return { current: id(state?.current), ready: state?.ready === true, data: id(state?.data) }
}

/** The kernel that starts next time. */
export const setCurrent = (paths, id) => writeJson(paths.currentFile, { current: id, ready: false, data: readCurrent(paths).data })
export const nextRuntime = (paths) => readCurrent(paths).current
/** The kernel that last had the user's data. An older one may not be able to read it. */
export const dataRuntime = (paths) => readCurrent(paths).data

/** The data is another one now, see test-version.mjs. */
export const setDataRuntime = (paths, id) => writeJson(paths.currentFile, { ...readCurrent(paths), data: id })
/** The kernel that runs is also the one to start next, whatever has been downloaded since. */
export function keepCurrent(paths, id) { const state = readCurrent(paths); if (state.current !== id) writeJson(paths.currentFile, { ...state, current: id, ready: false }) }

/** This kernel is about to start. Written only when it is news, so that a full disk keeps no kernel from its own data. */
export function useKernel(paths, { id }) {
  const { current, ready, data } = readCurrent(paths)
  if (current !== id || data !== id) writeJson(paths.currentFile, { current: id, ready: ready && current === id, data: id })
}
export const isReady = (paths) => readCurrent(paths).ready
export const markReady = (paths) => writeJson(paths.currentFile, { ...readCurrent(paths), ready: true })
