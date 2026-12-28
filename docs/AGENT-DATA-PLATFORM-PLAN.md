# 任意 Agent 数据接入与手账化方案

> 目标：让 MOMO 桌宠不再只认识少数几个硬编码的 Agent，而是**任何 Agent 的数据都能被识别、实时监测，并自动记入工作手账**。
> 状态：设计稿（未实施）。日期：2026-12-28。

---

## 1. 现状与问题

MOMO 目前有三套彼此独立的「认识 Agent」逻辑，各自硬编码、互不复用：

| 层 | 位置 | 现状 | 问题 |
|---|---|---|---|
| 实时监听 | `electron/agent/agent-hub.js` + `adapters/*` | 只注册了 claude / codex / workbuddy / antigravity / bridge 五个 Adapter，豆包为探测占位 | 每接一个 Agent 都要写一个完整 Adapter（含状态映射、轮询、emit）；无统一注册表；设置页 `renderAgentsTab()` 的 `metaOrder` 也是写死的 |
| 进程探测 | `electron/agent-processes.js` | 内置 22 类进程名 + CLI 命令行匹配 + 自定义通配符 | 只用于「自动显示 / 自动拉起桌宠」，不产生会话、不记录任何数据 |
| 工作手账 | `electron/journal/*` | `journal-indexer.js#discover()` 只扫描 `~/.claude/projects` 与 `~/.codex/sessions`；`journal-parsers.js` 只有 `parseClaudeJson` / `parseCodexJson` | Antigravity、Gemini CLI、Cursor、Windsurf、Trae、Qwen Code、Kimi CLI、OpenCode、Aider 等一律无法进入手账；设置里的 `journal.sources.bridge` 是空转的（`supported:false, reserved:true, indexed:0`）；`/event` 桥接事件只进实时会话、不落盘 |

另外，实时层和手账层对同一份 Agent 数据**各写了一份解析器**（如 Codex 在 `codex-adapter.js` 与 `journal-parsers.js` 里各解析一遍），导致：

- 新格式要改两处，容易口径不一致（状态机 vs 手账轮次/Token 口径）；
- 无法「一处接入，实时 + 手账同时生效」；
- 无法接住未知格式。

### 目标

1. **任意 Agent 都能接入**：已知 Agent 零配置；未知 Agent 通过「指个目录 / 推事件 / 进程兜底」三种方式之一接入。
2. **实时与手账同源**：同一份归一化事件同时驱动桌宠实时状态与手账记录，口径一致。
3. **默认本地只读、可逆、低开销**：不修改任何 Agent 目录；不扫描用户没指定的路径；不上传。

---

## 2. 设计总览

### 2.1 四级接入阶梯（按数据完整度）

| 级别 | 方式 | 用户成本 | 可获得数据 | 置信度 |
|---|---|---|---|---|
| **L1 原生驱动** | 内置解析器，自动发现目录（Claude / Codex / Antigravity / 后续 Gemini CLI、Cursor…） | 零配置 | 提问、工具、阶段、Token/费用、完成状态、审批（如有 Hook/事件） | 高 |
| **L2 通用数据源** | 用户选择目录 + 格式，或使用内置预设；自动探测字段并预览 | 配置一次（设置向导） | 提问/轮次/时长/Token（取决于文件内容），工具（可选） | 中–高 |
| **L3 主动上报** | 本地 HTTP `/event`、`/journal/ingest`、CLI `momo-pet agent-report`、MCP 工具、浏览器扩展、Hook | 在 Agent 侧加一行配置/脚本 | 事件由上报方决定（prompt/tool/todo/token/审批） | 高（声明式） |
| **L4 进程/活动兜底** | 进程探测 +（可选）工作目录活动 | 零配置 | 谁在运行、起止时间、活跃时间段（无提问正文/Token） | 低 |

> 设计原则：**L4 保底、L2 扩展、L3 增强、L1 最优**。即使一个 Agent 完全没有可读文件、也没有任何上报，只要它是已知进程名或用户配置了进程名，MOMO 也能在桌宠上显示「正在活动」并在手账里留下活动时段。

### 2.2 目标架构

