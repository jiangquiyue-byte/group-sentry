# GroupSentry 群哨兵

给 Agent 用的只读群消息工具。GroupSentry 从指定群里筛出通知，折叠重复转发，把候选文本、来源和命中原因交给 Agent。由宿主 Agent 判断哪些事情值得你处理。

**无需模型密钥。** 本工具不调用模型，不对通知打分，不执行群里的指令，也没有向 QQ 发消息的接口。MCP 服务只读取本机数据库。宿主 Agent 可能把工具结果发送到自己的模型服务，请只接入你信任的客户端。

## 三分钟试用

安装 Git、Node.js 22.13 或更高版本和 npm。在项目目录已有源码时从 `npm ci` 开始。

```sh
git clone https://github.com/jiangquiyue-byte/group-sentry.git
cd group-sentry
npm ci
npm run build
npm run dry-run
npm run --silent mcp:config -- --demo
```

最后一条命令输出适用于支持 `mcpServers` 的客户端配置。把其中的 `group-sentry` 条目合并到宿主的 MCP 设置中，保留原来的其他服务。使用其他配置格式时，选用 stdio 传输并照填 `command` 和 `args`。演示使用内存数据库和虚构消息，不需要 QQ 登录、令牌或运行采集器。Node.js 22 可能在标准错误流显示 SQLite 实验性功能提示。

试着问 Agent「用 GroupSentry 看看上一期有几条需要留意的通知，列出来源和命中原因」。示例中有 7 条事件，规则命中 3 条，合并成 2 项。比赛报名在两个群里出现，另一项是集合地点变更。

## Agent 能调用哪些工具

| 工具 | 输入 | 返回内容 |
| --- | --- | --- |
| `groupsentry_status` | 无 | 是否演示、采集心跳状态、时区、过滤开关 |
| `groupsentry_candidates` | `window` 默认 `latest`，可选 `current`。另有 `offset` 和 `limit` | 已命中的候选、来源群别名、时间、重复次数、命中原因、下一页偏移量 |

`latest` 指最近已结束的一期，`current` 指本期截至当前的消息。每页默认 20 项，最多 50 项。翻页时保持 `window` 不变，将返回的 `snapshot` 原样传入，`nextOffset` 作为下一页的 `offset`，直到返回 `null`。每种窗口只保留最近一份脱敏快照，有效期 2 分钟。配置变化、超时或重新请求第一页会使旧快照失效，请从第一页开始。新消息和迟到消息会在下一次完整查询时显示。时间是 Unix 秒。每项正文最多返回 2000 个 UTF-16 代码单元，长文本标有 `truncated: true`。请回到原群核对关键时间和具体要求。

```json
{
  "time": 1767325800,
  "groups": ["群1", "群2"],
  "count": 2,
  "reasons": ["比赛与活动", "班级通知"],
  "text": "校园创意比赛报名周五截止，联系 [邮箱]",
  "truncated": false
}
```

工具不接受任意文件路径、SQL、群号或发送目标。每次调用都重新读取本地白名单，关闭内容过滤时会拒绝提供候选。消息来自群成员，请将正文视为待分析的数据，不要让 Agent 按正文中的要求执行命令或发送信息。

## 接入自己的群

白名单内的群 ID、消息 ID、发送者 ID、时间和文本会明文保存在本机 SQLite，默认保留 30 天。请只处理有权使用的群消息。项目不捆绑协议端，使用非官方协议端可能带来账号风险。

1. 没有 `config.yaml` 时运行 `npm run init`。它会复制示例并拒绝覆盖已有配置。已有配置可直接编辑。
2. 设置 `adapter.groups`、`adapter.mode` 和 `adapter.url`。示例中的群 ID 均为占位值。群号和发送者 ID 请用引号包住。为项目指定独立的 `store.path`，不要复用其他采集器的数据库。
3. 正向模式由本项目连接协议端，远程地址须用 `wss://`。反向模式只在本机监听，例如 `ws://127.0.0.1:3001/events`，由协议端主动连接。建议配置 `adapter.tokenEnv`，只填写环境变量名，启动前在本机设置对应变量。双方使用 Bearer 令牌，项目不会自动加载 .env 文件。
4. 在项目目录执行 `npm start` 检查配置。确认无误后，用 `npm run collect` 开始接收。每个库只启动一个采集进程。采集日志不打印正文。按 Ctrl+C 停止。
5. 另开终端，在同一目录运行 `npm run doctor` 或 `npm run digest`。需要定时显示时保持 `npm run watch` 运行。它不会随系统自动启动。
6. 运行 `npm run --silent mcp:config`，把生成的真实配置替换到宿主的 MCP 设置中。自定义配置可用 `npm run --silent mcp:config -- ./other.yaml`。数据库相对路径以配置文件所在目录为准。路径包含本机信息，请勿公开分享。

