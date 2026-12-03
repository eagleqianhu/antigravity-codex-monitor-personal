# antigravity × codex (Personal Fork of antigravity-codex-monitor)

[简体中文](./README.md) · **English**

> [!IMPORTANT]
> **Original Project Attribution & Disclaimer**  
> - **Original Project**: `Lyl101010/antigravity-codex-monitor`  
> - **Original URL**: https://github.com/Lyl101010/antigravity-codex-monitor  
> - **Notice**: This repository is a **personal modified version** (displayed as `antigravity × codex`) built on top of the original project above. It is shared as-is for personal use only—**no warranty and no responsibility for any bugs or issues**. For the upstream release, please visit [Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor).

For detailed project introduction, architecture, and documentation, please refer to the original project: [Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor).

## Changelog (v1.4)

> Integrates all 10 **Antigravity × GPT / Codex** engineering and UX improvements from upstream (`Lyl101010/antigravity-codex-monitor` v2.2.5, excluding DeepSeek Harness) while preserving 100% of the personal-edition features and native GPT-style UI.

### New Features & Architecture Upgrades
- **Windows JobObject Process-Tree Guardian (`windows_job.py`)**: Assigns `codex app-server` child processes to a `KILL_ON_JOB_CLOSE` JobObject to eliminate orphan processes on exit.
- **Native Antigravity `schedule` Follow-up Hook (`hooks.json` + `followup_hook.py`)**: Integrates with Antigravity `PostToolUse` hooks to coordinate background Codex dispatch completion checks.
- **Per-Dispatch Stop & Orphan Reconciliation (`dispatch_log.py`)**: Adds a per-turn **"Stop This Dispatch"** (`中止本单`) button for running turns and automatically reconciles stale `running` entries whose PIDs have exited.
- **Multi-Version Codex Rollout Compatibility Layer (`rollout_compat.py`)**: Normalizes `response_item`, `exec_command`, `custom_tool_call`, `patch_apply`, and rate-limit/error payloads across Codex CLI versions.
- **Sticky Warm Spark Progress Bar**: Dynamically estimates execution progress (elapsed time, commands, modified files) in a sticky header bar and smoothly transitions to 100% green on completion.
- **Zero-Dependency Syntax Highlighting + On-Demand "View Full" (`get_full_turn`)**: Highlights Markdown code blocks, command previews, terminal outputs, and file diffs (`ui-src/highlighting.ts`), with on-demand full-turn fetching for truncated outputs/diffs.
- **In-Panel One-Click GitHub Update Check & Safe Install (`updates.py`)**: Checks `eagleqianhu/antigravity-codex-monitor-personal` for new releases/tags with running-task safeguards before installing.
- **Codex Model Policy Lock & Environment Overrides**: Adds an `allow_override` ↔ `inherit_only` policy toggle directly inside the native model picker (enforced by `run-codex.ps1`), plus `ANTIGRAVITY_MONITOR_CODEX_PATH` and `ANTIGRAVITY_MONITOR_WRITE_SANDBOX` overrides.
- **Windows Path Normalization**: Normalizes `\\?\C:\`, `\\?\UNC\`, and DOS `~` short paths to prevent duplicate project groups in the sidebar.
- **Restored TypeScript Frontend Build Pipeline**: Rebuilt `ui-src/app.ts` + `ui-src/highlighting.ts` + `ui-src/build.mjs` (`esbuild` → single-file `plugin/ui/app.html`) for clean, maintainable builds.

## Changelog (v1.3)

### Bug Fixes
- **Fix missing Codex quota ("No record")**: Skip empty `limit_id: "premium"` rate-limit events emitted by newer Codex builds so valid 5h/7d windows are no longer overwritten.
- **Fix stale quota on refresh**: Query live rate limits via `codex app-server` (`account/rateLimits/read`) and prefer the newest timestamp so quota updates immediately even after a reset window with no new turns.
- **Fix thread switching & "Bind as active task" in HTTP embed mode**: Added `session_id` query support, `last_fingerprint` polling deduplication (preventing 800ms DOM rebuilds from dropping clicks), `POST /api/action` endpoints, and optimistic UI updates.
- **Fix false/unclear "Failed" status**: Distinguish `usage_limit_exceeded` as an amber **"Rate Limit Reached"** badge with the exact reset message, and avoid overwriting cleanly completed rollout turns with non-zero wrapper exit codes.
- **Fix model dropdown & effort truncation**: Resolved minified identifier collision in model name formatting and widened the effort selector pill so `medium` never truncates.

### New Features
- **Rebranded as `antigravity × codex` with unified single icon**: Updated plugin display name to `antigravity × codex` and merged the dual medallions into a single unified badge SVG.
- **Plan-aware reasoning effort filtering**: Automatically detects `plan_type` (`plus` vs `pro`/`enterprise`), hiding unavailable `max` for Plus accounts (showing 5 levels: `low / medium / high / xhigh / ultra`) while exposing all 6 levels for Pro accounts; updated `run-codex.ps1` validation accordingly.
- **Native GPT-style Model, Effort Slider & Manual Fast Mode dock**: Consolidated lightning Fast Mode, model picker, and reasoning effort into a single bottom-right capsule (`GPT-6.2 Sol 中`, switching to `选择推理强度` when expanded) opening a native-style popover with the classic blue **sliding effort bar** (drag/click/keyboard, one-click reset) and native model picker menu (`选择模型` / `默认 · 推荐模型集`). Lightning Fast Mode defaults to OFF, is never auto-enabled, and passes `-c service_tier="fast"` only when manually toggled on.
- **UI cleanup & visual polish**: Removed the cramped sidebar model bar and redundant top-right "Live Sync" / refresh buttons (supporting `?refresh_quota=1` for single-click refresh); simplified sidebar icons to a single Gemini star with compact model names; polished equal-width icon action buttons and capsule dark/light mode toggle.

## Changelog (v1.2)

- **Fix false "aborted" status after resume**: Added timestamp boundaries when applying stop commands so resumed runs correctly display as running.
- **Single-button thread binding toggle**: Combined the bound indicator and unbind action into a single clickable pill button (also supports one-click binding when unbound).
- **Fix manual model/effort override after switching threads**: Prevented 0.8s polling from resetting focused dropdowns, updated effort options immediately, and avoided hardcoded `-Effort` overrides in skill templates.
- **Preserve project `.md` rules**: Automatically forward project `AGENTS.md` / `.codex/AGENTS.md` guidelines on `resume` and Git `worktree` dispatches.

## Changelog (v1.1)

- **Bound-thread project isolation**: Dispatching from a different Antigravity workspace while a Codex conversation is selected now continues directly inside that selected conversation and its original project directory instead of creating a new project/thread.
- **Stop-task sync & visibility**: Added `stop_codex_task`, a header "Stop Task" button, and dead-PID detection so stopping Codex records the stop instruction in the feed and transitions status to aborted immediately.
- **Personal fork extensions**: Codex 5h/7d quota card, Codex Desktop project/thread ordering & management (create/rename/delete/open folder), and automatic per-conversation model/effort binding (overridden by explicit user commands).
