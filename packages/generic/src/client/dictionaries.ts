import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { PRODUCT, UPSTREAM, rebrand } from '../product.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'fishball-generic': never
  }
}

/** Texts that need more than the new name, by namespace, language and key. */
const REPLACEMENTS: Record<string, Record<string, Record<string, string>>> = {
  // DeepSeek account errors. The account is off, but an old chat can still hold one.
  chat: {
    en: {
      'message.failure.accountSignedOut': 'Stopped because the model provider was signed out.',
      'message.failure.accountSignInRequired': 'This model provider is not available. Choose another one in Settings > Models.',
    },
    zh: {
      'message.failure.accountSignedOut': '模型提供商已退出登录，任务已停止。',
      'message.failure.accountSignInRequired': '此模型提供商不可用。请在“设置 > 模型”中选择其他提供商。',
    },
  },
  // DeepSeek's slogan, in large type on the blank chat page.
  conversation: { zh: { 'hero.headline': `开始使用 ${PRODUCT}` } },
  // The guide is DSH's documentation, so its link says so.
  'settings.models': {
    en: { modelsGuide: `Model configuration guide (${UPSTREAM} docs)` },
    zh: { modelsGuide: `模型配置指南（${UPSTREAM} 文档）` },
  },
}

type Lookup = (ns: string, key: string, chain: readonly string[]) => string | undefined

/**
 * DSH has no way to override another plugin's text: a second registration for a namespace throws. All its text
 * goes through this one method, which returns the template before any value is filled in. So chat content that is
 * filled in, or drawn without a dictionary, is never touched.
 */
export function rebrandDictionaries(locale: LocaleRuntime): () => void {
  const target = locale as unknown as { lookup?: Lookup }
  const original = target.lookup
  if (typeof original === 'function') {
    target.lookup = function (ns, key, chain) {
      const replacement = REPLACEMENTS[ns]?.[chain[0]?.toLowerCase() ?? '']?.[key]
      if (replacement !== undefined) return replacement
      const text = original.call(this, ns, key, chain)
      return text === undefined ? undefined : rebrand(text)
    }
  } else {
    console.warn('fishball-generic: this DSH looks up text differently, so some DeepSeek wording stays')
  }
  // Ours is empty. Registering and removing one redraws everything that shows text.
  const unregister = locale.register('fishball-generic', { en: {}, zh: {} })
  return () => {
    // `lookup` lives on the prototype, so removing ours uncovers DSH's.
    if (typeof original === 'function') delete target.lookup
    unregister()
  }
}