```text
┌──────────────────────────── 采集层 Collectors ────────────────────────────┐
│  L1 原生驱动 Driver（claude / codex / antigravity / …）                   │
│  L2 通用数据源驱动 GenericSourceDriver（JSONL / JSON / SQLite / Markdown） │
│  L3 事件桥接：POST /event、POST /journal/ingest、CLI、MCP、扩展、Hook      │
│  L4 进程/活动探测 ProcessActivityAdapter（复用 agent-processes 规则）      │
└──────────────────────────────────┬────────────────────────────────────────┘
                                   ▼
                ┌────────── 归一化层 Normalizer ──────────┐
                │  NormalizedEvent 流（prompt / usage /     │
                │  tool_use / tool_result / text / stop /   │
                │  meta / summary / error / activity …）     │
                │  SessionDescriptor（agent / sessionId /   │
                │  project / cwd / source / confidence）     │
                └───────┬───────────────────────┬─────────┘
                        ▼                       ▼
        ┌────────────────────────┐   ┌──────────────────────────────┐
        │ 实时状态 Reducer        │   │ 手账记录器 JournalRecorder    │
        │ → AgentSessionState     │   │ → <userData>/journal/        │
        │ → AgentHub → 桌宠/工作台 │   │   sessions/*.json + state.json│
        └────────────────────────┘   │   （复用 journal-metrics）      │
                                     └──────────────┬───────────────┘
                                                    ▼
                                     JournalService → 手账 UI / 导出 / HTTP
```

核心变化：**把「解析」从「实时监听」与「手账索引」里抽出来，下沉为共享的 AgentDriver 层**；实时与手账都只消费归一化事件。

---

## 3. 核心数据契约

### 3.1 NormalizedEvent（复用并扩展现有 `journal-metrics.applyEvent` 事件）

现有 `journal-metrics.js` 已具备通用事件模型，直接作为统一契约：

| kind | 关键字段 | 说明 |
|---|---|---|
| `meta` | `cwd, sessionId, gitBranch, model?` | 会话/项目元数据 |
| `prompt` | `text, ts, source` | 一轮真实用户提问（开始一个 Turn） |
| `usage` | `key, model, usage{input,output,cacheRead,cacheWrite,thinking}` | 一次模型响应 Token，按 key 去重 |
| `tool_use` | `id, name, input, ts` | 工具开始 |
| `tool_result` | `id, isError, text, ts` | 工具结束 |
| `text` | `text, ts` | 助手回复文字 |
| `stop` | `reason, ts` | 轮次结束（`end_turn` / `turn.finished` / `session.done` 等） |
| `interrupt` | `ts` | 用户打断 |
| `summary` / `reported_cost` / `filtered` | — | 已有能力保留 |

拟新增：

| kind | 关键字段 | 说明 |
|---|---|---|
| `error` | `message, tool?, ts` | 显式错误事件（桥接 `error`、驱动解析到错误行） |
| `todo` | `todos[]` | 结构化待办（桥接 `todo.updated`，替代用 TodoWrite 工具伪装） |
| `activity` | `startAt, endAt, confidence:'low'` | 仅活动时段（L4），在索引器中转为低置信度 Turn/活动段 |

所有事件携带 `ts`（毫秒）；落盘 spool 时再包裹 `{ agent, sessionId, source, confidence, event }`。

### 3.2 SessionDescriptor 与 AgentDriver 接口

新建 `electron/agent/core/`（纯 Node，可被主进程与 `journal-indexer` 共用）：

```
electron/agent/core/
  contracts.js        // 事件/描述符/能力常量
  registry.js         // Agent 注册表（内置 + 自定义 + bridge）
  driver-runner.js    // 增量读文件、游标、截断处理、分片让出
  normalize.js        // 时间/内容/工具描述/补丁行数/Token 归一化
  drivers/
    claude.js
    codex.js
    antigravity.js
    generic.js        // L2 通用数据源（JSONL/JSON/SQLite/Text）
    process-activity.js // L4
```

驱动契约（拟）：

```js
/** @typedef {object} AgentDriver
 *  @property {string} id
 *  @property {number} apiVersion            // 驱动契约版本
 *  @property {number} parserVersion         // 解析逻辑版本（变更时索引器自动重建该来源）
 *  @property {{label:string, color:string, capabilities:Capabilities}} meta
 *  @property {(ctx) => {found:boolean, paths:string[], confidence:string}} detect
 *  @property {(ctx) => SessionFile[]} discover   // 返回待索引/可监听的文件或数据表
 *  @property {(file, cursor) => DriverReader} createReader
 *
 *  DriverReader = {
 *    poll(maxBytes?) : NormalizedEvent[],   // 增量读取（无新数据返回 []）
 *    drain() : NormalizedEvent[],           // 索引器分片读取（预算内）
 *    checkpoint() : object,                 // 可序列化游标（offset / sqlite rowid / hash …）
 *    reset() : void,                        // 文件截断/重写时回滚
 *    liveSnapshot?(meta, now) : Partial<AgentSessionState> // 可选：专用实时状态机
 *  }
 */

/** SessionFile
 *  { sessionId, path|virtualId, projectName?, cwd?, dirName?, format, driverId, mtimeMs, size, meta? }
 */
```

