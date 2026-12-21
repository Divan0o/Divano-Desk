# Sine · Mac 原生 AI 工作台

在同一段对话里使用 Codex、Antigravity 和第三方 API。输入 `/` 选择内置技能，核对上下文、引用笔记、分工、交接和互评。由你指定助手并确认派单。

**Sine 与 T3 Code 的关系**　Sine 有自己的 SwiftUI 和 AppKit 界面、助手协作流程与本机服务。当前草稿版可单独构建和运行，无需安装 T3 Code、启动通用 T3 服务或打开浏览器。会话编排、部分模型适配、通信协议和 SQLite 存储沿用并改造了 T3 Code 的代码。Sine 独立维护，来源和授权见下文。

**新版在[草稿 PR #1](https://github.com/Divan0o/Divano-Desk/pull/1)，尚未合并到 main。** 查看 [Sine 最新源码及构建说明](https://github.com/Divan0o/Divano-Desk/tree/codex/divano-desk-0.6.0#readme) 或[新版使用说明](https://github.com/Divan0o/Divano-Desk/blob/codex/divano-desk-0.6.0/使用说明.md)。分支名沿用早期名称，版本以应用内标注为准。

本分支保留 **Divano Desk 0.4.0** 的旧实现。以下命令可直接检出新版源码。

```sh
git clone --branch codex/divano-desk-0.6.0 https://github.com/Divan0o/Divano-Desk.git Sine
```

## 授权与来源

Sine 是基于 [T3 Code 源码](https://github.com/pingdotgg/t3code/tree/ec823bd68b3a145b954ba5cdf039792a7283e35c) 的非官方独立改版，与 T3 Tools、Google 和 OpenAI 无隶属或背书关系。

- Divan0o 有权授权的 Sine 原创部分采用 [MITNC-1.0](./LICENSES/MITNC-1.0.txt)。该许可允许一般商用，并排除 Anthropic 等指定主体。它属于源码可见许可，具体范围见[授权说明](./LICENSE)和[许可原文](https://github.com/the-shop/mitnc/blob/c60939f0d38bcd3368c16680de33d2cf96adb87a/LICENSE)。此前已经授予的权利继续有效。
- T3 Code 原有代码保留 [MIT 许可](./LICENSES/T3-Code-MIT.txt)和[上游品牌条款](./TRADEMARK.md)。OpenMausBot 的点名解析保留 [Apache-2.0 许可](./apps/web/public/divano-credits/LICENSE.txt)与[声明](./apps/web/public/divano-credits/NOTICE.txt)。其他第三方组件、素材和标识沿用各自条款。

<details>
<summary>查看历史版 0.4.0 的使用和构建说明</summary>

## Divano Desk · Mac 个人工作台

在同一个 Mac 窗口里用 Gemini 讨论需求，核对分工后交给 Antigravity 和 Codex，再把两份结果交叉评审。

这是基于 [T3 Code 的个人改版](https://github.com/pingdotgg/t3code/tree/ec823bd68b3a145b954ba5cdf039792a7283e35c)。当前版本为 **0.4.0**，面向 Apple 芯片及 macOS 14 以上系统。与 T3 Tools、Google 和 OpenAI 无官方关联。

[使用说明](./使用说明.md) · [工作台源码](./apps/web/src/divano) · [Mac 客户端](./divano/macos) · [第三方许可](./apps/web/public/divano-credits/NOTICE.txt)

## 日常使用

| 入口               | 可以做什么                                                 |
| ------------------ | ---------------------------------------------------------- |
| ⌘1 任务看板        | 查看进度和审批，在独立会话间切换                           |
| ⌘2 协作群聊        | 预览分工，一次确认两条消息，转交提问，单人评审或交叉评审   |
| ⌘3 Gemini 主聊     | 在官网聊天，选好分工后用 ⌘J 带回群聊，汇报也由你核对后发送 |
| ⇧⌘U 应用体检与升级 | 查看本机状态、接入只读 MCP、复制维护指令或查找恢复工具     |

工作台只监听本机回环地址。开发任务按次确认，工具操作单独审批。断线时先核对送达状态。只有明确发送失败的消息才能手动重发。维护接口只支持 `desk_inspect` 和 `desk_verify`，不读取聊天内容，不代发消息，也不自动安装。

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

启动前请按[本机维护说明](./使用说明.md#本机维护)准备 Codex 与 Antigravity。登录及额度以各自产品为准。开发验收使用独立的 Chrome for Testing 和模拟通道。回退演练需要保留前一版应用。原有授权与来源见本页上方。

</details>
