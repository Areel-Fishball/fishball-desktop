# Fishball Desktop

鱼丸的独立桌面应用，支持 Windows、Linux 和 Mac。[English](README.md)

鱼丸帮你把很多 AI 会话管起来，省下你自己的精力。它基于 [DeepSeek Harness (DSH)](https://www.npmjs.com/package/@deepseek-ai/dsh) 和 [Fishball](https://github.com/Areel-Fishball/dsh-fishball)，
可以用任何模型提供商，还能只读地查看这台电脑上编程智能体的会话（Claude Code、Codex、DSH 和 Antigravity）。

## 下载

在本仓库的 [Releases](../../releases) 页面。

| 系统 | 文件 | 状态 |
|---|---|---|
| Windows 10 和 11，64 位 | `Fishball-Desktop-<版本>-test-setup.exe` | 测试版，未签名 |
| Ubuntu 24.04 及同类系统，64 位 | `Fishball-Desktop-<版本>-amd64.deb` | |
| Apple 芯片的 Mac | `Fishball-Desktop-<版本>-mac-arm64.dmg` | 已签名，经苹果公证 |

**测试情况：** 目前只在 macOS 上由人实际用过。Windows 和 Linux 版只通过了自动测试。

第一次打开时，应用会从 npm 下载鱼丸本体，大约 200 MB，需要几分钟和大约 1.4 GB 空闲空间。之后没有网络也能打开。

### Windows 会对测试版发出警告

测试版还没有签名，Windows 不认识它的发布者。请只从本仓库下载，然后：

1. Edge 可能提示这个文件不常下载。在下载列表里点它旁边的 **…**，选 **保留**，再选 **仍然保留**。
2. 打开文件。如果出现蓝色窗口“Windows 已保护你的电脑”，点 **更多信息**，再点 **仍要运行**。

如果开着 **智能应用控制**（Windows 安全中心 > 应用和浏览器控制），Windows 11 会拦下这个版本，而且不能单独放行一个应用。
请不要为了它关掉这项保护：这样的电脑暂时还不能用这个应用。

### Mac

打开文件，把 Fishball Desktop 拖到“应用程序”（Applications），再从那里打开。

### Linux

```bash
sudo apt install ./Fishball-Desktop-<版本>-amd64.deb
```

### 卸载

Windows：设置 > 应用 > 安装的应用。Linux：`sudo apt remove fishball-desktop`。Mac：把应用移到废纸篓。你的对话和设置会留下，位置是：

- Windows：`%LOCALAPPDATA%\fishball-desktop`
- Linux：`~/.local/share/fishball-desktop`
- Mac：`~/Library/Application Support/fishball-desktop`

想一起删掉，就删除这个文件夹。

## 测试版

用来提前试下一个版本。在「设置 > 通用设置」或菜单「Fishball」里打开**开发者选项**，等提示准备好后重启。关掉就换回正式版。

- 数据会跟着走，app 会先留一份备份。如果换回的正式版比测试版旧，数据会恢复到开启之前，测试版里的数据会留着，下次开启时可以接着用。
- 新的测试版和平时的更新一样自动下载。窗口标题和图标旁的标签会标明正在运行测试版。
- 测试版启动不了时，提示里有「换回正式版」。
- 偶尔需要更新的 app，可以下载 [app 的测试版](../../releases/tag/staging-build)，有 Linux 和 Windows 版，都没有签名。

测试版由 `staging` 分支生成，可能有问题。

## 自己构建

命令见 [英文说明](README.md#build-it)。

## 代码签名政策

谁来签名、签什么、应用会把什么发给别人：[CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md)。

## 鱼丸全家

全部仓库都在 [github.com/Areel-Fishball](https://github.com/Areel-Fishball)。

| 仓库 | 是什么 | 适合谁 |
| --- | --- | --- |
| [fishball-desktop](https://github.com/Areel-Fishball/fishball-desktop) | 鱼丸（Fishball）的桌面应用，支持 Windows、Linux 和 Mac | 想用鱼丸，还没有装 DSH |
| [dsh-fishball](https://github.com/Areel-Fishball/dsh-fishball) | 鱼丸的 DeepSeek Harness (DSH) 插件 | 已经在用 DSH |
| [dsh-agent-connector](https://github.com/Areel-Fishball/dsh-agent-connector) | DSH 插件，让别的 agent 和你的手机通过 MCP 管理 DSH 的会话 | 想从外面操控一台 DSH，用不用鱼丸都行 |

## 许可证

[MIT](LICENSE)。应用自带的 Electron、Chromium、npm、pnpm 和它下载的部分各有自己的许可证，都随应用提供。
