# antigravity-codex-monitor自用修改版

**简体中文** · [English](./README.en.md)

> [!IMPORTANT]
> **声明与原项目致谢**  
> - **原项目名称**：`Lyl101010/antigravity-codex-monitor`  
> - **原项目地址**：https://github.com/Lyl101010/antigravity-codex-monitor  
> - **本仓库性质**：基于上述原项目进行的**个人自用二次修改版**（新增了 Codex 额度显示、Codex Desktop 原有项目/对话同步与增删改管理、选中对话绑定任务与默认模型联动等功能）。  
> - **免责说明**：本版本仅用于个人日常使用与朋友间交流，**不对任何 Bug、数据变动或兼容性问题负责**；如需稳定原版，请优先前往原项目 [Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor)。

具体项目介绍、原理说明与原版功能文档，请移步原项目：[Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor)。

## 更新说明（v1.1）

- **修复跨项目派单新建问题**：选定 Codex 中的项目与对话后，从 Antigravity 其他工作区发送指令时直接在该选定对话与原项目目录中续跑，不再另建新项目或新对话。
- **修复停止任务状态同步与显示**：新增 `stop_codex_task` 与界面「停止任务」按钮，并在后端检测派单进程存活状态；中止 Codex 时同步展示「停止工作」指令记录并将状态立即切换为已中止。
- **完善自用修改版基础能力**：支持 Codex 5 小时/7 天额度展示、Codex Desktop 原有项目与对话排列同步、项目/对话增删改（同步至 Codex）、项目目录一键打开以及对话默认模型自动联动（用户命令指定优先）。