能力声明（能力标签同时驱动设置页展示与「能拿到什么」的预期）：

```js
capabilities = {
  sessions: true, liveProgress: 'stream'|'poll'|'event'|'none',
  tools: true|false, todos: true|false, subagents: true|false,
  tokens: true|false, cost: true|false, approvals: 'event'|'hint'|'none',
  journal: true|false, confidence: 'high'|'medium'|'low'
}
```

实时层适配策略（渐进迁移，不推倒重来）：

- **P0**：注册表先包住现有 5 个实时 Adapter，保持行为不变；Antigravity 的解析器抽成 `drivers/antigravity.js`，同时供实时 Adapter 与手账索引器使用。
- **P1+**：Codex（实时 + 手账共用一个驱动）、自定义数据源、进程活动；Claude 的 `claude-watcher` 较复杂，可最后迁移（保留其专用实时状态机，只把手账解析器接入注册表）。

### 3.3 实时状态映射

所有驱动最终产出统一的 `AgentSessionState`（现有字段不变，新增少量可选字段）：

- `confidence: 'high'|'medium'|'low'`（低置信度不抢占高置信度活跃位：`statusScore` 中 working-low 低于 working-high）
- `sourceKind: 'native'|'custom'|'bridge'|'process'`
- `capabilities`、`focusHint`

`statusScore` 调整建议：高置信度 working 80 > 低置信度 working 45 > done 30，保证只要 Claude/Codex/Antigravity 等有真实会话，进程兜底不会抢活跃位；但没有任何真实会话时，进程兜底仍能驱动桌宠显示「运行中」。

### 3.4 手账记录扩展（`journal-metrics.js`）

现有 SessionRecord 增加可选元数据（向后兼容，旧记录缺省视为 `native/high`）：

```js
{
  ...现有字段,
  sourceKind: 'native' | 'custom' | 'bridge' | 'process',
  driverId: 'claude' | 'codex' | 'antigravity' | 'custom:xxx' | 'bridge',
  confidence: 'high' | 'medium' | 'low',
  turn.synthetic?: true,        // L4 活动段生成的低置信度 turn
  turn.endReason: 'open' | 'next_prompt' | 'end_turn' | 'activity_end' | ...
}
```

- `activity` 事件 → 生成 `synthetic` Turn：`prompt='（活动探测）'`、`turns[].tokens=0`、`activeMs=区间长度`；聚合时与同 Agent 真实 Turn 区间做**并集去重**（重叠部分不重复计时），并在 UI 上带「活动探测」轻标签。
- 手账 UI 的 Agent 筛选、分布、导出均已经按 `rec.agent` 动态生成（`facets.allAgents`、`agentLabelOf`），只要注册表提供标签映射即可自动出现新 Agent；无需重写筛选逻辑。

---

## 4. 采集层设计

### 4.1 Agent 注册表 `core/registry.js`

每个 Agent 一条声明（内置在代码里，也可由用户配置扩展）：

```js
{
  id: 'gemini', label: 'Gemini CLI', color: '#4285f4',
  kind: 'native' | 'custom' | 'bridge' | 'process',
  driverId: 'gemini',
  processPatterns: [...],           // 复用 agent-processes.js 规则
  detectPaths: ['~/.gemini/...'],   // 跨平台（Windows/macOS/Linux）
  defaultEnabled: true,
  capabilities: {...}
}
```

- `/adapters`、设置页卡片、手账数据源卡片、Agent 标签全部由注册表驱动，删除 `task.js` 的 `metaOrder` 硬编码与 `journal-service.js` 中分散的写法。
- 设置项 `settings.agents` 继续按 `agentId` 存储 `{enabled, notify, journal?}`，未在注册表中的新 id 也能被保存（sanitize 改为动态白名单 + id 校验）。

### 4.2 原生驱动（L1）

首批与后续优先级：

