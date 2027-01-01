/** Starts the kernel on this computer, and once more without the user's plugins when an update cannot be opened. No Electron API here. */
import { chooseKernel, isReady, markReady, useKernel } from './runtimes.mjs'
import { prepareData } from './test-version.mjs'

/**
 * After a download, until the kernel has been opened with all plugins, a start that fails is tried again without the user's plugins.
 * If that fails too, Fishball stays closed. No older kernel takes over, as it may not be able to read the data any more.
 * @param {object} options
 * @param {string} options.build this build of the app
 * @param {(kernel: import('./runtimes.mjs').Kernel, options: { withoutPlugins: boolean }) => Promise<any>} options.start starts a host, see host.mjs
 * @param {(url: string) => Promise<void>} options.open resolves once the page has loaded
 * @param {() => boolean} options.hasPlugins whether the user has any
 * @param {() => boolean} options.isQuitting
 * @returns {Promise<{ kernel: import('./runtimes.mjs').Kernel, host: any, withoutPlugins: boolean }>}
 */
export async function startKernel({ paths, build, start, open, hasPlugins, isQuitting, log = console.error }) {
  const kernel = chooseKernel(paths, build)
  if (!kernel) throw new Error('There is no Fishball on this computer that works with this app.')
  await prepareData(paths, kernel.id)
  // Before the host runs, as it can change the data and then fail.
  useKernel(paths, kernel)
  const isNew = !isReady(paths)

  async function attempt(withoutPlugins) {
    let host
    try {
      host = await start(kernel, { withoutPlugins })
      const url = await host.ready
      if (isNew) await host.works()
      await Promise.race([open(url), host.exited.then((how) => { throw new Error(`The Fishball host ${how} before its page was ready.`) })])
      // Then `open` ended early and says nothing about the page.
      if (isQuitting()) throw new Error('Fishball was quit before its page was ready.')
      return { kernel, host, withoutPlugins }
    } catch (error) {
      await host?.stop()
      throw error
    }
  }

  try {
    const result = await attempt(false)
    try { if (isNew) markReady(paths) } catch (error) { log(`the start of ${kernel.id} could not be written down: ${error.message}`) }
    return result
  } catch (error) {
    if (isQuitting() || !isNew || !hasPlugins()) throw error
    log(`${kernel.id} did not start: ${error.message} It is started again without the user's plugins.`)
    return attempt(true)
  }
}
