/** Puts the installer for Windows, a kernel with its fishball-core and test/platform/hand-test.mjs into `dist/fishball-windows-test`. Needs `package:kernel` and `package:windows`. */
import { build } from 'esbuild'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { downloadFile } from './lib/app.mjs'
import { ROOT } from './lib/dsh.mjs'
import { packedPair, writePackages } from './lib/kernel-registry.mjs'

const target = join(ROOT, 'dist/fishball-windows-test')
// Two folders down, as the registry keeps what it gets from npm two folders above itself.
const inner = join(target, 'files/kernel')
rmSync(target, { recursive: true, force: true })
mkdirSync(inner, { recursive: true })
copyFileSync(downloadFile('test-setup.exe'), join(target, '1-setup.exe'))
writePackages(inner, packedPair())
await build({ entryPoints: [join(ROOT, 'test/platform/hand-test.mjs')], outfile: join(inner, 'hand-test.mjs'), bundle: true, platform: 'node', target: 'node24', format: 'esm', logLevel: 'warning',
  banner: { js: `import { createRequire as fishballRequire } from 'node:module'; const require = fishballRequire(import.meta.url);` } })
const lines = (...all) => all.join('\r\n') + '\r\n'
writeFileSync(join(target, '2-start.cmd'), lines('@echo off', 'chcp 65001 >nul', 'setlocal', 'set ELECTRON_RUN_AS_NODE=1',
  '"%LOCALAPPDATA%\\Programs\\fishball-desktop\\fishball-desktop.exe" "%~dp0files\\kernel\\hand-test.mjs"'))
writeFileSync(join(target, '步骤.txt'), '\ufeff' + lines(
  '在 Windows 11 上试 Fishball Desktop 测试版。请先把整个压缩包解压，不要直接在压缩包里打开。', '',
  '0. 以前装过旧的测试版（名字是 fishball-desktop）的话，先在 设置 > 应用 > 安装的应用 里把它卸载。对话和设置会留着。没装过就跳过。',
  '1. 双击 1-setup.exe。出现“Windows 已保护你的电脑”就点“更多信息”，再点“仍要运行”。装完时去掉“运行”的勾，再点完成。',
  '   如果没有“仍要运行”，直接被拦下，就停在这里，记下窗口上的字。',
  '2. 双击 2-start.cmd。会出现一个黑色小窗口和 Fishball Desktop 的窗口。第一次要下载约 200 MB。',
  '3. 下载完会出现引导，一共三步。先添加供应商，在“默认模型”里选一个模型；再到“本地 DSH”那里点“安装”，等它显示“已接入”；',
  '   最后一页输入一个小任务，例如“在项目里写一个 hello.txt”，看它能不能做完。',
  '4. 关掉鱼丸，从开始菜单再打开一次 Fishball Desktop，应该几秒就开。',
  '5. 把 result.txt 发给我，再告诉我哪里不对劲。',
  '6. 不想留着，就在 设置 > 应用 > 安装的应用 里卸载。'))
console.log(target)
