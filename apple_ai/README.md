# Apple AI 模型切换模块（Mini 后端版）

纯原生实现（**零外部 JS / Python 第三方依赖**），所有请求经由 Mac mini 后端服务（`http://192.168.50.71:18747`）转发并记录每次调用详情。

## 特性

- **零第三方依赖**：Surge 端纯原生 JS，mini 后端基于 Python 3.9+ 标准库与 SQLite。
- **未配置 / 离线自动放行**：当 mini 不可达或尚未配置好 API Key 时，Surge 自动原样放行给千问，完全不影响原有功能。
- **集中管理与调用审计**：在 `http://192.168.50.71:18747` 切换服务商（Grok / Claude / GPT / Gemini / DeepSeek / 中转）、在线拉取 `/models`、测试连通性，并查看每次调用的耗时、Token 消耗、输入消息与完整响应。

## 安装

Surge 模块地址：

```text
https://raw.githubusercontent.com/nickcxm/script/main/apple_ai/AppleAI.sgmodule
```

## 测试

```sh
node --check apple_ai/apple_ai.request.js apple_ai/apple_ai.account.js apple_ai/apple_ai.panel.js
node --test apple_ai/tests/apple_ai.test.js
python3 -m unittest discover -s apple_ai/ai-service/tests -v
```
