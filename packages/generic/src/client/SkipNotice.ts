import { useEffect } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

/** Completes its onboarding step at once. Nothing is stored, so DSH's own notice returns without this plugin. */
export function SkipNotice({ complete }: PropsRuntime<'settings.onboarding'>): null {
  useEffect(complete, [complete])
  return null
}
