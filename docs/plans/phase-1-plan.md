# Vane Phase 1 执行规划与可验证任务拆分（Phase 0 + Phase 1A-0）（历史基线）

> 2026-12-27：现行设计已调整，本文件保留作历史参考，停止依据旧 P1-01～P1-14 继续实施。完整原样内容见 [归档](./archive/phase-1-plan-2026-12-25.md)；新的可执行范围见已批准的 [架构调整计划](./phase-1-realignment-plan.md)，验收接缝、16 票拆分与默认规则于 2026-12-27 获用户批准。

- **分支**：`feat/phase-1-foundation`
- **日期**：2026-12-25
- **设计依据**：[GLOSSARY.md](../../GLOSSARY.md) ｜ [ADR-0001](../adr/0001-task-runner-run-session-model.md) ｜ [issue-tracker.md](../agents/issue-tracker.md)
- **阶段目标**：完成独立零依赖知识工厂（Phase 0）与单写者守护进程 + 第一梯队多 Agent 接通 + `Librarian` 维护 + 极简验证 Web UI（Phase 1A-0），通过高覆盖自动化测试套件与 **T02 知识注入对照实验**，在进入 Phase 1A Electron 桌面打包前验证核心价值。

---

## 1. 工程与验证纪律

1. **先写失败用例再写实现**：每个任务开始编码前先列齐失败模式并落地测试（Vitest 单测超时上限 `60s`），禁止写完代码后补凑覆盖率。
2. **复杂度硬约束**：单函数 `≤ 50` 行、单文件 `≤ 500` 行、嵌套深度 `≤ 3`、位置参数 `≤ 3`、严格不可变数据与依赖注入；不采用 `node:sqlite`，统一使用 `better-sqlite3`。
3. **每步可验证**：下方 `P1-01` ～ `P1-14` 每项任务都自带明确退出条件、命令与用例映射（对应验收矩阵 `C1`～`C6`、`T02`～`T12` 及 `ADR-0001` 会话轮换不变量）。
4. **单向依赖红线**：`packages/knowledge-factory` 保持 100% 独立纯 TS 库，每次变更后必须通过 `pnpm run typecheck && pnpm run lint && pnpm run build`。

---

## 2. 依赖拓扑总览

```text
M0 协议勘测:     [P1-01]
                  ├──► M1 知识工厂: [P1-02] ──► [P1-03] ──► [P1-04] ─────────────────┐
                  │                                                                  ▼
                  └──► M2 网关与编排: [P1-05] ──┬──► [P1-06] (真实驱动) ──────────────┐│
                                               └──► [P1-07] (账本/Runner/Session) ──► [P1-08] (状态机/写域)
                                                                                       │
                                                                                       ▼
                                                                                     [P1-09] (Librarian/Runbook)
                                                                                       │
                                                                                       ▼
                                                                                     [P1-10] (Daemon/薄MCP代理)
                                                                                       │
                  M3 极简UI与验收:                                                      ▼
                                                                                     [P1-11] (派单/Context Pill/接续卡)
                                                                                       │
                                                                                       ▼
                                                                                     [P1-12] (审批Diff/检索面板)
                                                                                       │
                                                            (合流 P1-06 + P1-12) ◄─────┘
                                                                    │
                                                                    ▼
                                                                  [P1-13] (Phase 1A-0 全链路 E2E 套件)
                                                                    │
                                                                    ▼
                                                                  [P1-14] (T02 对照实验与多Agent真跑)
```

---

## 3. 分里程碑细粒度任务清单

### Milestone 0：编码前事实核查与协议勘测（Pre-Coding Spikes）

#### `P1-01` OKF v0.3 规范核对与 `codex app-server` / ACP 协议勘测

- **前置依赖**：无
- **目标范围**：
  - 核对 OKF v0.3 规范字段细节（`type`、`status`、`superseded_by`、`stale_after`、Concept ID 路径规范化）。
  - 实测本机 `codex app-server` 的 JSON-RPC 握手、thread/turn 生命周期、token/context 用量事件、以及**是否支持会话级 MCP 注入**（严禁篡改 `~/.codex/config.toml`）。
  - 实测本机 `agy` CLI 的 ACP 能力与握手响应；录制最小协议样本供 `ReplayDriver` 复用。
