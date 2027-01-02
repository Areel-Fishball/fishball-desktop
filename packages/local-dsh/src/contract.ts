/** What the page and the first-run guide of fishball-core read. docs/LOCAL-DSH.md describes it; the guide has no import of this. */

export const ROUTE = '/api/fishball-local-dsh'
export const ACTIONS = ['install', 'start', 'stop', 'restart', 'move', 'remove', 'open'] as const
export type Action = (typeof ACTIONS)[number]

/** What is done just now while `state` is `working`, in this order. */
export const STEPS = ['prepare', 'start', 'pair', 'connect'] as const
export type Step = (typeof STEPS)[number]

/**
 * Why it does not run: too little space, its port is taken, it did not start, it ended by itself, Fishball cannot connect to it, its token
 * is switched off on its own page, or its files could not be removed. `save`: it is off as asked, but will start with Fishball again.
 */
export type Problem = 'disk' | 'port' | 'start' | 'ended' | 'connect' | 'token' | 'remove' | 'save'

/** Whether its default model can be used: `none`, or the one that came from Fishball needs a `login`, which is not copied. */
export type Model = 'ok' | 'none' | 'login'

/** One model as DSH names it. An external agent is one too, with or without a model of its own. */
export interface Choice { provider: string, model: string }
/** GET: what can be the default model. POST with a `Choice`: makes it the default one. */
export const MODELS_ROUTE = `${ROUTE}/models`
export interface Models {
  chosen?: Choice
  /** `group`: the provider's name. External agents have none. */
  options: (Choice & { name: string, group?: string })[]
}

export interface Status {
  state: 'absent' | 'working' | 'running' | 'stopping' | 'stopped' | 'failed'
  step?: Step
  problem?: Problem
  /** The connected DSH in Fishball's list that this one is. */
  targetId?: string
  model?: Model
  /** The plugins of Fishball's DSH are being installed there. It can be used meanwhile. */
  copying?: true
  /** Plugins of Fishball's DSH that could not be installed there. */
  missing?: string[]
  /** It is `failed`, but its process is there: its page can be opened, and it can be turned off. */
  isUp?: true
}
