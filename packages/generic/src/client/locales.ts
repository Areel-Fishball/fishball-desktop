/** Texts of the developer options. What the switch leads to comes from the app, in the page's language. */
export const NS = 'fishball-developer-options'

export const en = {
  'title': 'Developer Options',
  'detail': 'Install test versions from GitHub',
  'restart': 'Restart',
  'app': 'Open Download Page',
  'badge': 'Test',
}
export type LocaleKey = keyof typeof en

export const zh: Record<LocaleKey, string> = {
  'title': '开发者选项',
  'detail': '从 GitHub 安装测试版',
  'restart': '重启',
  'app': '打开下载页',
  'badge': '测试版',
}
