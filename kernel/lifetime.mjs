/** How long a DSH process of ours lives: not longer than the one that started it. */

/** What a parent sends in place of SIGTERM, which Windows does not have. */
export const STOP = 'fishball-stop'

/**
 * Ends this process when its IPC channel closes, which it does even when the parent crashed, or when the parent asks for it.
 * On Windows DSH's own handler of SIGTERM is called. Before DSH is loaded there is none, and nothing to save.
 */
export function endWithParent() {
  const stop = () => {
    if (process.platform !== 'win32') process.kill(process.pid, 'SIGTERM')
    else if (!process.emit('SIGTERM')) process.exit(0)
  }
  process.on('disconnect', stop)
  process.on('message', (message) => { if (message === STOP) stop() })
}