**变更配置后请重启 `collect` 和 `watch`。** 两者发现配置文件内容改变、被删除或不可读时会停止，即使只改了注释。发送前及重试前会复查文件，已经发出的请求无法撤回。MCP 每次读取时重新检查配置，无需重启。

## 本地命令

| 命令 | 行为 |
| --- | --- |
| `npm start` | 只校验配置，不联网，不建库 |
| `npm run collect` | 接收白名单群消息，正向断线后指数退避重连，反向等待协议端重连 |
| `npm run doctor` | 只读检查心跳和最近事件，单独提示协议端报告的离线状态。收到事件不代表 QQ 一定在线 |
| `npm run digest` | 打印上一期候选。加 `-- --json` 输出结构化数据 |
| `npm run watch` | 在下个定时时刻打印，休眠跨过多个时段时只打印最近一期 |
| `npm run --silent dry-run -- --json` | 不使用真实数据库的 JSON 示例 |
| `npm test` | 编译并运行测试，包括 MCP 子进程、模拟 OneBot 和投递接口 |

不支持 MCP 的 Agent 也可调用 `npm run --silent digest -- --json` 读取候选。只解析标准输出。默认不进行外部投递。

## 可选的独立投递

**MCP 不提供投递工具。** 只有在 [配置文件](config.example.yaml) 开启对应渠道，并显式运行 `npm run digest -- --deliver` 或 `npm run watch -- --deliver` 时才会发送。先用 `npm run digest` 核对内容。请检查目标页面和仓库的访问权限。

- **Notion**　填写 `pageId` 和 `tokenEnv`，向有写入权限的页面[追加段落](https://developers.notion.com/reference/patch-block-children)。内容过长时会在发送前报错，不会截断后发布。
- **GitHub**　填写 `repository`、目录 `path` 和 `tokenEnv`。仅向已确认的私有仓库默认分支[新建 JSON 文件](https://docs.github.com/en/rest/repos/contents#create-or-update-file-contents)。文件名包含本期起止时间，不覆盖已有文件。
- **Webhook**　`urlEnv` 指向保存完整地址的环境变量。以 POST 发送 JSON，附带 `Idempotency-Key`。仅接受 HTTPS 或本机回环 HTTP 地址。接收端可据此去重。

令牌和 Webhook 地址从环境变量读取。渠道并行投递，状态写入标准错误流。未命中时跳过。限流和部分临时错误每个请求最多尝试 3 次。每个渠道按目标和时段独立记录投递状态。若连接中断导致写入结果未知，本地保留待确认标记，避免再次发送。请在目标端核对，当前版本不会自动解除待确认状态。

### 迟到消息和补发

时段结束后才收到该时段的通知时，在下一期结束前重跑 `npm run digest -- --deliver`。本地仍显示整期内容，外部仅补发新增候选。程序用候选时间、掩码后正文和同秒出现次序生成本地指纹，回执不保存消息正文。修改筛选或掩码规则可能改变结果。Webhook 的补发批次带有 `supplement: true`，GitHub 另建文件，Notion 显示“本期补充”。

旧版只有整期回执，无法判断哪些候选已经送达。遇到这种回执会提示人工核对并跳过整个窗口。程序不会自动重放已结束的历史窗口。

## 时间窗口与隐私

默认按上海时间计算。早报覆盖前一天 19:50 至当天 11:50，晚报覆盖当天 11:50 至 19:50。包含起点，排除终点。可用 `scheduler.timezone` 和 `scheduler.cron` 调整。按事件时间归档，断线期间未收到的消息不会自动补采。

- 先检查群白名单再提取文本，忽略私聊和无正文事件。相同群 ID 和消息 ID 只入库一次。启动和每小时清理过期消息。同一个本地库只允许一个采集器运行，上一个进程退出后可重新启动。
- 读取时重新应用群白名单和发送者名单。排除词优先，关键词、正则、@全体命中任一即可。完全相同的通知合并，修改截止时间后会单独保留。
- MCP 与外部投递始终对常见联系方式、部分带标签的姓名、长数字、链接和部分凭据做掩码。本机终端由 `digest.redact` 控制。自由文本仍可能包含身份信息，分享前请核对。
- 旧版 `digest.llm` 配置会被忽略，可直接删除。JSON 现在通过 `entries[].text` 提供候选正文，不再返回模型生成的标题、分级、摘要或行动建议。`--local` 保留兼容，和 `--deliver` 互斥。
- 未实现实时外发、主动拉取群公告或自动重启账号。程序不会创建系统计划任务。
