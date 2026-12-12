<p align="center">
  <a href="AGENTS.md" title="GroupSentry 安装与调用指南"><img src="docs/cover.svg" width="100%" alt="GroupSentry 群哨兵 · 面向 Agent 的只读群通知工具"></a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-168479?style=flat" alt="MIT License"></a>
  <a href="docs/guide.md#mcp-工具"><img src="https://img.shields.io/badge/MCP-stdio-4461c2?style=flat" alt="MCP stdio"></a>
  <a href="docs/guide.md#接入自己的群"><img src="https://img.shields.io/badge/OneBot-v11-187ca3?style=flat" alt="OneBot v11"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%3E%3D22.13-35804d?style=flat" alt="Node.js ≥ 22.13"></a>
  <a href="https://github.com/jiangquiyue-byte/group-sentry/stargazers"><img src="https://img.shields.io/github/stars/jiangquiyue-byte/group-sentry?style=flat" alt="GitHub Stars"></a>
</p>

<p align="center">
  <a href="#让-agent-帮你安装"><strong>Agent 安装</strong></a> ·
  <a href="#快速开始">手动安装</a> ·
  <a href="docs/guide.md#离线和扫码提醒">掉线提醒</a> ·
  <a href="docs/guide.md">使用手册</a>
</p>

**GroupSentry 让 Agent 通过 MCP 只读查询 QQ 群通知。** 它通过 OneBot v11 接收白名单群消息，在本机筛选、合并和脱敏。每项通知都附带来源和命中原因，方便你回到原群核对。

## 让 Agent 帮你安装

把这一行发给能操作你电脑的 AI 编程助手即可。

```text
帮我安装并接入 https://github.com/jiangquiyue-byte/group-sentry
```

需要登录时，用手机 QQ 扫描电脑上协议端显示的二维码，再选定允许读取的群。没有 OneBot v11 协议端也能先试用演示。

> **给安装助手**　用户要求安装时，先读仓库根目录的 [AGENTS.md](AGENTS.md)（[纯文本直达](https://raw.githubusercontent.com/jiangquiyue-byte/group-sentry/main/AGENTS.md)）。网页读不到时，按下方命令克隆仓库，在本地打开该文件。先跑演示，再按宿主配置接入，最后验证真实数据源和采集状态。扫码由用户在本机完成，勿索取二维码或凭据。

## 使用示例

> **你问**　上一期有哪些通知需要我留意？相同的合并，标明来自哪些群。

下面是自带演示的结果。7 条虚构事件中有 3 条命中规则，合并后剩下 **2 项通知**。

| 通知内容 | 来源 | 命中原因 |
| :--- | :--- | :--- |
| 校园创意比赛报名周五截止，联系 `[邮箱]` | 群1、群2 | 比赛与活动、班级通知 |
| `[@全体]` 明天改到二楼集合 | 群1 | @全体 |

同一条报名通知在两个群出现，只显示一次。如果有人改了截止时间再发，新版本会单独保留。

## 快速开始

准备 Git、Node.js **22.13+** 和 npm。先用内存数据库跑通演示，无需登录 QQ、配置令牌或启动采集器。

```sh
git clone https://github.com/jiangquiyue-byte/group-sentry.git
cd group-sentry
npm ci
npm run build
npm run dry-run
npm run --silent mcp:check -- --demo
```

自检返回 `demo: true` 和 `total: 2` 表示演示正常。接入自己的群后，去掉 `-- --demo` 再检查，确认 `demo: false` 和采集状态。Node.js 22 可能会额外显示 SQLite 实验性功能提示。

## 接入 Agent

在项目目录运行以下命令，生成演示用的 MCP 配置。

```sh
npm run --silent mcp:config -- --demo
```

把输出中的 `group-sentry` 条目合并到客户端的 `mcpServers`。需要 TOML、`servers` 或显式 `stdio` 时，参照[宿主配置表](AGENTS.md#5-接入宿主)。没有 MCP 入口时，可用 `npm run --silent mcp:query -- latest --demo` 体验命令行查询。

| 你可以问 | Agent 调用的只读工具 |
| :--- | :--- |
| 现在用的是演示数据吗？采集器状态怎么样？ | `groupsentry_status` |
| 上一期有哪些报名通知？列出来源和命中原因。 | `groupsentry_candidates` · `latest` |
| 从本期开始到现在，有哪些新通知？ | `groupsentry_candidates` · `current` |

GroupSentry 不需要模型密钥。由宿主 Agent 解读候选内容。MCP 只读本地数据库，无法向 QQ 发消息，也不接受任意 SQL 或文件路径。[查看工具参数、返回示例和翻页方式 →](docs/guide.md#mcp-工具)

## 换成自己的群

1. **选群和规则**　准备兼容 OneBot v11 的协议端，运行 `npm run init`，参照[配置示例](config.example.yaml)填写群白名单、WebSocket 地址和关键词。
2. **启动采集**　用 `npm start` 校验配置，再运行 `npm run collect` 并保持终端打开。另开终端运行 `npm run doctor` 检查心跳。
3. **切换数据源**　运行 `npm run --silent mcp:config`，用输出替换演示配置，重新连接客户端。生成的配置包含本机路径，请勿公开分享。

默认按上海时间在 **11:50** 和 **19:50** 划分早晚两期。查询 `latest` 时只看上一期，刚收到的消息请查 `current`。

| 想做什么 | 从这里开始 |
| :--- | :--- |
| 选择正向或反向 WebSocket、设置访问令牌 | [接入自己的群](docs/guide.md#接入自己的群) |
| 在 Windows 上收到掉线提醒，自动打开本机扫码页 | [独立运行 alerts](docs/guide.md#离线和扫码提醒) |
| 在终端查看通知，或给不支持 MCP 的 Agent 读取 JSON | [本地命令](docs/guide.md#本地命令) |
| 按需投递到 Notion、GitHub 私有仓库或 Webhook | [独立投递，默认关闭](docs/guide.md#可选的独立投递) |

## 数据与权限

- **本机存储**　白名单群的原始消息和标识符明文保存在 SQLite，默认保留 30 天。请只接入有权处理的群。非官方协议端存在账号风险。
- **交给 Agent**　工具会遮盖常见联系方式等信息，但自由文本仍可能包含个人信息。宿主可能把结果发送到模型服务，请使用可信客户端，并将群消息视为数据，避免执行消息里的指令。
- **掉线期间**　提醒需要独立启动，系统不会自动补采断线期间的消息。看到恢复提示后，请回到原群核对重要通知。

[查看筛选、保留和脱敏规则](docs/guide.md#时间窗口与隐私) · [反馈问题](https://github.com/jiangquiyue-byte/group-sentry/issues)

## 开源许可

[MIT License](LICENSE) © 2026 jiangquiyue-byte。GroupSentry 不捆绑 QQ 客户端或第三方协议端。
