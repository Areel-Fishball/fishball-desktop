/**
 * What the local DSH copies of Fishball's models, once, when it is installed: the providers, the keys that they name and the default
 * model. From then on each of the two has its own. kernel/local-dsh-bridge.mjs writes the copy, into the local DSH's own settings.
 */
import type { Context } from '@deepseek-ai/cordis'
import { credentialKeyScope, credentialRef, isCredentialRefName } from '@deepseek-ai/dsh-credentials'

const PROVIDERS = 'llm-pi-ai'
const DEFAULT_MODEL = 'agent-default-model'

export interface Models {
  providers: Record<string, unknown>
  /** The default model's settings, whatever they say. */
  chosen: object | undefined
  refs: Record<string, string>
  records: Record<string, unknown>
  /** Providers that Fishball is signed in to with an account. */
  logins: string[]
}

interface Section { providers?: Record<string, unknown> }

/** Every environment name that a provider's settings point to. */
function referencesIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(referencesIn)
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, item]) => (key === 'apiKeyEnv' && typeof item === 'string' && isCredentialRefName(item) ? [item] : referencesIn(item)))
}

export async function readModels(ctx: Context): Promise<Models> {
  const forms = ctx.settings.describe()
  const formOf = (id: string) => forms.find(({ ns }) => ns === id) as { value?: Section, base?: Section, user?: Section } | undefined
  const { value, base, user } = formOf(PROVIDERS) ?? {}
  // As the user has written them. `value` also has every default of this DSH, which would then never change there.
  const providers = Object.fromEntries(Object.entries(value?.providers ?? {}).map(([id, whole]) => [id, base?.providers?.[id] === undefined && user?.providers?.[id] || whole]))
  const refs: Record<string, string> = {}
  for (const ref of referencesIn(providers)) {
    const value = (await ctx.credentials.resolve(credentialRef(ref)))?.value
    // What comes from the environment is there as well.
    if (value !== undefined && value !== process.env[ref]) refs[ref] = value
  }
  const records: Record<string, unknown> = {}
  const logins: string[] = []
  for (const { key, kind } of await ctx.credentials.listRecords()) {
    const provider = key.slice(PROVIDERS.length + 1)
    if (credentialKeyScope(key) !== PROVIDERS || !Object.hasOwn(providers, provider)) continue
    // A login is renewed by whoever uses it, and two that renew the same one lock each other out.
    if (kind === 'api-key') records[key] = await ctx.credentials.readRecord(key)
    else logins.push(provider)
  }
  return { providers, chosen: formOf(DEFAULT_MODEL)?.value, refs, records, logins }
}