- **产出物**：`docs/adr/0002-driver-protocol-probe-findings.md` + `packages/agent-gateway/fixtures/protocol-samples/`。
- **验证标准**：
  - 探针脚本可复现执行并输出 `codex app-server` 握手成功结果与会话级 MCP 支持结论（支持 / 降级方案明确二选一）。
  - `docs/adr/0002-driver-protocol-probe-findings.md` 明确列出 `codex` 与 `agy` 的实际事件字段映射，无模糊待定项。

---

### Milestone 1：Phase 0 — 独立知识工厂（`@vane/knowledge-factory`）

#### `P1-02` OKF v0.3 文档解析、规范化与两阶段零侵入目录探测

- **前置依赖**：`P1-01`
- **目标范围**：`packages/knowledge-factory/src/okf/`、`packages/knowledge-factory/src/discovery/`
  - 实现无损 Frontmatter 解析（保留未知字段）、`(pack_id, rel_path_without_ext)` 内部主键、缺省 `status = 'stable'`、`superseded_by` 按严格 OKF v0.3 大小写敏感协议标识解析（先区分文档相对路径与 Bundle 根相对路径并完成解析，再规范化并去掉 `.md`；Windows 文件系统查找与大小写碰撞处理单独实现，不改变协议标识）及非 `deprecated` 警告。
  - 解析 `x_console.entry_node`（校验 `≤ 4 KB` 预算）、`x_console.layer`、`x_console.relations`（`depends_on`/`derived_from`）与 `x_console.anchors`。
  - 实现阶段 A 零侵入只读探测（Sidecar Read-Only）：识别 Git 仓、已有 `README`/`docs/`/`AGENTS.md`/`CLAUDE.md`/`okf-pack.yaml`，输出结构化 `ProjectPreflightCard`。
- **验证标准**：
  - `pnpm --filter @vane/knowledge-factory test` 通过 **C1** 用例：双包同相对路径不冲突、仅含 `type` 合法、顶层 `superseded_by` 替代链可跟且非 `deprecated` 告警、解析前后原文件 `sha256` 100% 不变。
  - 在临时 Git 仓执行探测后，`git status --porcelain` 为空（0 文件写入目标目录）。

- **用户已确认的 P1-02 schema（2026-12-25）**：
  - `x_console.relations` 为 `{type, target}` 列表；`type` 仅 `depends_on` / `derived_from`，`target` 按 OKF 文档相对 / Bundle 根相对 URI 路径规则解析。
  - `x_console.anchors` 为 `{path, lines, sha256}` 列表；`lines = [start, end]`，1-based inclusive，SHA-256 为 64 位十六进制。此任务仅解析，不实现锚点文件校验。
  - `entry_node` 正文以 UTF-8 字节计，默认内联预算固定 `≤4096`；超预算仍可解析并完整保留正文，必须告警且 `defaultInlineEligible = false`，不截断、不覆盖预算。
  - 不引入 `synced_hash` 或其他未经确认的必填字段；未知字段及原文无损保留。层字段保留生产者原值。
  - 公开 API 与安全临时仓演示见 `packages/knowledge-factory/src/okf/README.md`；当前任务不含后续索引或项目初始化。

#### `P1-03` `better-sqlite3` 外置索引、ICU 版本检测与中英/字面混合检索

- **前置依赖**：`P1-02`
- **目标范围**：`packages/knowledge-factory/src/store/`、`packages/knowledge-factory/src/search/`
  - 落地 `caches/knowledge-index.db` 5 表（`nodes`、`edges`[无 `target_id` 强外键]、`nodes_fts`、`file_hashes`、`schema_meta`），启用 `WAL`、`synchronous = NORMAL`、`busy_timeout = 5000`、`foreign_keys = ON`。
  - 实现 `schema_meta` 记录 `process.versions.icu` 与分词器版本，版本不一致自动触发全量重建。
  - 实现入库/查询双侧 `Intl.Segmenter('zh-CN')` 分词 + FTS5 语法转义 + 短词/路径/标识符有预算字面匹配合并去重 + 基于 `file_hashes` 的增量索引。
- **验证标准**：
  - `pnpm --filter @vane/knowledge-factory test` 通过 **C6** 用例：双字中文词、长词子串、`C++`、`a_b`、Windows/POSIX 路径均 0 FTS 语法错误且召回准确；篡改 `schema_meta` 中 ICU 版本后重新打开自动重建且检索结果一致。

#### `P1-04` 源码内容锚点、四态新鲜度、跳数截断与只读 `GraphQueryPort`

