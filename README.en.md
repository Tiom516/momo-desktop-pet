# MOMO Desktop Pet · Desktop Pet for AI Agents

> ✨ A 3D chibi desktop companion for AI coding agents: live progress for Claude Code / Codex / WorkBuddy, approvals right on your desktop, AI task summaries, a focus timer, system health alerts — and 6 original characters with 18 skins.

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://github.com/Tiom516/momo-desktop-pet/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/momo-desktop-pet.svg)](https://www.npmjs.com/package/momo-desktop-pet)
[![Node](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#platform-support)
[![GitHub release](https://img.shields.io/github/v/release/Tiom516/momo-desktop-pet)](https://github.com/Tiom516/momo-desktop-pet/releases)
[![GitHub stars](https://img.shields.io/github/stars/Tiom516/momo-desktop-pet?style=social)](https://github.com/Tiom516/momo-desktop-pet/stargazers)

**English** | [简体中文](https://github.com/Tiom516/momo-desktop-pet/blob/main/README.md) | [Quick Start](#quick-start) | [Supported Agents](#supported-agents) | [Docs](#documentation)

![MOMO Desktop Pet demo](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/demo.gif)

![MOMO Desktop Pet](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/pet-main.webp)

## What is MOMO?

**MOMO Desktop Pet** is an Electron-based **desktop companion + live workspace for AI coding agents**. It does more than sit on your screen:

- **👀 See progress at a glance** — a task pill above the pet shows the current task, phase and percentage; phase changes, tool calls, waiting states, errors and completion each get their own expressions, animations and particles.
- **🛡️ Approve from your desktop** — Claude Code `PermissionRequest` prompts pop up right on the pet. Click Allow or Deny (high-risk commands require a second click); on timeout or error it falls back to the native prompt so your agent is never blocked.
- **⏰ Stay healthy** — health alerts for CPU / memory / disk / temperature, plus sedentary and eye-care reminders.
- **🐾 Enjoy the company** — 6 original 3D chibi characters × 18 skins, left-click for 6 moods, right-click to pat, feed candy, chat, dance, nap or cheer; import a sprite to create your own character.
- **🧠 Ask anything** — built-in AI chat with live work context; once a task finishes, MOMO writes a structured summary (headline / overview / changes / decisions / risks / follow-ups).
- **📊 Live workspace** — steps, tool logs, deliverables, multi-session panel, system health, approval center, focus timer, health alerts and a 7-tab settings center.
- **⚡ Install in one go** — one `npm` command plus "follow AGENTS.md and install MOMO" lets your AI agent handle dependencies, hooks, diagnostics and launch for you.

It has three layers: **the pet** (transparent always-on-top window with the character, actions and bubbles), **the live workspace** (steps / logs / sessions / health / approvals / settings), and **the integration layer** (read-only session listeners, hook bridge, local HTTP bridge and CLI). All runtime data stays in your local user data folder; the repository directory is never polluted.

### Who is it for?

- Developers using **Claude Code / Codex CLI / WorkBuddy** who want to know what their agent is doing and how many tokens it burned;
- People who prefer approving agent permissions from a desktop card instead of switching back to the terminal;
- Anyone who enjoys **desktop pets, original characters and skins**;
- Heavy computer users who need **pomodoro, sedentary / eye-care reminders and system health alerts**.

### Design principles

| Principle | How it works |
|---|---|
| **Non-invasive** | Reads session files only; changes no agent config by default. Hooks are backed up before install and only touch MOMO's own entries. |
| **Local first** | No account, no telemetry. API keys are encrypted by the OS and only used in the main process. |
| **Reversible** | `momo-pet setup` records `setup-manifest.json`; `momo-pet uninstall` removes only MOMO entries. |
| **Lightweight** | A single low-frequency Motion Clock drives ambient motion, with automatic eco downgrade; the workspace is lazy-loaded and system metrics are sampled on demand. |
| **Cross-platform** | Full support on Windows, supported on macOS, degraded mode on Linux; `paths.js` centralizes paths and the hook launcher. |

## Features

### 6 original characters × 18 skins

MOMO, Taotao, Ache, Yunbao, Ruirui and Naitang — each with an original 3D chibi sprite, 3 switchable skins, character lines and a layered rig micro-motion system. Switching takes effect instantly with no restart; custom characters can be imported from a single sprite.

| Characters & skins | Night skin |
|---|---|
| ![Characters](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/task-characters.webp) | ![Night skin](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/skin-night.webp) |

### Interaction

- **Left click**: cycles 6 moods with a playful bubble.
- **Right click**: pat, feed candy, chat, dance, nap, cheer — each with keyframes, expressions, lines and particles.
- **Drag & resize**: drag to move; resize handle from 20% to 150% (CSS scale, fixed window).
- **Chat panel**: local rule-based replies without AI; streaming model replies with live task context once configured.
- **Click-through transparency**: transparent areas never block desktop clicks.
- **Tray resident**: hide to tray, bring back, reset position/size, or quit.

![Pet menu](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/pet-menu.webp)

### Live workspace

| Module | Capability |
|---|---|
| Current task hero | Progress ring, task title, source agent, phase, elapsed/ETA, pause/resume |
| Steps & logs | Completed / active / pending steps, live tool log, subagent activity |
| Deliverables | Files changed or generated in this task |
| Multi-session panel | All active Claude / Codex / WorkBuddy / bridge sessions; pin, follow, focus agent window |
| System health | CPU overall + per-core, memory, disk, temperature (Windows), health score |
| Approval center | Pending and history approvals with risk labels |
| AI summary card | Structured summary after completion: headline, overview, changes, decisions, risks, follow-ups |
| Focus card | Pomodoro controls and 7-day stats |
| Health alerts | Active alerts, snooze, dismiss, test |
| Settings center | 7 tabs: General, Agents, Notifications & Approvals, AI Assistant, Health Alerts, Focus Timer, Advanced & Privacy |
| Character gallery | 6 built-in characters, 18 skins, custom character import |

| Live workspace | AI settings |
|---|---|
| ![Workspace](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/task-workspace.webp) | ![AI settings](https://raw.githubusercontent.com/Tiom516/momo-desktop-pet/main/docs/images/settings-ai.webp) |

### AI chat & summaries

- OpenAI-compatible, Anthropic and local Ollama endpoints with custom base URL and model; auto-detects local **CC Switch** proxies.
- Daily usage limits, conversation history, summary cache, streaming output and cancellation.
- API keys are encrypted with Electron `safeStorage` (OS keychain / DPAPI), used only in the main process and never exposed to the renderer.

### Focus timer & health alerts

- Pomodoro (focus / short break / long break, defaults 25 / 5 / 15 min, long break every 4 rounds), sedentary and eye-care reminders.
- Optionally follows agent work state to start or pause automatically; 7-day statistics persisted locally.
- Rule engine with sustained thresholds, hysteresis, cooldown and quiet hours; temperature sampling via PowerShell on Windows, gracefully unavailable elsewhere.

## Supported Agents

| Agent | Integration | Config needed | Capabilities |
|---|---|---|---|
| **Claude Code / CC-GUI** | Read-only `~/.claude/sessions/*.json` + `projects/**/*.jsonl` incremental transcript parser | Zero-config progress; optional hooks for approvals + auto-launch | Phases, tools, todos, subagents, errors, tokens/cost, compact filtering, idle turn fallback, approval loop |
| **Codex CLI** | Read-only `~/.codex/sessions/**/*.jsonl` (`MOMO_CODEX_DIR` override) | None | Progress, tools, tokens/cost, heuristic weak hints |
| **WorkBuddy** | `~/WorkBuddy-cd/*/.workbuddy` probe (`MOMO_WORKBUDDY_ROOT` override) + HTTP bridge | None or reporting script | Low-confidence activity detection; `momo-pet report` / `/event` recommended |
| **Antigravity** | Read-only parse of `~/.gemini/antigravity` and `~/.gemini/antigravity-ide` conversation transcripts (`brain/<id>/.system_generated/logs/transcript_full.jsonl`) + summary DB `conversation_summaries.db` (`MOMO_ANTIGRAVITY_DIR` override) | Zero config; optional `momo-pet agent-report --agent antigravity ...` for extra events | Task title & workspace, current tool/phase, tokens/cost, completion; legacy `.pb` conversations are not parsed |
| **Doubao (web)** | Browser extension [`extensions/doubao-bridge`](https://github.com/Tiom516/momo-desktop-pet/tree/main/extensions/doubao-bridge) (Chrome/Edge MV3) | Manual extension load | Reports web conversation state to the local bridge |
| **Any CLI / agent** | `momo-pet ensure` + `momo-pet report` / HTTP bridge (`/task`, `/event`) | One command | Progress, phases, logs, deliverables, multi-session events |

### Approval loop (Claude Code)

1. `momo-pet hooks install` appends `PermissionRequest` and `SessionStart` hooks to `~/.claude/settings.json` (auto backup, idempotent, only touches MOMO entries).
2. On `PermissionRequest`, `hook-bridge.js` long-polls `127.0.0.1:47321/approval/request` with the local token.
3. The pet shows an approval bar; your Allow / Deny decision returns to Claude. High-risk commands require confirmation.
4. On timeout (default 25s) or any error, the hook exits quickly without output so Claude falls back to its native prompt — it never blocks or bypasses permissions.
5. Hook commands point to a stable launcher (`momo-hook.cmd` / `momo-hook`) that runs Electron's bundled Node runtime — no system Node required, and the launcher self-heals after upgrades.

### Auto-launch

- Claude Code `SessionStart` hook calls `--ensure-pet`; any other agent can run `momo-pet ensure` in its start script.
- Optional login background watcher (Windows Startup VBS / macOS LaunchAgent / Linux XDG autostart) launches MOMO when an agent appears. Can be disabled in settings.

## Quick Start

### 1. Let your AI agent install it (recommended)

Clone the repo, then tell your AI agent (Claude Code, Codex, Cursor, …):

> Follow AGENTS.md to install and configure MOMO Desktop Pet for me.

The agent runs `npm install` → `npm run doctor` → `npm run setup -- --yes` → launch and verify, then reports every change. All changes are recorded in `setup-manifest.json` and can be undone with one command.

### 2. Manual install

Requires [Node.js](https://nodejs.org) >= 22.12 (required by Electron 45 install scripts).

```bash
git clone https://github.com/Tiom516/momo-desktop-pet.git
cd momo-desktop-pet
npm install          # downloads Electron (~100MB)
npm run doctor       # environment check
npm run setup        # interactive setup (Claude hooks / login watcher optional)
npm start            # launch
```

Electron download slow in mainland China:

```bash
# bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
# PowerShell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; npm install
```

### 3. Global npm install

```bash
npm install -g momo-desktop-pet
momo-pet setup
momo-pet start
```

### 4. Installers

Download Windows / macOS / Linux builds from [GitHub Releases](https://github.com/Tiom516/momo-desktop-pet/releases). After first launch, open the workspace → Settings to install the Claude hook and login watcher in one click.

> Full guide, FAQ and uninstall steps: [docs/INSTALL.md](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/INSTALL.md).

## Commands

```text
momo-pet start [--detach]                   Launch MOMO
momo-pet setup [--yes] [--dry-run] [--json] Detect & configure (hooks / autostart / launcher)
momo-pet doctor [--json]                    Environment diagnostics
momo-pet hooks status|install|uninstall     Manage Claude Code hooks
momo-pet ensure                             Launch MOMO in background if not running
momo-pet report --title "..." --progress 45 --status working   External progress reporting
momo-pet agent-report --agent <id> ...      Generic agent event reporting
momo-pet uninstall [--purge] [--yes]        Remove hooks / autostart / launcher
```

`setup --yes` writes the user data folder and bridge token, generates the stable hook launcher, installs Claude hooks if Claude Code is detected, and **does not enable login autostart** unless `--startup` is passed. Claude settings are backed up first and only MOMO entries are added or removed; repeated runs are idempotent.

## Platform Support

| Platform | Status | Notes |
|---|---|---|
| Windows 10/11 | Full | Approvals, login autostart (VBS), temperature sensor, window focus |
| macOS | Supported | Transparent window, hooks, LaunchAgent autostart, window focus; temperature unavailable |
| Linux | Degraded | Runs, hooks, XDG autostart, CLI reporting; transparency depends on compositor; temperature unavailable |

## Privacy & Security

- No telemetry, no account, no MOMO servers.
- Read-only access to local agent session files; network requests to a model provider happen only after you configure AI.
- API keys encrypted locally via Electron `safeStorage`, never entering the renderer.
- Local HTTP bridge binds to `127.0.0.1:47321` only; approval endpoints require a token and CORS is restricted.
- Update checks are manual by default (optional opt-in in settings) and only contact the public GitHub Releases API.
- Details: [SECURITY.md](https://github.com/Tiom516/momo-desktop-pet/blob/main/SECURITY.md) · [docs/PRIVACY.md](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/PRIVACY.md)

## Documentation

- [Install & Uninstall](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/INSTALL.md)
- [Agent Integration & Bridge Protocol](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/AGENTS.md)
- [Architecture](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/ARCHITECTURE.md)
- [FAQ](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/FAQ.md)
- [Changelog](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/CHANGELOG.md)
- [Roadmap](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/ROADMAP.md)
- [Privacy](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/PRIVACY.md)

## Development

```bash
npm run test:unit      # watcher / hub / characters / cli / i18n / promotion / features unit tests
npm run smoke          # Electron smoke test (isolated temp data)
npm run test:electron  # Electron real-interaction UI test
npm run test:packaged  # packaged build structure check + Windows smoke
npm test               # all unit + Electron UI tests
npm run demo           # demo mode: plays progress / approval / completion without a real agent
npm run preview        # browser demo mode (no Electron)
```

## License

[MIT](https://github.com/Tiom516/momo-desktop-pet/blob/main/LICENSE). Character art and skins are original works by the author, released under MIT; third-party notices in [docs/THIRD-PARTY.md](https://github.com/Tiom516/momo-desktop-pet/blob/main/docs/THIRD-PARTY.md).