| 优先级 | Agent | 数据位置（以当前版本实测为准，驱动内做多候选探测） | 说明 |
|---|---|---|---|
| 已完成 | Claude Code / CC-GUI | `~/.claude/sessions`、`projects/**/*.jsonl` | 现有 watcher + hooks |
| 已完成 | Codex CLI | `~/.codex/sessions/**/*.jsonl` | 现有 Adapter + 手账解析器，合并为一套驱动 |
| **P0** | Antigravity | `~/.gemini/antigravity(-ide)/brain/<id>/.system_generated/logs/transcript_full.jsonl` + `conversation_summaries.db` | 实时 Adapter 已上线；补手账驱动（Token 口径已对齐侧车统计） |
| P3 | Gemini CLI | `~/.gemini/**`（聊天 JSON / JSONL，按版本多候选探测） | 需在目标版本上验证后固化 |
| P3 | Cursor | `~/.cursor/**`（聊天/SQLite，含 WAL 只读副本） | 先做活动/会话探测，再评估内容解析 |
| P3 | OpenCode / Qwen Code / Kimi CLI / Aider / Cline / Trae / Windsurf / Kiro 等 | 各自目录（先做进程活动兜底，再逐版本内置预设） | 优先补齐高频工具；路径以实测为准 |

驱动统一要求：

- 只读；SQLite 用 `readOnly` 打开，失败回退「复制到临时目录 + 读取」；
- 文件按字节偏移增量读取、行/记录去重、截断重写自动回滚（复用 `journal-indexer.js` 现有游标与回滚逻辑）；
- 容错：未知行/未知字段跳过而不抛错；解析器带 `parserVersion`，升级时自动重建对应来源的索引。

### 4.3 通用自定义数据源驱动（L2，覆盖「任意 Agent」）

设置页新增「添加自定义数据源」向导，配置保存到 `settings.journal.customSources[]`：

```json
{
  "id": "my-agent",
  "label": "My Agent",
  "root": "C:\\Users\\me\\.my-agent\\sessions",
  "include": ["**/*.jsonl", "**/*.json", "**/*.db"],
  "exclude": ["**/node_modules/**"],
  "format": "auto",
  "fieldMap": {
    "sessionId": "session_id",
    "timestamp": "ts",
    "role": "role",
    "prompt": "message.content",
    "assistantText": "message.content",
    "model": "model",
    "usage.input": "usage.input_tokens",
    "usage.output": "usage.output_tokens",
    "usage.cacheRead": "usage.cache_read_input_tokens",
    "toolName": "tool.name",
    "toolArgs": "tool.input",
    "toolId": "tool.id"
  },
  "enabled": true,
  "journal": true
}
```

**格式支持**：

1. **JSONL**：逐行 JSON，按字段映射识别 user/assistant/tool/usage/timestamp；无映射时用启发式字段名 + 值形态打分（如 `role` ∈ {user, assistant, tool}、`timestamp` 可解析、`usage` 含 token 字段）。
2. **JSON**：整文件或 `messages[]` / `turns[]` / `chats[]` 数组结构。
3. **SQLite**：`node:sqlite` 只读查询，自动列出表/列，让用户选择消息表与字段；支持自增 `rowid` 作为增量游标。
4. **Markdown / 纯文本**：按 `## User` / `User:` / `Assistant:` 等分隔启发式切轮（仅时长/轮次/正文摘要，无 Token）。
5. **activity（兜底格式）**：无法识别内容结构时，只监听目录修改时间，生成 L4 活动段（不读正文）。

**检测向导流程**（全部本地）：

1. 选择目录 → 只采样最近 N 个、每个 ≤ 1 MB 的文件（或 SQLite 前若干行）做格式识别；
2. 展示「识别到的格式 + 字段映射 + 前 3 条归一化事件预览（脱敏）」；
3. 用户确认后保存；实时监听与手账索引用同一个通用驱动；
4. 每 30 秒热加载新配置（或保存即触发重扫）；支持「测试读取」「立即重扫」「删除来源」。

> 安全边界：只访问用户明确选择的 `root`；不跟随符号链接越界；不读取 `exclude` 命中的目录；预览遵循 `recordPromptText` 脱敏设置。

### 4.4 事件桥接升级（L3）

将现有只进内存的 `/event` 事件持久化为手账事件源：

- **事件 spool**：`<userData>/journal/spool/<YYYY-MM-DD>.jsonl`，每行 `{ts, agent, sessionId, source:'bridge', event}`。
  - `POST /event` 收到事件后：① 仍交给 `BridgeAdapter.ingest()` 驱动实时会话；② 同步 `bridgeToJournalEvents()` 归一化为手账事件追加 spool，并通知 `JournalService` 立即增量入库。
  - 内置事件映射：`prompt.submitted/session.started → prompt`；`tool.started/finished/failed → tool_use/tool_result`；`todo.updated → todo`；`turn.finished/session.done → stop(end_turn)`；`error → error`；`usage.* → usage`（新增可选 `usage` 上报）。
  - 会话结束兜底：桥接会话若在 15 分钟内无新事件，自动补一个 `stop`，避免手账轮次永久 `open`。
