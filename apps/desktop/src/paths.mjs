/** Where the app keeps its data. Shared by the Electron main process and the DSH host process. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { supportFolder } from './platform.mjs'

/** What people see. The Mac also names the app and its program so. */
export const PRODUCT_NAME = 'Fishball Desktop'
/** For folders, and for programs and packages on Linux and Windows. Without a space, as DSH keeps its packages and sessions below it. */
export const APP_NAME = 'fishball-desktop'
/** How the name was written before. Existing data may be in a folder of this name. */
const OLD_NAME = 'Fishball-desktop'
export const PROFILE = 'fishball'

/**
 * On a case-sensitive volume the old and the new name are two folders. Data under the old name stays in use there, and
 * is not moved: DSH stores absolute paths. On any other volume both names reach the same folder.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {(path: string) => boolean} [exists]
 * @param {NodeJS.Platform} [platform]
 */
export function appPaths(env = process.env, exists = existsSync, platform = process.platform) {
  const support = supportFolder(env, platform)
  // Looks for DSH's data, as Electron can create the outer folder by itself.
  const hasData = (name) => exists(join(support, name, 'dsh'))
  const root = join(support, !hasData(APP_NAME) && hasData(OLD_NAME) ? OLD_NAME : APP_NAME)
  return {
    root,
    dshHome: join(root, 'dsh'),
    userData: join(root, 'electron'),
    logs: join(root, 'logs'),
    hostLog: join(root, 'logs', 'host.log'),
    portFile: join(root, 'port'),
    backgroundFile: join(root, 'background.json'),
    updateLog: join(root, 'logs', 'update.log'),
    /** Packages that were downloaded, so that the next kernel only needs what has changed. */
    downloads: join(root, 'downloads'),
    // See runtimes.mjs.
    runtimes: join(root, 'runtimes'),
    currentFile: join(root, 'runtimes', 'current.json'),
    noticedFile: join(root, 'runtimes', 'noticed.json'),
    /** The user wants the kernel downloaded again at the next start. */
    againFile: join(root, 'runtimes', 'again'),
    failedFile: join(root, 'runtimes', 'failed.json'),
    /** A newer app, until it is installed. See app-update.mjs. */
    appDownloads: join(root, 'app-update'),
    // See test-version.mjs.
    testFile: join(root, 'test-version.json'),
    copies: join(root, 'data-copies'),
  }
}
