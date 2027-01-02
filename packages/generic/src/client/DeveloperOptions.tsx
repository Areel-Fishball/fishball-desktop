import { useSyncExternalStore } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { LOOK } from './look.ts'
import type { LocaleKey } from './locales.ts'
import type { TestVersion } from './test-version.ts'

/** The row in Settings > General > Updates: whether the app takes test versions, and what has become of it. */
export function createDeveloperOptions(testVersion: TestVersion) {
  return function DeveloperOptions({ t }: { t: (key: LocaleKey) => string }) {
    const state = useSyncExternalStore(testVersion.subscribe, testVersion.getSnapshot)
    if (!state) return null
    const { step } = state
    return (
      <div className={LOOK.row} role="group" aria-label={t('title')} data-fishball-test-version={state.isTest ? 'runs' : state.isOn ? 'on' : 'off'}>
        <div className={LOOK.rowText}>
          <div className={LOOK.rowName}>{t('title')}</div>
          <div className={LOOK.rowDetail}>{t('detail')}</div>
          {[state, state.app].map((part) => part && (
            <div key={part === state ? 'fishball' : 'app'} className={LOOK.rowDetail} role="status">{[part.version, part.text].filter(Boolean).join(' · ')}</div>
          ))}
        </div>
        {step && <Button variant="primary" size="sm" onClick={() => testVersion.act(step.action)}>{step.label}</Button>}
        <Switch checked={state.isOn} onChange={(isOn) => testVersion.act(isOn ? 'on' : 'off')} label={t('detail')} />
      </div>
    )
  }
}
