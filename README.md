# antigravity × codex（antigravity-codex-monitor 自用修改版）

**简体中文** · [English](./README.en.md)

> [!IMPORTANT]
> **声明与原项目致谢**  
> - **原项目名称**：`Lyl101010/antigravity-codex-monitor`  
> - **原项目地址**：https://github.com/Lyl101010/antigravity-codex-monitor  
> - **本仓库性质**：基于上述原项目进行的**个人自用二次修改版**（插件显示名现已统一为 `antigravity × codex`，新增了实时 Codex 额度刷新、会员等级推理档位适配、手动闪电加速开关、Codex Desktop 原有项目/对话同步与增删改管理、选中对话绑定任务与默认模型联动等功能）。  
> - **免责说明**：本版本仅用于个人日常使用与朋友间交流，**不对任何 Bug、数据变动或兼容性问题负责**；如需稳定原版，请优先前往原项目 [Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor)。

具体项目介绍、原理说明与原版功能文档，请移步原项目：[Lyl101010/antigravity-codex-monitor](https://github.com/Lyl101010/antigravity-codex-monitor)。

## 更新说明（v1.4）

> 本版本全面吸收原版上游（`Lyl101010/antigravity-codex-monitor` v2.2.5）中针对 **Antigravity × GPT / Codex** 的 10 项核心工程与体验改进（不包含 DeepSeek Harness 内容），并完整保留全部个人版特色与 GPT 原生视觉风格。

### 核心新增功能与架构升级
- **Windows JobObject 进程树守护（`windows_job.py`）**：将 `codex app-server` 子进程纳入 `KILL_ON_JOB_CLOSE` 作业对象，彻底杜绝服务异常退出后残留孤儿进程。
- **原生 Antigravity `schedule` 回执钩子（`hooks.json` + `followup_hook.py`）**：接入 Antigravity `PostToolUse` 钩子，派发后台 Codex 作业后自动提示并配合原生定时回执验收结果。
- **单条派单中止与孤儿状态自动收敛（`dispatch_log.py`）**：每轮运行中对话支持独立 **「中止本单」**，并在状态轮询时自动检测已退出 PID，将卡死的 `running` 记录收敛为最终状态。
- **多版本 Codex Rollout 兼容解析层（`rollout_compat.py`）**：统一适配新旧多版 Codex CLI 的 `response_item`、`exec_command`、`custom_tool_call`、`patch_apply` 与错误/限流事件。
- **吸顶暖色 Spark 动态进度条**：任务运行期间在对话区顶部吸顶展示动态进度估计（融合耗时、命令数与改动文件数），完成后自动切换为绿色 100% 完成提示。
- **零依赖代码/命令/Diff 语法高亮 + 按需「查看完整」**：为 Markdown 代码块、终端命令预览、命令输出及文件 Diff 提供语法高亮（`ui-src/highlighting.ts`）；超长输出默认截断保护性能，点击 **「查看完整输出 / 查看完整 Diff」** 通过 `get_full_turn` 按需拉取全文。
- **面板内一键检查与安全更新（`updates.py`）**：顶部新增紧凑「更新」胶囊按钮，自动检测本仓库（`eagleqianhu/antigravity-codex-monitor-personal`）新版本并支持运行中任务保护下的一键下载安装。
- **Codex 模型策略锁与环境变量覆盖**：在原版模型菜单右上角新增策略切换按钮（`允许按单指定` ↔ `强制继承面板`），支持锁定 `run-codex.ps1` 强制继承面板模型与推理强度；同时新增 `ANTIGRAVITY_MONITOR_CODEX_PATH` 与 `ANTIGRAVITY_MONITOR_WRITE_SANDBOX` 环境变量支持。
- **Windows 路径规范化**：统一清洗 `\\?\C:\`、`\\?\UNC\` 及 DOS `~` 短路径，避免同名项目在侧边栏被拆分为多个重复分组。
- **恢复 TypeScript 前端标准构建管线**：重构 `ui-src/app.ts` + `ui-src/highlighting.ts` + `ui-src/build.mjs`（`esbuild` 一键编译为单文件 `plugin/ui/app.html`），告别直接修补压缩产物。

## 更新说明（v1.3）

### 修复的 Bug
- **修复 Codex 额度显示「暂无记录」**：跳过新版 Codex 写入的空窗口 `limit_id: "premium"` 限流事件，避免覆盖缓存导致 5 小时与 7 天窗口额度无法显示。
- **修复无法刷新当前实时额度的问题**：接入 `codex app-server` 的 `account/rateLimits/read` 实时查询，按时间戳保留最新额度，解决重置窗口过后仍停留在历史会话旧额度的问题。
- **修复 HTTP 内嵌模式下切换对话与「设为当前任务对话」失效**：后端 `/api/state` 新增 `session_id` 查询参数与 `last_fingerprint` 指纹防抖（消除每 800ms DOM 重建导致的点击丢失），新增 `POST /api/action` 接口支持全部管理操作，并在前端加入即时乐观状态更新。
- **修复 Codex 结束或额度触顶时笼统显示「执行失败」**：区分 `usage_limit_exceeded` 为琥珀色标签 **「额度已达上限」** 并展示具体重置提示；同时禁止外层非零退出码覆盖 rollout 中已干净完成的轮次。
- **修复模型选择/档位显示异常与截断问题**：修复模型名称简写函数与打包内置函数的重名冲突，加宽档位胶囊彻底解决 `medium` 截断显示。

### 新增的功能
- **插件更名与单图标融合**：插件显示名统一升级为 **`antigravity × codex`**，并将双圆徽章与插件图标融合为单个深空星芒 + 环轨 + 绿勾统一图标。
- **按 Codex 会员等级自动适配推理档位**：自动检测账号 `plan_type`，Plus 账号自动隐藏不可用的 `max` 档（仅显示 `low / medium / high / xhigh / ultra` 5 档），Pro / Enterprise 等高阶账号自动开放全部 6 档；同步放开 `run-codex.ps1` 的档位参数校验。
- **1:1 复刻 GPT 原版模型/档位/闪电加速浮窗**：将闪电加速开关、模型切换与推理强度整合为底部胶囊按钮（平时显示 `GPT-6.2 Sol 中`，展开后切换为 `选择推理强度`），点击弹出原版居中浅灰卡片 + 经典蓝色**滑动选择推理强度**条（支持拖拽/点选/键盘微调与一键重置），点击居中卡片直接切换原版「选择模型 / 默认·推荐模型集」菜单；闪电加速开关**默认关闭且禁止插件自动启用**，仅在用户手动开启后向 `codex exec` 传入 `service_tier="fast"`。
- **界面精简与美术升级**：移除左侧栏冗余模型条与右上角重复的「实时同步」/刷新按钮（支持 `?refresh_quota=1` 联动单刷新键同时刷新实时额度）；左侧派单列表统一改为单 Gemini 图标并采用紧凑模型显示；升级等宽双列带图标「新建项目 / 新建对话」按钮及右上角胶囊式深浅色切换按钮。

## 更新说明（v1.2）

- **修复恢复执行后误显示“已中止”的问题**：为停止指令匹配增加时间戳边界，确保停止后再恢复的新任务实时显示为正常执行状态。
- **优化当前任务对话绑定按钮**：将“已绑定为当前任务对话 / 解除”合并为单个整块可点击的切换按钮（支持一键绑定与一键解除）。
- **修复切换对话后手动更换模型失效的问题**：防止 0.8s 轮询覆盖用户聚焦的下拉框，即时同步推理等级选项，并由插件配置默认控制模型/档位（显式口头指定仍优先）。
- **保障项目 `.md` 准则持续生效**：在续跑（`resume`）与 Git `worktree` 模式下自动携带目标项目 `AGENTS.md` / `.codex/AGENTS.md` 规范，确保 Codex 持续遵循原有项目规则。

## 更新说明（v1.1）

- **修复跨项目派单新建问题**：选定 Codex 中的项目与对话后，从 Antigravity 其他工作区发送指令时直接在该选定对话与原项目目录中续跑，不再另建新项目或新对话。
- **修复停止任务状态同步与显示**：新增 `stop_codex_task` 与界面「停止任务」按钮，并在后端检测派单进程存活状态；中止 Codex 时同步展示「停止工作」指令记录并将状态立即切换为已中止。
- **完善自用修改版基础能力**：支持 Codex 5 小时/7 天额度展示、Codex Desktop 原有项目与对话排列同步、项目/对话增删改（同步至 Codex）、项目目录一键打开以及对话默认模型自动联动（用户命令指定优先）。
