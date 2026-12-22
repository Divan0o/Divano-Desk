# Sine · Mac 原生 AI 工作台

在同一段对话里切换 Codex、Antigravity 和第三方 API。输入 `/` 查看常用技能，选中后在原窗口核对。指令本身不会发给助手。

**0.13.1** 面向 Apple 芯片和 macOS 14 及以上版本。Sine 用 SwiftUI 和 AppKit 绘制窗口、消息和输入框，随应用启动自己的本机服务。使用时无需安装 T3 Code、启动通用服务或打开浏览器。只装一种官方命令行工具就能使用对应订阅。两种都没有时，仍可打开工作台、查看本地记录或配置第三方 API。

[使用说明](./使用说明.md) · [原生客户端](./divano/macos) · [共享会话逻辑](./packages/client-runtime/src/divano) · [本机服务入口](./apps/sine/src/main.ts) · [来源声明](./apps/web/public/divano-credits/NOTICE.txt)

本版修复了长标题导致刷新失败、草稿未保存就切走和反复断线时的版本冲突。选定的模型暂不可用时，空白草稿仍能退出。切走后，原来的项目选择或保存结果不会打断当前对话。修改「仅摘要」或「排除」会暂停自动归档。切换知识库后需要重新授权。[了解草稿保护](./使用说明.md#离线草稿与退出保存) · [核对归档设置](./使用说明.md#七天归档)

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

升级会保留原应用标识、连接与旧数据。0.13.1 和 0.13.0 共用本地对话索引。回退前请处理未决任务并核对目标状态、收件人和记忆。详细范围见[记录与迁移](./使用说明.md#记录与迁移)。

## Sine 和 T3 Code 的关系

Sine 从 [T3 Code 的这次提交](https://github.com/pingdotgg/t3code/tree/ec823bd68b3a145b954ba5cdf039792a7283e35c) 分出，独立维护。两者共享部分源码。

- **Sine 负责**原生输入、助手与团队、记忆、审批、归档，以及[本机服务的启动和装配](./apps/sine/src/runtime.ts)。[桌面连接](./apps/sine/src/routes.ts)只开放会话、项目、连接和必要设置。电脑操作需要当前任务的授权。
- **复用并改造的部分**包括[会话协议处理](./apps/server/src/SessionRpc.ts)、[任务执行](./apps/server/src/orchestration-v2/sessionRuntime.ts)、模型适配和 SQLite 存储。为兼容旧对话和已配置工具，一些内部标识及本机数据目录仍沿用旧名称。
- **留在源码仓的部分**包括通用服务入口、浏览器聊天界面和兼容性测试。构建 Mac 应用时可以移走这些入口。包内的静态首页和波形图只用于核对服务版本，不提供网页聊天。

桌面版连接两家命令行工具时，初始化信息使用 [Sine 的客户端名称和版本](./apps/sine/src/clientIdentity.ts)。旧的 `t3-code` 仍用作电脑工具的协议标识。遇到审批卡片时，请核对工具、目标应用和具体动作。

## 本机构建

源码不含账号、聊天数据库、模型工具、已签名应用或回退包。需要带 macOS 27.3 SDK 的 Xcode 命令行工具、Node.js 和 pnpm。开发使用官方 Apple 芯片版 Node.js 26.14.0 和 pnpm 12.26.0，打包会复制 Node 运行时及许可。

在独立源码目录执行以下命令。打包脚本从源码编译原生界面和 Sine 专用服务，只注册 Codex 和 Antigravity 两条命令行通道。第三方 API 通过 Swift 发起。构建不需要先生成浏览器客户端或通用 T3 CLI。打包目标是尚不存在的新路径。若要让本机更新沿用同一签名身份，请先按[签名说明](./使用说明.md#本机签名)选择证书。

```zsh
pnpm --filter @sine/mac-build --filter effect-acp install --prod --frozen-lockfile --ignore-scripts
node --test divano/team.test.mjs divano/native-*.test.mjs
./divano/macos/package.zsh "$HOME/Downloads/Sine.app"
node divano/verify-service.mjs "$HOME/Downloads/Sine.app"
node divano/verify-native.mjs "$HOME/Downloads/Sine.app"
```

原生构建只安装[专用清单](./apps/sine/package.json)和模拟 ACP 进程所需依赖。若还需要修改浏览器端，在另一个工作副本用 `pnpm install --frozen-lockfile` 准备通用开发环境。两种安装方式请在独立目录运行，以免互相删减开发依赖。

服务的依赖清单在包内的 `Contents/Resources/divano/service.json`。打包时检查模块来源和外部导入。运行时由内置 Node 加载一个服务文件，应用内没有 `node_modules`、完整 T3 CLI 或浏览器聊天脚本。原生窗口继续使用共享协议、任务编排和 SQLite 数据。旧版网页只参与可选兼容性验证。

[构建检查](./divano/macos/Packaging/bundle-service.mjs)会核对实际导入与专用依赖清单。服务只监听本机回环地址，启动时不恢复 T3 Connect 隧道、远端任务接力或上游自动更新。包中保留了读取和脱敏旧设置所需的部分定义，它们不提供对应厂商的执行入口。

Sine 沿用原工作台的应用标识和数据目录。升级和回退都使用原安装位置和已验证的版本切换工具，避免同时安装两份应用。

按[本机维护说明](./使用说明.md#本机维护)准备开发工具和隔离回放。应用仅监听本机回环地址。维护 MCP 提供 `desk_inspect` 和 `desk_verify`。知识库 MCP 提供 `desk_kb_search` 和 `desk_kb_read`，只应接入信任的客户端。用户按次批准安装，回退需要保留上一版应用和恢复工具。

## 授权与来源

Sine 是基于 [T3 Code 源码](https://github.com/pingdotgg/t3code/tree/ec823bd68b3a145b954ba5cdf039792a7283e35c) 的非官方独立改版，与 T3 Tools、Google 和 OpenAI 无隶属或背书关系。

- Divan0o 有权授权的 Sine 原创部分采用 [MITNC-1.0](./LICENSES/MITNC-1.0.txt)。该许可允许一般商用，并排除 Anthropic 等指定主体。它属于源码可见许可，具体范围见[授权说明](./LICENSE)和[许可原文](https://github.com/the-shop/mitnc/blob/c60939f0d38bcd3368c16680de33d2cf96adb87a/LICENSE)。此前已经授予的权利继续有效。
- T3 Code 原有代码保留 [MIT 许可](./LICENSES/T3-Code-MIT.txt)和[上游品牌条款](./TRADEMARK.md)。OpenMausBot 的点名解析保留 [Apache-2.0 许可](./apps/web/public/divano-credits/LICENSE.txt)与[声明](./apps/web/public/divano-credits/NOTICE.txt)。其他第三方组件、素材和标识沿用各自条款。