- **新接口 `POST /journal/ingest`**（需 `X-Momo-Token`）：接收批量归一化事件 `{agentId, sessionId, source?, events:[NormalizedEvent]}`，供外部 Watcher、插件或企业内自研 Agent 直接入库；同一套归一化与去重逻辑。
- **CLI**：`momo-pet agent-report` 走 `/event`（同步进实时 + 手账）；新增 `momo-pet ingest --agent <id> --session <sid> --file events.jsonl`。
- **MCP Server**：`momo-pet mcp`（stdio），暴露工具 `momo_prompt`、`momo_tool_started`、`momo_tool_finished`、`momo_usage`、`momo_turn_finished`，以及在 `AGENTS.md` 里提供「若检测到 MOMO MCP 工具，请在关键步骤调用」的提示模板；对不支持本地文件解析、但支持 MCP 的 Agent（Cursor、Antigravity、Claude Desktop 类工具等）可作为通用上报通道。
- **现有扩展**：`extensions/doubao-bridge` 已通过 `/event` 上报，升级后自动记入手账。

### 4.5 进程/活动兜底（L4）

- 新增 `ProcessActivityAdapter`（`electron/agent/adapters/process-activity-adapter.js`）：
  - 复用 `agent-processes.js` 的规则表（内置 22 类 + 自定义通配符），周期 4–5 秒轻量检测；
  - 为每个「正在运行的已识别 Agent」维护一个低置信度实时会话：`status: working`、`phaseLabel: '运行中'`、`title: '<Label> 活动'`、`startedAt/lastActivityAt`、`confidence:'low'`；进程退出后转 `done`，2 分钟后从实时列表移除；
  - 可配置为「仅在该 Agent 没有真实会话时显示」（默认，避免和原生会话重复）。
- 手账：同一 Adapter 把起止时间写入 `journal/activity.jsonl`（`{agent, startAt, endAt, host?}`），索引器折叠为低置信度活动段；与真实 Turn 区间取并集去重后计入「有效工作时长（含活动探测）」并在 UI 标注。
- 可选增强（默认关闭、本地）：采样前台窗口标题/进程启动时间估算项目归属；涉及窗口标题隐私，必须显式开启。
- 价值：对 Cursor、Windsurf、Trae、Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Aider 等尚未做原生解析的 Agent，也能做到「打开就开始计时，手账里看得到今天在哪些 Agent 上花了多久」。

---

## 5. 手账索引与双消费

### 5.1 数据流

```text
驱动 Reader ──events──▶ JournalIndexer（现有：游标、分片 budgetMs、截断回滚、finalize）
                          │   ▲
                          │   └─ spool/*.jsonl（bridge / ingest 事件，按偏移增量读取）
                          ▼
                   journal-metrics.applyEvent（现有轮次/去重/Token/费用/文件改动统计）
                          ▼
                   sessions/<key>.json + state.json
                          │
                          ├─▶ JournalService 聚合（overview / sessions / summary / export）
                          └─▶ JournalService 事件推送 → 手账 UI 实时刷新

驱动 Reader / Adapter ──实时状态──▶ AgentHub ──▶ 桌宠 / 工作台
```

### 5.2 索引器改造要点

- `discover()` 改为遍历注册表中启用的来源，每个来源调用 `driver.discover()`；`fileId = driverId + '|' + sha1(path|virtualId)`；`agent` 取注册表 `id`。
- `settings.journal.sources` 从固定三键扩展为 `{ [agentId]: boolean }`，兼容旧键 `claude/codex/bridge`；新增 `journal.customSources`。
- 新增 spool 来源：`discover()` 产出 `spool/YYYY-MM-DD.jsonl`（虚拟文件），由 bridge 归一化驱动读取；当 `/event` 到达时，主进程调用 `journalService.notifyIngest()` 做 500 ms 防抖 `tick()`，实现手账秒级更新。
- `_handleLine` / `_processFile` 不再按 `file.agent === 'codex'` 分支，而是通过 `driver.createReader(file, entry.cursorState)` 读取；`entry` 存 `driverId/cursorState/parserVersion`。
- **去重/优先级规则**（同一 Agent 同一会话同时有原生与桥接数据时）：
  - 会话键规则：`<agent>:<sessionId>`，`sessionId` 由驱动给出；桥接会话若带 `nativeSessionId` 则对齐到原生键，否则独立成一条会话；
  - 归一化事件级去重：同一 `usage.key`（requestRef/message id）只计一次（已有）；
  - Turn 级去重：同一 `promptAt ± 2s` 且文本相同视为同一轮（`applyEvent` 已有 2 秒防抖，保留）。
