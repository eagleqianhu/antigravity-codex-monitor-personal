---
name: install-antigravity-codex-monitor
description: Automated deployment, verification, and uninstallation contract for the Antigravity Codex Monitor native MCP App plugin (Windows, macOS, Linux).
---

# Antigravity Codex Monitor — AI Agent 部署契约

本文件面向执行自动安装的 AI Agent（Antigravity / Claude Code / Codex / Cursor 等）。仓库内已预编译单文件前端 `plugin/ui/app.html`，**最终用户安装全程无需 Node.js / npm**，只需 Python 3.10+（含 **`mcp<2`**，如 `mcp==1.30.0`，因 `mcp>=2.0` 移除了 `mcp.server.fastmcp`）与本机已安装的官方 OpenAI Codex CLI。

## Step 1：前置环境诊断

在仓库根目录执行：

```bash
python3 install.py doctor --json
# Windows 若 python3 不可用，改用 python 或 py -3：
python install.py doctor --json
```

重点检查输出字段：
1. `python`：是否自动找到了已安装 `mcp<2`（`mcp.server.fastmcp`）的 Python 解释器。
   - 若为 `null`：先确认本机是否有 Python 3.10+（若无，Windows 可用 `winget install Python.Python.3.12` 安装），并在目标 Python 环境中执行 `pip install "mcp<2"`（不要装 `mcp>=2.0`），然后用 `--python "<path>"` 指定该解释器。
2. `codex`：是否检测到本机官方 `codex` CLI。
   - 若为 `null`：Windows 也可检查 `OpenAI.Codex` WindowsApps 安装目录或 `~/.codex/.sandbox-bin/codex.exe`；若均未安装，提示用户安装官方 OpenAI Codex CLI / Codex Desktop 并完成 `codex login`。
3. `standalone_skill_conflict`：若为 `true`，说明用户本机已存在独立的 `~/.gemini/config/skills/codex-worker`。安装器不会覆盖它；告知用户如有需要可自行移除旧的独立目录以统一使用插件内嵌版本。

## Step 2：安装插件与全局委派规则

```bash
python install.py install --json
# 如需显式指定 Python 解释器或强制覆盖升级：
python install.py install --python "<PYTHON_EXE_PATH>" --force --json
```

安装器会：
- 将自包含插件目录 `plugin/` 安装至 `~/.gemini/config/plugins/antigravity-codex-monitor/`；
- 生成指向已验证 Python 绝对路径的 `mcp_config.json`（不写死任何开发者个人路径）；
- 在 macOS / Linux 下自动为 `scripts/run-codex.sh` 赋予可执行权限。

同时建议将 `examples/codex-delegation-rule.md` 复制到 `~/.gemini/config/rules/codex-delegation.md`，使 Antigravity 在所有对话中默认启用 `codex-worker` 协作规则：
- Windows (PowerShell): `New-Item -ItemType Directory "$env:USERPROFILE\.gemini\config\rules" -Force | Out-Null; Copy-Item "examples\codex-delegation-rule.md" "$env:USERPROFILE\.gemini\config\rules\codex-delegation.md" -Force`
- macOS / Linux: `mkdir -p ~/.gemini/config/rules && cp examples/codex-delegation-rule.md ~/.gemini/config/rules/codex-delegation.md`

## Step 3：真实 MCP 握手验收

```bash
python install.py verify --json
```

确认返回：
- `"verified": true`
- `"html_bytes"` > 0 且小于 10 MiB
- `"tools"` 包含 `"open_codex_monitor"`、`"get_codex_state"`、`"select_codex_thread"`、`"set_codex_model"`、`"manage_codex_project"`、`"manage_codex_thread"`、`"stop_codex_task"`

## Step 4：启用与交付指引

- Antigravity 会自动发现 `~/.gemini/config/plugins/antigravity-codex-monitor/`（如果当前运行会话尚未加载新 MCP 工具，引导用户在 `[antigravity-codex-monitor](customization://antigravity-codex-monitor)` 开关重开一次或重启 Antigravity 后新开对话）。

## 卸载

```bash
python install.py uninstall --json
```

仅移除 `~/.gemini/config/plugins/antigravity-codex-monitor/`，绝不触碰用户的 `~/.codex/` 会话日志或项目代码。
