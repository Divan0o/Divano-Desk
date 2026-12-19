# Divano Desk · Mac 个人工作台

在同一个 Mac 窗口里用 Gemini 讨论需求，核对分工后交给 Antigravity 和 Codex，再把两份结果交叉评审。

这是基于 [T3 Code 的个人改版](https://github.com/pingdotgg/t3code/tree/ec823bd68b3a145b954ba5cdf039792a7283e35c)。当前版本为 **0.5.1**，面向 Apple 芯片及 macOS 14 以上系统。与 T3 Tools、Google 和 OpenAI 无官方关联。

[使用说明](./使用说明.md) · [工作台源码](./apps/web/src/divano) · [Mac 客户端](./divano/macos) · [第三方许可](./apps/web/public/divano-credits/NOTICE.txt)

## 日常使用

| 入口               | 可以做什么                                                           |
| ------------------ | -------------------------------------------------------------------- |
| ⌘1 任务看板        | 查看进度和审批，在独立会话间切换                                     |
| ⌘2 协作群聊        | 预览分工，一次确认两条消息，转交提问，单人评审或交叉评审             |
| ⌘3 Gemini 主聊     | 在官网聊天，选好分工后用 ⌘J 带回群聊，汇报也由你核对后发送           |
| ⌘5 团队与流程      | 保存三位成员的职责、步骤、评审方式与验收标准，复用时单独开一轮       |
| ⇧⌘K 本地知识库     | 搜索和预览所选目录的 Markdown 笔记，按需复制引用或配置独立的只读 MCP |
| ⇧⌘U 应用体检与升级 | 查看本机状态、接入只读 MCP、复制维护指令或查找恢复工具               |

工作台只监听本机回环地址。开发任务按次确认，工具操作单独审批。断线时先核对送达状态。只有明确发送失败的消息才能手动重发。维护接口只支持 `desk_inspect` 和 `desk_verify`，不读取聊天内容，不代发消息，也不自动安装。

**从模板开始**　按 ⌘5 选择「产品开发」「资料研究」或「发布验收」，点「另存为团队」修改分工。点「使用此团队」后只需填写新目标并核对工作目录。已有的两份任务也能在发送前用「保存分工」转为模板。工作台不会复制旧群聊、项目授权或清单进度。

**本机知识库**　打开「知识库」选择笔记目录，目录配置保存在用户的应用数据中。`deskctl kb mcp` 仅提供 `desk_kb_search` 与 `desk_kb_read`。接入后，客户端可以读取选定范围内的笔记，请只授权给信任的客户端。默认不连接模型。参见[接口参数与使用说明](./使用说明.md#本地知识库)。

## 本机构建

源码不包含个人账号、聊天数据库、浏览器配置、模型工具、已签名应用或回退包。更换机器时需要另外准备并登录开发工具。首次构建需要 Xcode 命令行工具、Node.js 和 pnpm。已验证的版本为 Node.js 26.14.0 官方 Apple 芯片发行包和 pnpm 12.26.0。打包脚本会从 Node.js 发行目录复制可执行文件及许可。

在独立源码目录执行以下命令。最后一行只向新路径写入本机签名应用，不会替换正在使用的版本。

```zsh
pnpm install --frozen-lockfile
node --test divano/team.test.mjs
(cd apps/server && pnpm run build:bundle)
(cd apps/web && T3CODE_WEB_SOURCEMAP=false NODE_OPTIONS=--max-old-space-size=7400 pnpm exec vp build)
./divano/macos/package.zsh "$HOME/Downloads/Divano Desk.app"
```

启动前请按[本机维护说明](./使用说明.md#本机维护)准备 Codex 与 Antigravity。登录及额度以各自产品为准。开发验收使用独立的 Chrome for Testing 和模拟通道。回退演练需要保留前一版应用。仓库保留 [MIT 许可](./LICENSE)、[上游品牌条款](./TRADEMARK.md) 和 [OpenMausBot 点名解析的 Apache-2.0 许可](./apps/web/public/divano-credits/LICENSE.txt)。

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
