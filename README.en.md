# antigravity-codex-monitor自用修改版 (Personal Fork)

[简体中文](./README.md) · **English**

> [!IMPORTANT]
> **Original Project Attribution & Disclaimer**  
> - **Original Project**: `Lyl101010/antigravity-codex-monitor`  
> - **Original URL**: https://github.com/Lyl101010/antigravity-codex-monitor  
> - **Notice**: This repository is a **personal modified version** built on top of the original project above. It is shared as-is for personal use only—**no warranty and no responsibility for any bugs or issues**. For the upstream release, please visit [Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor).

For detailed project introduction, architecture, and documentation, please refer to the original project: [Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor).

## Changelog (v1.2)

- **Fix false "aborted" status after resume**: Added timestamp boundaries when applying stop commands so resumed runs correctly display as running.
- **Single-button thread binding toggle**: Combined the bound indicator and unbind action into a single clickable pill button (also supports one-click binding when unbound).
- **Fix manual model/effort override after switching threads**: Prevented 0.8s polling from resetting focused dropdowns, updated effort options immediately, and avoided hardcoded `-Effort` overrides in skill templates.
- **Preserve project `.md` rules**: Automatically forward project `AGENTS.md` / `.codex/AGENTS.md` guidelines on `resume` and Git `worktree` dispatches.

## Changelog (v1.1)

- **Bound-thread project isolation**: Dispatching from a different Antigravity workspace while a Codex conversation is selected now continues directly inside that selected conversation and its original project directory instead of creating a new project/thread.
- **Stop-task sync & visibility**: Added `stop_codex_task`, a header "Stop Task" button, and dead-PID detection so stopping Codex records the stop instruction in the feed and transitions status to aborted immediately.
- **Personal fork extensions**: Codex 5h/7d quota card, Codex Desktop project/thread ordering & management (create/rename/delete/open folder), and automatic per-conversation model/effort binding (overridden by explicit user commands).