- **前置依赖**：`P1-03`
- **目标范围**：`packages/knowledge-factory/src/freshness/`、`packages/knowledge-factory/src/graph/`
  - 实现 `x_console.anchors` 行范围内容 `sha256` 校验：源码行号偏移时按内容哈希重定位并刷新缓存行号，仅当范围内内容变更或无法定位时标 `stale`。
  - 实现四态派生 `freshness`（`fresh | stale | updating | unknown`）与 `beginWriteBatch`/`commitWriteBatch` 确定性批次 API（绝不静默改写磁盘 `.md`）。
  - 实现 `depends_on`/`derived_from` 过期传播（环路安全去重 + 默认 `max_hops = 5` 截断并输出提示）与纯 SQLite 只读 `GraphQueryPort`。
- **验证标准**：
  - `pnpm --filter @vane/knowledge-factory test` 通过 **T07** 用例：5,000 篇中英文档语料增量更新 `≤ 1s`；行号移动不误报 `stale`、内容变更准确标 `stale`；环路依赖不死循环；6 跳依赖在第 5 跳截断并带提示。
  - `pnpm run lint && pnpm run typecheck && pnpm run build` 通过，ESLint 确认 `@vane/knowledge-factory` 零逆向依赖。

- **用户已确认的 P1-04 规则（2026-12-25）**：
  - 公共锚点／新鲜度／显式批次和只读图查询接口使用真实临时源码与 SQLite 测试；已授权在相同接口范围内补充验证，无需重复确认。UI 与 Librarian 不在授权范围内。
  - 锚点行号 1-based inclusive；CRLF/LF 统一 LF，选中行以 LF 拼接、UTF-8 SHA-256，不额外加末尾换行。内容哈希重定位，单独行号移动不使知识过期。缺校验基准／来源为显式 `unknown`；内容变化或无法定位为 `stale`。
  - 重定位行号只存外置缓存，不重写 Markdown。多个相同内容候选优先仍匹配的缓存行号、否则最小行号，并报告语义身份未消歧。
  - 既有可选 `stale_after` 遵循 ADR-0002：日期在 UTC 日初到期，时间戳要求 RFC3339 显式偏移；已到期为 `stale`，无效期限不能判 `fresh`。未来期限不替代缺失的内容锚点基准。
  - `beginWriteBatch` 只记录指定知识包与路径范围、设置 `updating`；`commitWriteBatch` 只应用调用方显式提供的文档（可以是范围子集）及乐观 `base_sha256`，不自动修改无关 Markdown。不新增 `synced_hash` 等生产者必填字段。
  - 提交前全量验证／外置暂存，重叠范围锁和哈希冲突拦截；失败恢复所有尝试过的原件，新建文件删除。恢复失败保留原件／清单证据、锁和 `updating`，返回 `recovery_required`，不声称成功恢复。
  - 显式提交的源码写入已获授权；自动发现、索引和校验继续只读。只保证进程内失败时 all-or-restore，不承诺多文件操作系统／断电原子性，也不实现本任务之外的恢复工作流。
  - 图查询只有 SQLite 只读接口，无运行态 Agent／逆向导入／源码写入；关系按包及大小写敏感身份传播，环路去重，默认 5 跳并报告截断。
  - T07 初始 5,000 篇真实中英文档入库在计时外；代表性单篇变化加锚点行移，计时包含完整增量目录读取、哈希、解析／索引、新鲜度与图刷新，必须 `≤1000ms`，不替换为模拟计时。
  - API／限制与安全演示见 `packages/knowledge-factory/src/freshness/README.md`；红绿和验证证据见 `packages/knowledge-factory/tests/P1-04-evidence.md`。父线程集成后暂停人工验收。

---

### Milestone 2：Phase 1A-0 核心 — 网关、执行模型与单写者守护进程

#### `P1-05` `AgentDriver` 契约、`ReplayDriver` 与 `Agent Doctor` 环境体检

- **前置依赖**：`P1-01`
- **目标范围**：`packages/agent-gateway/src/driver/`、`packages/agent-gateway/src/doctor/`
  - 定义冻结接口：`ExecutionIdentity`、`AgentDriver`、`SessionHandle`、`TurnHandle`、`SteerResult`、`NormalizedAgentEvent`（含 token 用量与 compaction 事件）。
  - 实现可编程确定性 `ReplayDriver`：支持按脚本回放流式输出、权限等待、转向拒接（`rejected`）、断连丢回执、token 用量递增与 compaction 信号。
  - 实现 `Agent Doctor`：探测可执行路径、校验支持版本区间、执行认证/握手检查、按工具身份折叠去重 `codex-acp` 与 `codex app-server`。
