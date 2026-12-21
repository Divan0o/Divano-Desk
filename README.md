# Sine · Mac 原生 AI 工作台

打开 Sine，在同一段对话里切换 Codex、Antigravity 和第三方 API 模型。消息、追问、工具审批和最终回复都留在原处。你可以为每位助手固定任务边界，选择交接材料，再决定接续原会话或在原窗口新开。

**0.12.0** 面向 Apple 芯片和 macOS 14 及以上版本。SwiftUI 与 AppKit 负责窗口、消息和输入框。底层复用 [T3 Code](https://github.com/pingdotgg/t3code/tree/ec823bd68b3a145b954ba5cdf039792a7283e35c) 的会话、模型适配和工具执行。安装包不依赖网页聊天界面。使用订阅需要对应的官方命令行工具和账号。

[使用说明](./使用说明.md) · [原生客户端](./divano/macos) · [共享会话逻辑](./apps/web/src/divano) · [来源声明](./apps/web/public/divano-credits/NOTICE.txt)

## 从第一段对话开始

1. 按 **⌘N**，在输入框选择模型、思考强度和工作目录。普通消息按一次回车，换行按 **⇧↩**。切回原模型可接续原来的上下文。
2. 点模型旁的 **上下文** 查看上次用量或 API 带入轮数。可以固定限制、选取原话和精简回执，放入草稿后再发送。[查看一次交接](./使用说明.md#上下文与交接)。
3. 点 **＋ → 内置安装检查**。首次核对范围后可选「始终允许此检查」。在「设置 → 项目授权」撤销。工具请求按服务商实际提供的范围确认，系统权限另行管理。
4. 点 **＋ → 选择多人或分开写**，手选接收人，核对整单再发送。可以保存同账号的不同助手和团队。主持只在你要求时拆分或汇总，互评由你指定双方。
5. 在支持的连接上点 **＋ → 持续目标**，指定一位助手和验收标准。点 **核对进度** 查看每位成员的结果、文件和命令回执。断线重开会核对原任务，继续或补做由你确认。详见[持续目标和任务恢复](./使用说明.md#持续目标和任务恢复)。

| 入口             | 用法                                                                         |
| ---------------- | ---------------------------------------------------------------------------- |
| 左下角的两个图标 | 绿色内圈表示周剩余，蓝色外圈表示 5 小时剩余。点开看数字、重置时间与读取开关  |
| 设置 → 我的助手  | 固定波形和颜色，配置模型、职责、思考强度与独立记忆。换模型先核对             |
| 设置 → 模型连接  | 登录官方工具，或选择 API 预设与自定义地址。密钥保存在 Mac 钥匙串             |
| 设置 → 七天归档  | 先预览，再授权向本地知识库新增笔记。写入回读成功后移到「已归档」，可随时恢复 |
| ⇧⌘K · ⇧⌘F        | 搜索本机 Markdown 笔记，或由本人确认将临时资料填入目标输入框                 |
| ⇧⌘C · ⌥⌘.        | 查看电脑操作与权限，随时接管。读取和截图可能把窗口内容发给对应模型服务商     |
| ⇧⌘U              | 体检、离线验证及上一版回退入口                                               |

升级会保留原应用标识、连接与旧数据。0.12.0 和 0.11.1 共用本地对话索引。0.11.1 不会附上固定边界。回退前请处理未决任务并核对目标状态。详细范围见[记录与迁移](./使用说明.md#记录与迁移)。

## 本机构建

源码不含账号、聊天数据库、模型工具、已签名应用或回退包。需要带 macOS 27.3 SDK 的 Xcode 命令行工具、Node.js 和 pnpm。开发使用官方 Apple 芯片版 Node.js 26.14.0 和 pnpm 12.26.0，打包会复制 Node 运行时及许可。

在独立源码目录执行以下命令。构建旧客户端用于兼容性回归，打包只带入静态标识、许可与共享会话逻辑。打包目标是尚不存在的新路径。若要让本机更新沿用同一签名身份，请先按[签名说明](./使用说明.md#本机签名)选择证书。

```zsh
pnpm install --frozen-lockfile
node --test divano/team.test.mjs divano/native-*.test.mjs
(cd apps/server && pnpm run build:bundle)
(cd apps/web && T3CODE_WEB_SOURCEMAP=false NODE_OPTIONS=--max-old-space-size=7400 pnpm exec vp build)
./divano/macos/package.zsh "$HOME/Downloads/Sine.app"
```

Sine 沿用原工作台的应用标识和数据目录。升级和回退都使用原安装位置和已验证的版本切换工具，避免同时安装两份应用。

按[本机维护说明](./使用说明.md#本机维护)准备开发工具和隔离回放。应用仅监听本机回环地址。维护 MCP 提供 `desk_inspect` 和 `desk_verify`。知识库 MCP 提供 `desk_kb_search` 和 `desk_kb_read`，只应接入信任的客户端。用户按次批准安装，回退需要保留上一版应用和恢复工具。

仓库保留 [MIT 许可](./LICENSE)、[上游品牌条款](./TRADEMARK.md) 和 [OpenMausBot 点名解析的 Apache-2.0 许可](./apps/web/public/divano-credits/LICENSE.txt)。

---

<details>
<summary>查看上游 T3 Code 原始说明与下载链接（适用于上游产品）</summary>

<p align="center">
  <a href="https://t3.codes">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="T3 Code logo" />
  </a>
</p>

<h1 align="center">T3 Code</h1>

<p align="center">The open-source control plane for coding agents.</p>

<p align="center">
  <a href="https://t3.codes/download"><strong>Download</strong></a> ·
  <a href="https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824">iOS</a> ·
  <a href="https://play.google.com/store/apps/details?id=com.t3tools.t3code">Android</a> ·
  <a href="https://app.t3.codes">Web</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://discord.gg/jn4EGJjrvv">Discord</a>
</p>

<p align="center">
  <a href="https://t3.codes">
    <img src="./.github/readme/hero.webp" width="100%" alt="T3 Code on desktop with a finished Claude thread, next to the phone app asking to approve a command from Codex" />
  </a>
</p>

T3 Code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, T3 Code can control it.

## What you get

- **Your subscriptions.** T3 Code does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop, web, and phone.** One server, and every client shows the same threads. There are apps for iOS and Android.
- **Remote ready.** Run agents on any machine. Connect over your local network, Tailscale, or [T3 Connect](./docs/user/remote-access.md).
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Fast.** Performance is a feature here. We measure it, and we treat a dropped frame as a bug.
- **Open.** Source code is MIT licensed. If you don't like something, fork it under your own branding (see [Trademarks and forks](#trademarks-and-forks)).

## Install

### Desktop app

[Download T3 Code](https://t3.codes/download) for macOS, Windows, or Linux. You can also use a package manager:

| Platform       | Command                                                              |
| -------------- | -------------------------------------------------------------------- |
| macOS          | `brew install --cask t3-code`                                        |
| Windows        | `winget install T3Tools.T3Code` or `scoop install extras/t3code`     |
| Arch Linux     | `yay -S t3code-bin`                                                  |
| Nix            | `nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code`         |
| Debian, Ubuntu | `.deb` from [Releases](https://github.com/pingdotgg/t3code/releases) |

If you haven't added the Extras bucket, run `scoop bucket add extras` before installing with Scoop.

### Command line

This installs the `t3` command. Run `t3` to start the server and open the web app.

```bash
curl -fsSL https://t3.codes/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://t3.codes/install.ps1 | iex
```

To try it once without an install, run `npx t3@latest`.

### Phone

Get the app from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code). Then follow [remote access](./docs/user/remote-access.md) to connect it to your computer.

### Sign in to an agent

T3 Code needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent. [Install T3 Code](./docs/user/install.md) covers nightly builds, AppImage, WSL, and NixOS.

## "Wait, what are you selling me?"

Nothing. We built T3 Code because we wanted the best possible development experience with agents. We were inspired by existing solutions like the Codex desktop app, Conductor, Claude Desktop and Cursor Glass, but none met our bar.

We wanted something performant, remote-ready, and truly open. If we ever go the wrong direction, we want you to have everything you need to fork the source code and build the tool that you want, under your own name and branding.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.

</details>
