# Sine

<img align="right" src="./divano/macos/Packaging/sine-v3.png" width="92" height="92" alt="" />

**在同一段对话里，安排几位 AI 助手一起工作。**

Sine 是一款原生 macOS 工作台。你可以在输入框里切换 Codex、Antigravity 和通过 API 接入的模型，让一位助手写代码，另一位检查遗漏。回复、工具审批和执行结果都留在原对话里。谁参与、能看到哪些材料、什么时候发送，都由你决定。

**0.13.1** · Apple 芯片 · macOS 14 及以上

[本机构建](#本机构建) · [使用说明](./使用说明.md) · [内置技能](./使用说明.md#内置技能) · [快捷键](./使用说明.md#窗口和快捷键) · [许可](#许可与声明)

## 试一次分工和互评

假设你要让用户在文件导出失败后重试。先让两位助手分别设计流程和验收条件，再对照检查。

1. **选助手。** 在「设置 → 模型连接」接入服务，在「我的助手」里为两位助手选好模型。按 **⌘N** 新建对话，输入 `/team`，勾选两位助手。
2. **分开提问。** 请 Codex 设计重试流程，说明如何保留用户已选的文件。请 Antigravity 列出断网、重复点击和磁盘空间不足时的验收条件。核对工作目录和每个人的任务，再点「整单发送」。
3. **交叉评审。** 等两位回复后，输入 `/review`，让 Antigravity 指出 Codex 方案中遗漏的异常情况。也可以反过来，请 Codex 检查验收条件是否完整。每次发送前都能核对接收人和引用的原文。
4. **下次接着用。** 按 **⌘5** 保存团队、职责和验收步骤。复用时可以换人、改任务，也可以只选一位助手。

只想单聊时，直接在输入框底部选择模型和思考强度。不同模型各自保留上下文。切回原模型可以继续，换人接手时用 `/handoff` 选择要交给对方的消息或执行记录。

## 把长任务留在原对话里

- **管理上下文。** 输入 `/context` 查看本轮会带上哪些内容，用 `/kb` 搜索本机 Markdown 笔记，只引用选中的段落。你可以把常用约定存进[助手记忆](./使用说明.md#助手记忆)，换模型时再核对。
- **跟进进度。** 在支持的连接上用 `/goal` 指定一位助手，写下目标和验收条件。断线后点「核对进度」查看原任务和回执。Sine 不会自动重发，是否继续或补做由你确认。[了解任务恢复](./使用说明.md#持续目标和任务恢复)
- **整理记录。** 开启[七天归档](./使用说明.md#七天归档)后，Sine 会检查超过七天没有新消息或结果的对话。符合条件的记录写入本地知识库并回读成功后才会归档。私密对话、未完成任务和有草稿的对话会跳过。

## 连接与权限

只接入一种服务就能开始。Codex 和 Antigravity 使用各自的官方命令行工具登录，也可以[添加第三方 API](./使用说明.md#第三方-api)。API 密钥保存在 Mac 钥匙串。左下角的额度环显示服务商提供的周剩余量和五小时剩余量。

- **电脑操作** · 按 **⇧⌘C** 查看权限和最近动作。授权读取窗口或截图后，可见内容可能发给对应的模型服务商。在 Sine 里按 **⌥⌘.** 可暂停所有助手的后续操作。[查看授权范围](./使用说明.md#电脑操作)
- **安全表单** · 按 **⇧⌘F** 临时填写手机号或验证码，核对目标应用和输入框后直接填入。表单内容不经过聊天或剪贴板，用完清除。[了解安全表单](./使用说明.md#安全表单)

## 本机构建

Sine 使用 SwiftUI 和 AppKit。随应用启动的[本机服务](./apps/sine/src/main.ts)只监听回环地址。源码包含[原生客户端](./divano/macos)和[会话逻辑](./packages/client-runtime/src/divano)，不含已签名的应用、模型工具或账号。

在 Apple 芯片 Mac 上准备带 macOS 27.3 SDK 的 Xcode 命令行工具、官方 arm64 版 Node.js 26.14.0 和 pnpm 12.26.0。请先按[本机维护说明](./使用说明.md#本机维护)放好 Node.js 发行包。需要沿用本机签名身份时，先阅读[签名说明](./使用说明.md#本机签名)。

在独立目录中运行以下命令。目标 `~/Downloads/Sine.app` 必须尚不存在。

```zsh
git clone https://github.com/Divan0o/Sine.git
cd Sine
pnpm --filter @sine/mac-build --filter effect-acp install --prod --frozen-lockfile --ignore-scripts
node --test divano/team.test.mjs divano/native-*.test.mjs
./divano/macos/package.zsh "$HOME/Downloads/Sine.app"
node divano/verify-service.mjs "$HOME/Downloads/Sine.app"
node divano/verify-native.mjs "$HOME/Downloads/Sine.app"
```

验证通过后，打开「下载」里的 **Sine.app**，到「设置 → 模型连接」选择服务。已有安装的用户请先核对[升级与回退步骤](./使用说明.md#构建与切换)和[记录迁移说明](./使用说明.md#记录与迁移)。

## 许可与声明

Sine 由 Divan0o 独立维护，与原项目及模型服务商无隶属或背书关系。

- Divan0o 有权授权的 Sine 原创部分采用 [MITNC-1.0](./LICENSES/MITNC-1.0.txt)。这是一份源码可见许可，排除部分指定主体。适用范围及既有授权见 [LICENSE](./LICENSE)。
- 沿用的代码保留原始 MIT 许可和版权声明，见[许可原文](./LICENSES)和[商标条款](./TRADEMARK.md)。
- OpenMausBot 的点名解析保留 [Apache-2.0 许可](./apps/web/public/divano-credits/LICENSE.txt)与[声明](./apps/web/public/divano-credits/NOTICE.txt)。其他第三方代码、素材和标识沿用各自条款。