- **验证标准**：
  - `pnpm --filter @vane/agent-gateway test` 通过 **T05**（0 外部 CLI 完整回放派单、审批、中断与交接）及 `Agent Doctor` 版本漂移标黄拦截与 `codex-acp` 去重用例（覆盖 **T10** 诊断部分）。

#### `P1-06` 第一梯队真实驱动：`CodexAppServerDriver` 与 `AcpDriver`

- **前置依赖**：`P1-05`
- **目标范围**：`packages/agent-gateway/src/drivers/codex/`、`packages/agent-gateway/src/drivers/acp/`
  - 实现 `CodexAppServerDriver`（官方 `codex app-server` 原生直连）：会话启动/恢复/关闭、`ExecutionIdentity` 绑定、`steerTask` 拒接返回结构化 `rejected`、上报用量遥测、按 `ADR-0002` 结论接入会话级 MCP 或安全降级。
  - 实现 `AcpDriver`（`@agentclientprotocol/sdk`）：适配 Antigravity / Claude-ACP 标准协议，统一输出 `NormalizedAgentEvent`。
  - 编写所有驱动共享的协议契约测试套件（Driver Contract Suite）。
- **验证标准**：
  - CI 默认通过基于 mock stdio 子进程的 Driver Contract Suite（`[Auto]`）。
  - 本机执行 `VANE_LIVE_AGENT_TEST=1 pnpm --filter @vane/agent-gateway test` 可驱动真实 `codex app-server` 完成一次只读问答、捕获规范化事件并干净退出（0 残留子进程）。

#### `P1-07` 运行态账本（`workspace.db`）、`Runner`/`Session` 管理器与上下文长度轮换

- **前置依赖**：`P1-05`
- **目标范围**：`packages/orchestrator/src/store/`、`packages/orchestrator/src/session/`
  - 落地 `runtime/workspace.db` 8 表（`projects`、`runners`、`tasks`、`task_edges`、`schedules`、`sessions`、`runs`、`attention_items`），启用 `WAL`、`synchronous = FULL`、`busy_timeout = 5000`、`foreign_keys = ON`。
  - 实现 `RunnerRegistry`（CRUD + `maxConcurrency` 槽位计量 + `holdsSlotWhileWaitingHuman` 规则）与 `SessionManager`（严格落实 `ADR-0001`）。
  - 实现**上下文长度守卫（Context Length Guard）**：优先消费驱动原生 token 上报，缺省使用确定性中英字符估算器；越过 `rotationThresholdRatio`（默认 `0.70`）、`maxSessionTurns`（默认 `20`）或收到 `provider_compaction` 信号时，旧 `Session` 标 `rotated` 并关闭，新 `Run` 自动开启干净 `Session` 并记录 `rotationReason`。
- **验证标准**：
  - `pnpm --filter @vane/orchestrator test` 全量覆盖 `ADR-0001` 5 项不变量：跨 `Task` 零共享；同 `Task` 同 `Runner` 复用 `idle`；`tainted` 永不复用；原生 token / 估算器 / compaction 三种触发均正确自动轮换；`Librarian` 强制新开 `Session`；`maxConcurrency` 满载排队且 `pending_review_changes` 释放 Runner 槽位。

#### `P1-08` `Task`/`Run` 状态机、写域互斥、`pending_dispatch` 与确定性接续卡

- **前置依赖**：`P1-04`、`P1-07`
- **目标范围**：`packages/orchestrator/src/engine/`
  - 实现完整 `Task` 与 `Run` 状态机：含 `pending_dispatch`（默认 `5s`，可配 `0s`，批量派单共用 1 次；崩溃重启转 `canceled_by_restart` 并在收件箱生成「一键重发」卡）、`in_review`（通过→`done`，驳回递增 `requirementRevision` 退回 `queued`）、`paused`。
  - 实现 Windows/POSIX 规范化路径写域互斥（普通 `Worker` = `cwd - kbDir`，直接改知识包判越界进入恢复卡）。
  - 实现 `ExecutionIdentity` 严格校验、无写副作用工具白名单幂等重试、写任务回执丢失防重复执行、确定性 `HandoffCard`（零模型调用）、`TaskBrief` 四件套组装与 `ContextReceipt` 冻结。