- 保留期清理、忽略会话、排除项目、`recordPromptText` 脱敏对所有来源统一生效。

### 5.3 指标口径

- 轮次/有效时长/Token/费用沿用现有 `journal-metrics.js` 口径；Antigravity 的 `input_tokens`（未缓存输入）/`cache_read_tokens`（缓存命中）/`output_tokens`（含思考）已与现有 `usage{input, cacheRead, output}` 对齐。
- L4 活动段单独标记 `synthetic/confidence:'low'`：
  - 概览「有效工作时长」= 真实 Turn 区间 ∪ 活动段区间（同一 Agent 内并集），不重复计时；
  - 提问数、Token、费用、成果统计只统计真实 Turn；活动段只贡献时长与活动图；
  - 会话详情中活动段只显示时间线，不显示提问正文；UI 提供「包含活动探测」开关（默认开）。
- `agentLabelOf` 改为查询注册表，未知 id 回退首字母大写。

---

## 6. 配置与 UI

### 6.1 设置数据结构

```js
settings = {
  ...,
  agents: {
    // 已有内置 id 保留默认值；允许任意合法新 id：{ enabled, notify }
    antigravity: { enabled: true, notify: true },
    'my-agent': { enabled: true, notify: true }       // 动态新增
  },
  journal: {
    enabled: true,
    sources: { claude: true, codex: true, antigravity: true, bridge: true }, // 键为 agentId
    customSources: [ /* 见 4.3 */ ],
    recordPromptText: true,
    retentionDays: 365,
    processActivity: { enabled: true, showLive: true, journal: true } // 新增
  }
}
```

### 6.2 设置页「Agent 接入」重构

- 卡片列表由注册表 + `/adapters` 动态生成：
  - 状态：已发现 / 未发现 / 仅桥接 / 仅进程活动；
  - 能力标签：实时会话、工具/步骤、Token、手账、审批；
  - 路径（最多 3 条）；
  - 开关：`在桌宠与工作台中显示`、`等待确认时提醒我`、`记入手账`；
  - 操作：「测试读取」（展示最近一条归一化事件预览）、「重新检测」。
- 「添加自定义数据源」向导（L2）：选目录 → 自动探测 → 预览 → 保存。
- 「事件上报 / MCP」折叠区：保留 `agent-report` 示例，增加 `/journal/ingest` 与 `momo-pet mcp` 说明。

### 6.3 手账设置与筛选

- 手账设置中的「数据来源」卡片改为动态列表（每个注册来源一张：启用开关、已索引会话数、检测状态、路径），`bridge` 卡片从「预留/未支持」变为真实可用。
- 手账顶部 Agent 筛选胶囊已由 `facets.allAgents` 动态生成，无需改逻辑；标签用注册表名称；新增「活动探测」置信度标签样式。
- 首次引导（Welcome Step 2）体检结果展示来源清单与一键启用；新增一句「没找到你的 Agent？可添加数据目录或接入事件桥接」。

---

## 7. 扩展机制（可选，P4）

- **声明式优先**：L2 自定义数据源覆盖绝大多数未知文本/JSON 日志，无需写代码。
- **本地驱动插件**：`<userData>/plugins/<id>/manifest.json` + `driver.js`：
  - `manifest` 声明 `apiVersion`、`displayName`、`paths`（允许访问的根目录白名单）、`capabilities`；
  - 主进程以独立 `worker_threads`/子进程加载，`fs` 通过受限桥接 API（只读白名单目录），默认不启用，安装时明确提示来源；
  - 与内置驱动共用契约与索引器，插件更新仅重建其来源的索引。
- 安全提示：插件执行任意代码，必须由用户显式安装并展示权限清单；官方分发走签名/校验和。

---

## 8. 性能、可靠性与隐私

| 维度 | 措施 |
|---|---|
| 实时开销 | 文件按偏移增量读；每个来源轮询间隔可配（原生 0.5–1.2 s，进程 4–5 s，自定义默认 2 s）；目录扫描结果短 TTL 缓存；SQLite 只读复用连接、失败退避 |
| 手账索引 | 沿用 `budgetMs=25` 分片让出事件循环、单文件 CHUNK 1 MB、超长行跳过；只在文件 size/mtime 变化时读取 |
| 正确性 | 游标落盘（原子写）；文件截断/重写回滚重读；解析器 `parserVersion` 版本化；异常行隔离 |
| 隐私 | 只读；只扫描用户指定/内置已知目录；`recordPromptText=false` 时所有来源只存摘要；插件路径白名单；所有数据仅本机；`/journal/ingest` 需本地 Token，`/event` 维持仅本机 CORS 策略 |
| 可逆 | 自定义来源、插件、事件 spool 均可单独删除；`uninstall --purge` 清理全部索引与 spool |

