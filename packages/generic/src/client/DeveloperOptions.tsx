import { useSyncExternalStore } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LocaleKey } from './locales.ts'
import type { TestVersion } from './test-version.ts'

/** As DSH draws its own rows on this page, whose classes are not for others. */
const STYLE = {
  row: { display: 'flex', alignItems: 'center', gap: 8, padding: '16px 0', borderBottom: '.5px solid var(--dsw-alias-border-l2)' },
  text: { display: 'flex', flexDirection: 'column', flex: 1, gap: 4, minWidth: 0, paddingRight: 16 },
  title: { color: 'var(--dsw-alias-label-primary)', fontSize: 14, lineHeight: '22px' },
  detail: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere' },
} as const

/** The row in Settings > General > Updates: whether the app takes test versions, and what has become of it. */
export function createDeveloperOptions(testVersion: TestVersion) {
  return function DeveloperOptions({ t }: { t: (key: LocaleKey) => string }) {
    const state = useSyncExternalStore(testVersion.subscribe, testVersion.getSnapshot)
    if (!state) return null
    return (
      <div style={STYLE.row} role="group" aria-label={t('title')} data-fishball-test-version={state.isTest ? 'runs' : state.isOn ? 'on' : 'off'}>
        <div style={STYLE.text}>
          <div style={STYLE.title}>{t('title')}</div>
          <div style={STYLE.detail}>{t('detail')}</div>
          <div style={STYLE.detail}>{state.version}</div>
          {state.text && <div style={STYLE.detail} role="status">{state.text}</div>}
        </div>
        {state.canGetApp && <Button variant="outline" size="sm" onClick={() => testVersion.act('app')}>{t('app')}</Button>}
        {state.canRestart && <Button variant="primary" size="sm" onClick={() => testVersion.act('restart')}>{t('restart')}</Button>}
        <Switch checked={state.isOn} onChange={(isOn) => testVersion.act(isOn ? 'on' : 'off')} label={t('detail')} />
      </div>
    )
  }
}