- **验证标准**：
  - `pnpm --filter @vane/orchestrator test` 通过 **C4**（旧身份全拒、`steer` 拒接降级安全点交接、重复审批幂等）、**T08**（5s 撤销竞态与 `canceled_by_restart`）、**T09**（写回执丢失 0 重复副作用）及 **T03** 核心逻辑（接续卡交接 + `Worker` 写知识包越界拦截）。

#### `P1-09` `Librarian` 知识维护特殊任务与「提案—审校 Runbook」

- **前置依赖**：`P1-08`
- **目标范围**：`packages/orchestrator/src/librarian/`、`packages/orchestrator/src/runbooks/`
  - 实现 `kind: 'kb_maintenance'` 特殊任务与 `Librarian` 角色调度（纯权限与写域抽象，不硬编码注入提示词）：读取 L1 `flag_observation` 与 `stale` 列表，将产物写入 `<AppData>/runtime/proposals/` 并附 `base_sha256` 乐观锁；人工确认后调用 `@vane/knowledge-factory` 原子批次落盘至 L2，审批/驳回理由写回 L1。
  - 实现静态 `Runbook` 实例化器（每个 `Step` 展开为独立 `Task` + 独立不重叠 `writeScope` + `dependsOn`）及内置「提案—审校 Runbook」（并行盲写 `proposal_<agent>.md` → 合并 `plan_v1.md` → 审校修订默认 `≤ 2` 轮可配 → `in_review` 人工拍板）。
- **验证标准**：
  - `pnpm --filter @vane/orchestrator test` 通过 **T12**（2～3 个 `ReplayDriver` 并行执行不重叠提案步骤、合并初稿、修订在上限 `2` 轮处停止进入 `in_review`）及 `Librarian` 影子提案应用、驳回写回 L1、`base_sha256` 冲突拦截测试。

#### `P1-10` 单写者守护进程（HTTP/WS）与零原生依赖薄 CLI / MCP 代理

- **前置依赖**：`P1-04`、`P1-09`
- **目标范围**：`packages/orchestrator/src/daemon/`、`packages/agent-gateway/src/mcp/`
  - 实现单写者本地守护进程：`127.0.0.1` HTTP REST + WS（一次性握手票据）、随机 `Bearer Token`（`0600` 写入 `daemon.json`）、`Host`/`Origin` 强校验、开发态独立 `<AppData>/Vane-dev/`、无桌面托管空闲 `15m`（可配）自动退出、`explicit_shutdown` 标记阻止自动拉起。
  - 实现零原生依赖纯 TS 薄 stdio↔HTTP MCP 代理与 CLI 入口：暴露 `search`、`get_concept`、`flag_observation`、`report_status`；守护未开且无 `explicit_shutdown` 时自动无窗口拉起唯一守护进程。
- **验证标准**：
  - 集成测试拉起真实守护进程 + 多并发薄 MCP 子进程：验证 SQLite 写者数恒为 `1`；非法 `Host`/`Origin`/`Token`/重放 WS 票据全部返回 `401/403`；短超时配置下空闲自动退出；写入 `explicit_shutdown` 后 MCP 返回 `DAEMON_UNAVAILABLE` 且不再拉起。

---

### Milestone 3：Phase 1A-0 极简验证 Web UI、端到端自动化与 T02 验证

#### `P1-11` 极简验证 Web UI：派单面板、Context Pill 与任务/接续卡视图

- **前置依赖**：`P1-10`
- **目标范围**：`packages/workbench-ui/src/`（由守护进程同源托管于 `127.0.0.1`，先不引入 Electron/Dockview）
  - 顶栏：当前项目只读预检摘要 + `Agent Doctor` 状态指示。
  - 左区：极速派单与「提案—审校 Runbook」发起表单（支持选 `Role`/`Runner`、`pending_dispatch` 5s 倒计时取消/立即发送、`Context Pill` 展示注入知识字节数与 `Pin`/`Mute`）。
  - 中区：任务列表与执行时间线（显示会话上下文占比如 `Context: 64% · 4 turns`、自动轮换标记、`Handoff Card` 摘要、一键「新开干净会话」或「转交其他 Runner」）。
- **验证标准**：
  - `pnpm --filter @vane/workbench-ui test` 与 `pnpm run build` 通过；组件/集成测试验证派单倒计时撤销、`Context Pill` `Pin`/`Mute` 生效、上下文轮换标签与 `Handoff Card` 正确渲染。

