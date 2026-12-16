# Apple AI 模型切换模块 (`apple_ai`)

纯 Surge 原生实现（**零外部 JS 依赖**，无需构建打包），参考 `siri-llm` 协议原理，支持将 iOS Siri（千问入口）、写作工具「撰写」、视觉智能（相机识图）及设置页账号显示切换为你自己的大模型。

## 功能特性

- **零外部依赖**：全部脚本基于 Surge 原生 `$httpClient`、`$persistentStore`、`$done`、`$argument` 编写。
- **多服务商与协议适配**：内置 Grok、Claude、GPT、Gemini、DeepSeek 及自定义中转（OpenAI `/chat/completions` 与 Anthropic `/messages` 格式）。
- **双方式热切换模型**：
  1. 在 Surge 模块参数（`#!arguments`）中直接修改 `Provider` / `*Model` / `*Key`。
  2. 在 iOS `设置 → 千问 → 反馈与申诉` 打开本地设置面板，在线拉取 `/models` 列表、测试连通性并保存至 `$persistentStore`（立即覆盖模块参数，无需编辑模块）。
- **Surge Panel 状态检查**：内置 `AppleAI` 面板，点击刷新即可测试当前配置模型的连通性与耗时。

## 安装

在 Surge 中启用 MITM 并信任证书后，安装模块：

```text
https://raw.githubusercontent.com/nickcxm/script/main/apple_ai/AppleAI.sgmodule
```
