# Agent 接入与本地桥接协议

## 支持矩阵

| Agent | 运行时接入 | 配置方式 | 能力 |
|---|---|---|---|
| Claude Code / CC-GUI | 只读 `~/.claude/sessions/*.json` 与 `~/.claude/projects/**/*.jsonl` 增量解析 | 可选 `momo-pet hooks install`（`PermissionRequest` 审批转发 + `SessionStart` 拉起桌宠） | 进度、工具、子代理、Token/费用、审批 |
| Codex CLI | 只读 `~/.codex/sessions/**/*.jsonl` | 零配置；`MOMO_CODEX_DIR` 可覆盖目录 | 进度、工具、Token/费用、启发式审批 |
| WorkBuddy | 探测 `~/WorkBuddy-cd/*/.workbuddy`（`MOMO_WORKBUDDY_ROOT` 覆盖） | 零配置或 `momo-pet report` / `/event` | 低置信度活动探测 |
| Antigravity | 只读 `~/.gemini/antigravity` 与 `~/.gemini/antigravity-ide` 的对话 transcript（`brain/<会话id>/.system_generated/logs/transcript_full.jsonl`）与 `conversation_summaries.db`（`MOMO_ANTIGRAVITY_DIR` 覆盖） | 零配置；审批等额外事件可用 `momo-pet agent-report --agent antigravity ...` | 进度、工具、Token/费用、标题与工作区 |
| 豆包网页端 | `extensions/doubao-bridge` 浏览器扩展 | 手动在浏览器加载该目录 | 会话状态上报 |
| 任意 CLI / 脚本 | 本地 HTTP 桥接 + CLI | 见下 | 进度、状态、事件 |

## 本地 HTTP 桥

桌宠运行时在 `127.0.0.1:47321`（可在设置中修改，环境变量 `MOMO_BRIDGE_PORT` 可覆盖）提供本地 HTTP 接口：

| 方法 | 路径 | 认证 | 说明 |
|---|---|---|---|
| GET | `/health` | 否 | 健康检查 |
| GET | `/state` | 否 | 当前合并后的工作状态 |
| GET | `/sessions` | 否 | 多会话列表 |
| GET | `/approvals` | 否 | 待处理 / 历史审批 |
| POST | `/task`、`/report` | 否 | 手动 / 外部进度汇报 |
| POST | `/event` | 否 | 通用 Agent 事件上报（多会话） |
| POST | `/approval/request` | `X-Momo-Token` | 发起审批并长轮询等待决定 |
| POST | `/approval/decision` | `X-Momo-Token` | 提交审批决定 |

Token 保存在 `<userData>/bridge-token.txt`。CORS 默认只允许 `localhost` / `127.0.0.1`、`file://`、`chrome-extension://` 与豆包网页端来源；可在设置中关闭严格模式（不建议）。

### 示例：手动汇报进度

```bash
curl -X POST http://127.0.0.1:47321/task \
  -H "Content-Type: application/json" \
  -d '{"title":"整理周报","phase":"汇总数据","progress":45,"status":"working"}'
```

### 示例：通用事件上报

```bash
# 提交提示词
momo-pet agent-report --agent workbuddy --session wb-1 --type prompt.submitted --title "整理会议纪要"
# 工具开始 / 结束
momo-pet agent-report --agent workbuddy --session wb-1 --type tool.started --tool Edit --detail 会议纪要.md
momo-pet agent-report --agent workbuddy --session wb-1 --type tool.finished --id <上一个id>
# 待办更新
momo-pet agent-report --agent doubao --session db-1 --type todo.updated \
  --todos '[{"content":"整理","status":"completed"},{"content":"输出","status":"in_progress"}]'
# 审批事件
momo-pet agent-report --agent antigravity --session ag-1 --type approval.requested --title "允许运行 npm test"
momo-pet agent-report --agent antigravity --session ag-1 --type approval.resolved
# 查看
momo-pet agent-report --sessions
momo-pet agent-report --adapters
```

源码方式中 `momo-pet` 可替换为 `node bin/momo-pet.js`。

## 启动联动（任意 Agent 通用）

```bash
momo-pet ensure [--agent <id>] [--dry-run]
```

- 桌宠已在运行：直接返回
- 未运行：以 detached 方式拉起桌宠（受设置中「Agent 启动联动 / 自动显示」开关控制）
- 任何异常都会快速返回，不阻塞调用方

把这行命令放进任意 Agent 的启动脚本、Shell alias 或 Hook 中即可实现「打开 Agent 自动出现桌宠」。Claude Code 可通过 `momo-pet hooks install` 自动写入 `SessionStart` Hook。

## Claude Hook 说明

`momo-pet hooks install` 向 `~/.claude/settings.json` 追加：

- `PermissionRequest`：携带本地 Token 向 `/approval/request` 长轮询；用户在桌宠上选择允许/拒绝后输出对应 Hook 结果；超时、连接失败或非法响应时不输出任何内容，交回 Claude 原生确认窗口
- `SessionStart`：调用启动器 `--ensure-pet`，桌宠未运行时自动拉起

Hook 命令指向稳定启动器 `<userData>/bin/momo-hook.cmd`（POSIX：`momo-hook`），其内部以 `ELECTRON_RUN_AS_NODE=1` 运行 Electron 自带的 Node 运行时，因此**无需系统安装 node**，升级或移动程序目录后也无需修改 `settings.json`。

卸载：`momo-pet hooks uninstall`（只移除包含 MOMO 标记的条目）。

## 运行时适配器（开发者）

- 适配器位于 `electron/agent/adapters/`：`codex-adapter.js`、`workbuddy-adapter.js`、`bridge-adapter.js`、`probe-adapters.js`，由 `electron/agent/agent-hub.js` 统一聚合并输出会话列表
- Claude 监听器在 `electron/claude-watcher.js`
- 进程探测在 `electron/agent-processes.js`（内置进程名清单 + node/python 等运行时命令行匹配 + 自定义通配符）
- 新适配器需导出 `info()`、会话状态与 `start()/stop()`，并在 `agent-hub.js` 注册