#### `P1-12` 极简验证 Web UI：审批/Diff 收件箱、Librarian 确认与知识检索面板

- **前置依赖**：`P1-11`
- **目标范围**：`packages/workbench-ui/src/`
  - 右区：阻塞与审批收件箱（权限放行、`in_review` 验收通过/驳回附理由、`canceled_by_restart` 一键重发、`Librarian` 影子提案 `@codemirror/merge` 并排 Diff 确认）。
  - 底区/切换区：OKF 知识检索框（实时调用守护进程中英/字面混合检索）、新鲜度四态徽章与源码锚点状态展示。
- **验证标准**：
  - UI 集成测试验证权限审批（断线重连防重复提交）、`Librarian` 影子提案 Diff 确认后 L2 文档立即可被知识检索命中、驳回理由落入 L1 `flag_observation`。

#### `P1-13` Phase 1A-0 端到端自动化验收套件（可复现证据包）

- **前置依赖**：`P1-06`、`P1-12`
- **目标范围**：根目录 `tests/e2e/` + `package.json` `test:e2e` 脚本
  - 串联真实 `@vane/knowledge-factory` + 真实 `workspace.db` + 单写者守护进程 + 薄 MCP 代理 + `ReplayDriver` + 临时 Git 仓 + 极简 Web UI API/界面，端到端执行 **C1、C4、C6、T03、T05、T07、T08、T09、T12** 与 **`ADR-0001` 上下文超限自动轮换**。
  - 每次运行结束后在 `tests/e2e/reports/` 生成可复现的脱敏验证报告产物（JSON + Markdown 摘要）。
- **验证标准**：
  - 单条命令 `pnpm run test:e2e` 全绿退出（exit 0），并生成包含全部用例耗时、断言统计与脱敏上下文回执的验证报告文件。

#### `P1-14` T02 知识注入对照实验与多 Agent 真实场景试运行（人工验收）

- **前置依赖**：`P1-13`
- **目标范围**：人工操作 1A-0 极简 Web UI + 真实 `CodexAppServerDriver` / `AcpDriver`
  - 完成 **T02** 10 组同类任务对照（无底座 vs 有知识注入），记录遗漏约束数、重复交代次数、注入字节数与一次通过率。
  - 真实跑通至少 1 次「提案—审校 Runbook」与 1 次 `Librarian` 维护循环（观察上下文自动轮换与接续卡交接体感）。
- **验证标准**：
  - 产出 `docs/benchmarks/phase-1a0-t02-report.md`，附 10 组完整对照数据表与导出的脱敏回执/接续卡，形成 Phase 1A Electron 封装前的 Go/No-Go 结论。

---

## 4. 验收用例与任务映射总表

| 验收项 | 覆盖任务 | 模式 |
| :--- | :--- | :--- |
| **C1** OKF 互操作与 `superseded_by` | `P1-02`, `P1-13` | `[Auto]` |
| **C4** 旧身份命令、转向拒接、重复审批 | `P1-08`, `P1-12`, `P1-13` | `[Auto]` |
| **C6** 中英短词、字面检索、ICU 重建 | `P1-03`, `P1-13` | `[Auto]` |
| **T02** 知识注入对照实验（H1b） | `P1-14` | `[Auto+Human]` |
| **T03** 跨会话接续卡与 `Librarian` 越界隔离 | `P1-08`, `P1-11`, `P1-13` | `[Auto+Human]` |
| **T05** 无 Agent 离线回放演示 | `P1-05`, `P1-13` | `[Auto]` |
| **T07** 5,000 篇性能、内容锚点重定位、5 跳截断 | `P1-04`, `P1-13` | `[Auto]` |
| **T08** 5s 倒计时撤销竞态与 `canceled_by_restart` | `P1-08`, `P1-11`, `P1-13` | `[Auto]` |
| **T09** 写回执丢失防重复副作用 | `P1-08`, `P1-13` | `[Auto]` |
| **T10（诊断部分）** 版本漂移告警与 `codex-acp` 去重 | `P1-05` | `[Auto]` |
| **T12** 多 Agent 并行提案—审校 Runbook（≤2 轮） | `P1-09`, `P1-13`, `P1-14` | `[Auto+Human]` |
| **ADR-0001** Session 隔离与上下文长度自动轮换 | `P1-07`, `P1-11`, `P1-13` | `[Auto]` |