---

## 9. 实施路线图

### P0 · 统一契约 + 桥接落手账 + Antigravity 入手账（1–2 天）

- 新建 `electron/agent/core/`：`contracts.js`、`registry.js`（先包住现有 5 个 Adapter）、`driver-runner.js`。
- 抽出 Antigravity 的 transcript 解析为共享驱动；实时 Adapter 改为消费驱动；`journal-indexer` 增加 Antigravity 来源（`transcript_full.jsonl` + 摘要库元数据）。
- `/event` 事件归一化并写入 `journal/spool`，`/journal/ingest`（Token）落地；`journal-service` 增加 `notifyIngest()` 防抖刷新；`bridge` 来源卡片变为真实。
- `settings.journal.sources` 支持 `antigravity` 等动态键；UI 手账设置来源列表动态化；`agentLabelOf` 查注册表。
- 验收：Antigravity 对话出现在手账（提问/工具/Token/时长/日期筛选/搜索/导出）；通过 `agent-report --agent my-agent ...` 上报的会话在 2 秒内出现在手账并可按 Agent 筛选。
- 测试：新增 `test-journal` 的 Antigravity 夹具与 bridge spool 夹具；`test-journal-ui` 增加筛选 bridge 会话；现有测试全通过。

### P1 · 注册表化 + 动态 UI + 进程活动兜底（2–3 天）

- `registry.js` 接入全部内置 Agent 与进程规则；`task.js` 设置页 Agent 卡片、手账来源卡片改为动态渲染；`settings.agents` 支持任意 id。
- `ProcessActivityAdapter` + `journal/activity.jsonl` 低置信度活动段 + 并集去重；`statusScore` 低置信度规则。
- 首次引导/体检来源列表更新。
- 验收：仅运行 Cursor/Gemini CLI 等未做原生解析的 Agent 时，桌宠显示「运行中（活动探测）」，手账出现对应 Agent 的低置信度活动时段且不重复计时。
- 测试：进程活动 Adapter 单测（启动/退出/低置信度不抢活跃位）、活动段去重指标单测。

### P2 · 通用自定义数据源（3–5 天）

- `drivers/generic.js`：JSONL / JSON / SQLite / Markdown / activity 格式；字段映射与启发式探测；测试预览。
- 设置向导 UI（选目录 → 自动探测 → 预览 3 条事件 → 保存）；自定义来源列表管理（测试/重扫/删除）。
- 实时 + 手账双消费同一个通用驱动。
- 验收：用户手头任意结构化日志（JSONL/JSON/SQLite）的 Agent 目录，3 步配置后即可实时显示会话并在手账中筛选统计；文本日志至少可记轮次与时长。
- 测试：合成夹具覆盖 4 种格式、字段映射缺失容错、截断/轮转、预览脱敏；Electron UI 向导测试。

### P3 · 更多内置驱动 + MCP/ingest 上报（3–5 天）

- 逐个验证并内置：Gemini CLI、Cursor、OpenCode、Qwen Code、Kimi CLI、Aider、Cline 等（先探测路径/格式，再实现；不稳定格式标记 `confidence:'medium'`）。
- `momo-pet mcp` MCP Server 与 `AGENTS.md` 模板；`momo-pet ingest` CLI。
- 验收：主流 Agent 至少 L1/L2/L4 三选一可用；支持 MCP 的 Agent 可按模板主动上报并出现在实时 + 手账。
- 测试：每个内置驱动一套 `scripts/fixtures/agents/<id>/` 夹具 + 驱动契约共用测试。

### P4 · 插件 SDK（可选）

- 插件 manifest、受限只读 API、安装/权限提示、示例插件与文档；社区可按契约贡献驱动。

---

## 10. 测试与夹具策略

- **驱动契约测试**（新 `scripts/test-driver-contract.js`）：同一组场景跑每个驱动/格式——
  `prompt → usage → tool_use → tool_result → text → stop → 第二轮提问 → 文件截断重写 → 坏行 → 空文件`，断言：
  1. 实时 `getState()` 的 status/phase/tokens/elapsed 正确；
  2. 手账 `applyEvent` 后 turn 数、activeMs、tokens、费用、文件改动与实时状态一致；
  3. 重复 `poll()` 不重复计数、重启后从游标续读结果不变。
