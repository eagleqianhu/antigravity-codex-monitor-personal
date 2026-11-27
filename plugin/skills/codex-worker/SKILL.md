---
name: codex-worker
description: >-
  Delegate scoped coding, refactoring, helper script, or unit-test tasks from
  Antigravity to the local official OpenAI Codex CLI (`codex exec`) while
  streaming live commands, syntax-colored diffs, and token telemetry inside the
  Antigravity Codex Monitor side pane.
---

# Codex Worker (Antigravity Plans & Reviews, Codex Executes)

Delegate well-scoped implementation, refactoring, testing, or read-only architecture review tasks to the local official `codex` CLI via the bundled cross-platform wrapper scripts, while Antigravity stays responsible for planning, diff inspection, independent verification, and user-facing communication.

## Mandatory Visibility & Bound-Thread / Stop Rules

Whenever you dispatch a task to Codex (Round 1 or Round 2):

1. Pre-generate a unique `dispatch_id` (e.g., `dispatch-YYYYMMDD-HHMMSS-<4hex>`) and pass it to both the launcher script (`-DispatchId` / `--dispatch-id`) and `antigravity-codex-monitor_monitor` / `open_codex_monitor` (`{"dispatch_id": "<DISPATCH_ID>"}`, adding `"session_id": "<SESSION_ID>"` on Round 2 resumes) in the **same turn** so the live **Codex Monitor** side pane locks onto that exact turn immediately. Note: if the user manually closed the side pane earlier in the same conversation, Antigravity's host `aux_pane` policy keeps it closed until reopened from the `+` menu or left sidebar; when open, every call updates and focuses the new `dispatch_id`.
2. **Bound Thread Priority (Important)**: When the user has selected an existing conversation in Codex Monitor (`antigravity-active-thread.json` / `open_codex_monitor` `active_thread`), you MUST continue directly inside that selected conversation (`-ResumeSessionId <active_thread.session_id>` and its `cwd`, or omit `-TargetPath` so the launcher uses the bound thread's project directory). Do **NOT** pass Antigravity's own workspace directory as `-TargetPath` to override the bound thread's project unless the user explicitly passes `-NewSession` / asks to start a new thread in the current workspace.
3. **Stopping Codex Tasks**: Whenever the user instructs Antigravity to stop/cancel a running Codex task (e.g., "停止工作", "取消任务"), call `antigravity-codex-monitor_monitor` / `stop_codex_task` (`{"session_id": "...", "reason": "停止工作"}`) and kill any active background shell task (`manage_task(kill)`). Never only kill the shell process silently without calling `stop_codex_task`, otherwise Codex Monitor stays stuck on "正在执行" and will not record the stop instruction.
4. Briefly inform the user in chat about the task goal, target directory, and allowed file scope.
5. After Codex finishes, inspect the diff/files and run key verification checks independently before reporting back.

## Guardrails

1. **Single-direction delegation and safe defaults**. All dispatches go from Antigravity to the official `codex exec` CLI. Reviews in `read-only` mode use the `read-only` sandbox. Write tasks default to `workspace-write`. For trusted write tasks that require network or unrestricted local tool access, use `-Sandbox full-access` / `--sandbox full-access` only when the user explicitly opts in. Read-only mode requires the `read-only` sandbox.
2. **Git worktree isolation**: For Git repositories, `write` tasks run inside an isolated `--worktree` by default so the main working tree stays untouched (pass `-InPlace` / `--in-place` only when explicitly requested). Non-Git folders automatically use `--skip-git-repo-check`.
3. **Model & Effort Selection**: Omit `-Model` / `--model` and `-Effort` / `--effort` by default so the user's selection in the Codex Monitor UI (`antigravity-codex-config.json`) takes effect automatically. Only pass `-Model` / `-Effort` when the user explicitly requests a specific model or reasoning tier in chat.
4. **Project `.md` Rules Preservation**: Never instruct Codex to ignore or bypass project `AGENTS.md` / `.md` rules; the launcher scripts automatically carry `AGENTS.md` into resumed sessions and Git worktrees.
5. **Effort tiers (only when explicitly overridden)**:
   - `low`: strictly mechanical, zero-ambiguity edits.
   - `medium` (default): daily helper scripts, unit tests, single-module bug fixes, small features, read-only architecture reviews.
   - `high`: multi-file features, refactors, tricky debugging.
   - `xhigh`: high-stakes core algorithms, security, or concurrency logic only.
6. **Silent executor prompt**: Instruct Codex to edit ONLY the specified scope, run the exact verification command(s), and return a concise summary (changed files + commands + pass/fail), without contradicting the project's `AGENTS.md`.
7. **2-round cap & human confirmation gate**: At most 1 follow-up retry using the same `SESSION_ID`. Never merge/apply worktree changes or run `git push` without explicit user approval.

## Dispatch Commands

Write your scoped task prompt to a temporary file first to avoid shell quoting issues, then invoke the platform script:

In a no-workspace chat (or when an active Codex thread is bound in Codex Monitor), omit `-TargetPath` / `--target-path` so the launcher uses the bound thread's project directory or creates a fresh scratch directory.

### Windows (PowerShell)

```powershell
# Preferred: uses bound Codex Monitor thread & UI-selected model/effort automatically
powershell -ExecutionPolicy Bypass -File "$HOME\.gemini\config\plugins\antigravity-codex-monitor\scripts\run-codex.ps1" `
  -DispatchId "<DISPATCH_ID>" -PromptFile "<TEMP_PROMPT_FILE>"

# Explicit new task in a specific project (when no Codex thread is bound, or with -NewSession)
powershell -ExecutionPolicy Bypass -File "$HOME\.gemini\config\plugins\antigravity-codex-monitor\scripts\run-codex.ps1" `
  -TargetPath "<PROJECT_OR_REPO_ROOT>" `
  -Mode write `
  -DispatchId "<DISPATCH_ID>" `
  -PromptFile "<TEMP_PROMPT_FILE>"

# Read-only review
powershell -ExecutionPolicy Bypass -File "$HOME\.gemini\config\plugins\antigravity-codex-monitor\scripts\run-codex.ps1" `
  -TargetPath "<PROJECT_OR_REPO_ROOT>" `
  -Mode read-only `
  -DispatchId "<DISPATCH_ID>" `
  -PromptFile "<TEMP_PROMPT_FILE>"

# Round 2 follow-up (same session)
powershell -ExecutionPolicy Bypass -File "$HOME\.gemini\config\plugins\antigravity-codex-monitor\scripts\run-codex.ps1" `
  -Mode write `
  -DispatchId "<DISPATCH_ID>" `
  -ResumeSessionId "<SESSION_ID>" `
  -PromptFile "<ROUND_2_PROMPT_FILE>"
```

### macOS / Linux (Bash)

```bash
# No-workspace write task
~/.gemini/config/plugins/antigravity-codex-monitor/scripts/run-codex.sh \
  --dispatch-id "<DISPATCH_ID>" --prompt-file "<TEMP_PROMPT_FILE>"

# Write task (Git worktree automatically)
~/.gemini/config/plugins/antigravity-codex-monitor/scripts/run-codex.sh \
  --target-path "<PROJECT_OR_REPO_ROOT>" \
  --mode write \
  --effort medium \
  --dispatch-id "<DISPATCH_ID>" \
  --prompt-file "<TEMP_PROMPT_FILE>"

# Read-only review
~/.gemini/config/plugins/antigravity-codex-monitor/scripts/run-codex.sh \
  --target-path "<PROJECT_OR_REPO_ROOT>" \
  --mode read-only \
  --effort medium \
  --dispatch-id "<DISPATCH_ID>" \
  --prompt-file "<TEMP_PROMPT_FILE>"

# Round 2 follow-up (same session)
~/.gemini/config/plugins/antigravity-codex-monitor/scripts/run-codex.sh \
  --target-path "<PROJECT_OR_REPO_ROOT>" \
  --mode write \
  --effort medium \
  --dispatch-id "<DISPATCH_ID>" \
  --resume "<SESSION_ID>" \
  --prompt-file "<ROUND_2_PROMPT_FILE>"
```
