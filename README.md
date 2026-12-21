# Sine · Mac 原生 AI 工作台

在同一段对话里切换 Codex、Antigravity 和第三方 API。输入 `/` 查看常用技能，选中后在原窗口核对。指令本身不会发给助手。

**0.12.1** 面向 Apple 芯片和 macOS 14 及以上版本。SwiftUI 与 AppKit 负责窗口、消息和输入框。Sine 是非官方独立改版，底层复用 [T3 Code](https://github.com/pingdotgg/t3code/tree/ec823bd68b3a145b954ba5cdf039792a7283e35c) 的会话、模型适配和工具执行。安装包不依赖网页聊天界面。使用订阅需要对应的官方命令行工具和账号。

[使用说明](./使用说明.md) · [原生客户端](./divano/macos) · [共享会话逻辑](./apps/web/src/divano) · [来源声明](./apps/web/public/divano-credits/NOTICE.txt)

## 从第一段对话开始

1. 按 **⌘N**，在输入框选择模型、思考强度和工作目录。普通消息按一次回车，换行按 **⇧↩**。切回原模型可接续原来的上下文。
2. 输入 `/context` 查看上次用量或实际回带轮数。输入 `/handoff` 选接收人和材料。`/kb` 引用本机笔记。[查看一次交接](./使用说明.md#上下文与交接)。
3. 点 **＋ → 更多工具 → 内置安装检查**。首次核对范围后可选「始终允许此检查」。在「设置 → 项目授权」撤销。工具请求按服务商实际提供的范围确认，系统权限另行管理。
4. 输入 `/team`，手选接收人，核对整单再发送。可以保存同账号的不同助手和团队。主持只在你要求时拆分或汇总，互评由你指定双方。
5. 在支持的连接上输入 `/goal`，指定一位助手和验收标准。点 **核对进度** 查看每位成员的结果、文件和命令回执。断线重开会核对原任务，继续或补做由你确认。详见[持续目标和任务恢复](./使用说明.md#持续目标和任务恢复)。

| 入口             | 用法                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------- |
| 左下角的两个图标 | 绿色内圈表示周剩余，蓝色外圈表示 5 小时剩余。点开看数字、重置时间与读取开关             |
| 设置 → 内置技能  | 调整常用顺序、上下文用量环、提醒和 API 默认历史。[查看九个入口](./使用说明.md#内置技能) |
| 设置 → 我的助手  | 固定波形和颜色，配置模型、职责、思考强度与独立记忆。换模型先核对                        |
| 设置 → 模型连接  | 登录官方工具，或选择 API 预设与自定义地址。密钥保存在 Mac 钥匙串                        |
| 设置 → 七天归档  | 先预览，再授权向本地知识库新增笔记。写入回读成功后移到「已归档」，可随时恢复            |
| ⇧⌘K · ⇧⌘F        | 搜索本机 Markdown 笔记，或由本人确认将临时资料填入目标输入框                            |
| ⇧⌘C · ⌥⌘.        | 查看电脑操作与权限，随时接管。读取和截图可能把窗口内容发给对应模型服务商                |
| ⇧⌘U              | 体检、离线验证及上一版回退入口                                                          |

升级会保留原应用标识、连接与旧数据。0.12.1 与 0.12.0 共用本地对话索引。回退到 0.12.0 后，API 历史恢复旧版上限，请先核对本轮内容。回退前请处理未决任务并核对目标状态。详细范围见[记录与迁移](./使用说明.md#记录与迁移)。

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

## 授权与来源

Sine 是基于 [T3 Code 源码](https://github.com/pingdotgg/t3code/tree/ec823bd68b3a145b954ba5cdf039792a7283e35c) 的非官方独立改版，与 T3 Tools、Google 和 OpenAI 无隶属或背书关系。

- Divan0o 有权授权的 Sine 原创部分采用 [MITNC-1.0](./LICENSES/MITNC-1.0.txt)。该许可允许一般商用，并排除 Anthropic 等指定主体。它属于源码可见许可，具体范围见[授权说明](./LICENSE)和[许可原文](https://github.com/the-shop/mitnc/blob/c60939f0d38bcd3368c16680de33d2cf96adb87a/LICENSE)。此前已经授予的权利继续有效。
- T3 Code 原有代码保留 [MIT 许可](./LICENSES/T3-Code-MIT.txt)和[上游品牌条款](./TRADEMARK.md)。OpenMausBot 的点名解析保留 [Apache-2.0 许可](./apps/web/public/divano-credits/LICENSE.txt)与[声明](./apps/web/public/divano-credits/NOTICE.txt)。其他第三方组件、素材和标识沿用各自条款。
