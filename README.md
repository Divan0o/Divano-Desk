# Sine · Mac 个人工作台

在一个窗口里和小弦、你保存的助手对话。输入框里可以切换 Codex、Antigravity 和你接入的 API 模型。进入多人协作后，由你分配任务和选择评审人。

基于 [T3 Code](https://github.com/pingdotgg/t3code/tree/ec823bd68b3a145b954ba5cdf039792a7283e35c) 开发的中文桌面版。**0.9.0** 面向 Apple 芯片和 macOS 14 及以上版本。首次运行需要本机的官方客户端和相应账号。

[使用说明](./使用说明.md) · [工作台源码](./apps/web/src/divano) · [Mac 客户端](./divano/macos) · [第三方许可](./apps/web/public/divano-credits/NOTICE.txt)

## 打开后怎么用

| 入口                | 用法                                                                           |
| ------------------- | ------------------------------------------------------------------------------ |
| ⌘N 新对话           | 点助手名字进入单聊，点波形定位任务。在输入框切换模型、思考强度或多人分工       |
| 我的助手            | 创建时选择圆形头像里的波形和颜色，保存后固定。可置顶常用助手                   |
| 对话 → 记忆         | 只保存你选的内容，按助手隔离。发送前可预览和取消，换模型重新确认               |
| 我的助手 → API 连接 | 选择服务商、协议和模型，在 Mac 窗口中设置密钥。第三方按各自规则计费            |
| 侧栏 → 剩余额度     | 查看官方客户端返回的剩余比例、周期和重置时间，按账号关闭或刷新                 |
| ⇧⌘C 电脑            | 查看操作者、应用和最近一步。点「我来接管」或在 Sine 按 ⌥⌘. 暂停全部操作        |
| ⇧⌘F 安全表单        | 直接填入自己选定的输入框。临时资料仅用一次，不经助手                           |
| 主持 · 我           | 默认自己分配。可随时切换主持和模型，点击「拆分任务」或「主持汇总」后核对并确认 |
| ⌘5 团队与流程       | 保存职责、成员、清单和验收标准。复用时重新选人、核对本轮目录                   |
| ⌘1 任务看板         | 查看状态和审批，进入原开发会话。⌘2 返回最近对话                                |
| ⇧⌘K 本地知识库      | 本机搜索和预览 Markdown 笔记，可单独配置只读 MCP                               |
| ⇧⌘U 应用体检与升级  | 运行检查、复制维护指令或找到上一版回退工具                                     |

在「我的助手」新建一位 Antigravity 验收助手，保存并加入对话。勾选 Antigravity、Codex 和验收助手，写三份任务，分别核对内容、模型和目录。确认后工作台才发出这一轮。若选用共用项目，请分开文件修改范围。

单聊中，各模型沿用各自的上下文，切回原模型可以继续。完整电脑操作适用于所有已获准调用电脑工具的助手，跨重启有效。开启前请关闭敏感页面，窗口文字和截图可能发送给模型服务商。详见[权限与撤销](./使用说明.md#电脑操作)。

主持只能提交建议。每次分配、转问、转交答复、评审和汇总都由用户发起。工作台不提供网页聊天跳转或后台派单。旧版记录可查看，旧主持内容不会进入新任务。工具执行仍由各客户端按审批模式处理。

## 本机构建

源码不含账号、聊天数据库、模型工具、已签名应用或回退包。需要带 macOS 27.3 SDK 的 Xcode 命令行工具、Node.js 和 pnpm。开发使用官方 Apple 芯片版 Node.js 26.14.0 和 pnpm 12.26.0，打包会复制 Node 运行时及许可。

在独立源码目录执行以下命令。打包目标是尚不存在的新路径。若要让本机更新沿用同一签名身份，请先按[签名说明](./使用说明.md#本机签名)选择证书。

```zsh
pnpm install --frozen-lockfile
node --test divano/team.test.mjs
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
