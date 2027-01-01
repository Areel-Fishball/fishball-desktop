/** What the app says about test versions, see `testVersion` in docs/KERNEL.md. An app from before 1.6.0 does not have it, and a DSH that was started by hand is in no app. */
export interface TestVersionState {
  /** Whether the user wants test versions. */
  isOn: boolean
  /** Whether one runs. */
  isTest: boolean
  /** Fishball and its DSH, for people. */
  version: string
  /** What the last search for a newer one has led to, in the language of the page. */
  text?: string
  /** The same for the app itself. The first test builds of 1.6.0 did not say it. */
  app?: { version: string, text?: string }
  /** What the user can do now, if anything. */
  step?: { action: string, label: string }
}
/** `on`, `off`, or that of `step`. */
type Action = string
interface Bridge {
  state(action?: Action): Promise<TestVersionState | undefined>
  onChange(listener: () => void): () => void
}

export const bridge = (): Bridge | undefined => (globalThis as { fishballDesktop?: { testVersion?: Bridge } }).fishballDesktop?.testVersion

/** The state as it is now, for as many parts of the page as want it. The app takes one listener only. */
export function createTestVersion(app: Bridge) {
  let state: TestVersionState | undefined
  const listeners = new Set<() => void>()
  const read = async (action?: Action) => {
    const next = await app.state(action).catch(() => undefined)
    if (!next) return
    state = next
    for (const listener of listeners) listener()
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    act: (action: Action) => { void read(action) },
    start() { void read(); return app.onChange(() => { void read() }) },
  }
}
export type TestVersion = ReturnType<typeof createTestVersion>