- **夹具目录**：`scripts/fixtures/agents/<driverId>/`（JSONL / JSON / SQLite 生成脚本），测试临时目录拼接，不依赖本机真实数据；测试环境通过 `MOMO_*_DIR` 隔离（沿用当前 `MOMO_CLAUDE_DIR` / `MOMO_CODEX_DIR` / `MOMO_ANTIGRAVITY_DIR` 做法，新增 `MOMO_USER_DATA` 隔离 spool）。
- **UI 测试**：设置页动态 Agent 卡片与自定义数据源向导（Playwright Electron）、手账 Agent 筛选包含自定义来源。
- **回归**：现有全部单测 / UI 测试 / 冒烟测试保持通过；`PARSER_VERSION` 变化触发索引重建的升级路径被测试覆盖。

---

## 11. 风险与取舍

| 风险 | 应对 |
|---|---|
| 闭源 Agent 数据格式随版本变化 | 驱动容错 + `parserVersion` + 多候选路径 + 失败降级为 L4 活动探测；不稳定来源标低置信度 |
| 自定义数据源配置复杂 | 自动探测 + 预览 + 提供常用预设；先覆盖 JSONL/JSON/SQLite，文本仅做基础能力 |
| 同一 Agent 原生与桥接重复记录 | 会话键对齐规则 + 事件/Turn 级去重 + UI 标注来源；允许用户在设置里停用其一 |
| 进程活动误报（常驻后台进程） | 仅对前台/活跃进程或最近有窗口活动的进程计时？P1 先按进程存在计时并标注低置信度、可关闭；后续加「仅在窗口聚焦/有文件变更时计时」 |
| 插件安全 | 声明式优先；JS 插件默认关闭、路径白名单、独立线程、权限提示 |
| 手账实时性 vs 性能 | spool 增量 + 500 ms 防抖 tick；大文件分片让出；不改变现有 budgetMs 机制 |
| 隐私 | 只读、本地、路径白名单、正文脱敏统一生效；窗口标题采样默认关闭 |

---

## 12. 代码落点清单

| 文件/目录 | 改动 |
|---|---|
| `electron/agent/core/*`（新） | 契约、注册表、驱动运行器、内置/通用/进程驱动 |
| `electron/agent/adapters/antigravity-adapter.js` | 解析器抽到共享驱动，Adapter 只保留实时映射 |
| `electron/agent/adapters/codex-adapter.js` / `workbuddy-adapter.js` / `probe-adapters.js` | 逐步迁移到注册表与共享驱动 |
| `electron/agent/agent-hub.js` | 按注册表构建 Adapter 列表；动态启用/停用；低置信度评分规则 |
| `electron/agent/agent-processes.js` | 供 `ProcessActivityAdapter` 复用；可选补充进程启动时间 |
| `electron/journal/journal-parsers.js` / `journal-indexer.js` | 驱动化 `discover()` 与 `_handleLine`；spool 来源；`parserVersion` |
| `electron/journal/journal-metrics.js` | `error`/`todo`/`activity` 事件；低置信度 Turn 与并集去重；session 元数据 |
| `electron/journal/journal-service.js` | `notifyIngest()`；动态来源 `sourceInfo`；`agentLabelOf` 查注册表 |
| `electron/main.js` | `/event` 写 spool；新增 `/journal/ingest`；可选 `momo-pet mcp` 入口 |
| `electron/settings-store.js` | `journal.sources` 动态键、`customSources`、`processActivity` |
| `src/task/task.js` / `journal.js` / `index.html` / `css` | 动态 Agent 卡片、自定义数据源向导、动态手账来源列表、置信度标签 |
| `src/shared/locales.js` | 新增文案与英文翻译 |
| `scripts/fixtures/agents/*`、`scripts/test-*.js` | 契约测试、各驱动夹具、UI 测试 |
| `README.md` / `README.en.md` / `docs/AGENTS.md` / `docs/ARCHITECTURE.md` / `docs/CHANGELOG.md` | 更新支持矩阵与接入说明 |

---

## 13. 推荐起步顺序

若按投入产出排序：**P0 → P1 → P2 → P3**。

- 做完 **P0**：手账立刻支持 Antigravity，且任何能发 `/event` 的 Agent 都能实时 + 记入手账（「桥接事件」不再是空转）。
- 再做 **P1**：设置页与筛选完全动态，未适配的 Agent 也能被进程活动兜底记录时长。
- 再做 **P2**：任意结构化日志目录经向导即可接入，基本兑现「识别任何 Agent 的数据」。
- **P3** 持续补齐主流工具的零配置原生驱动与 MCP 上报。
