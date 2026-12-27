# ADR-0001: Task、Runner、Run 与 Session 执行模型及会话轮换策略

- **状态**：已接受，部分决策由 [ADR-0003](./0003-workspace-isolation-and-trust-model.md) 替代（2026-12-27）
- **日期**：2026-12-25
- **影响范围**：`packages/agent-gateway`、`packages/orchestrator`、`packages/workbench-ui`、`runtime/workspace.db`

---

## 1. 背景与问题

Vane 坚持 ZeroLLM（BYO-Agent）架构，通过官方原生接口（如 `codex app-server`）或标准协议（ACP）调度本机已安装的外部 Agent CLI。在进入 Phase 1 编码前，必须明确五个容易混淆的核心实体之间的边界与映射关系：

1. 业务上的逻辑任务（`Task`）与官方 CLI 维护的底层会话/线程（`Session`）是 `1:1` 还是 `1:N`？
2. 当任务经历审校驳回、人工中止、切换 Agent 或单会话上下文过长时，底层 `Session` 应当复用还是新建？
3. 同一类底层驱动（如 Codex / ACP）需要按不同模型、参数与并发上限配置多个执行配置时，由哪个实体承载？

如果不预先固化这些边界，后续编排器将出现串上下文、脏会话污染、`maxConcurrency` 无处归属、以及长对话上下文膨胀导致执行质量下滑等问题。

---

## 2. 决策：六元正交模型与映射基数

> 2026-12-27：实体职责、Session 强绑 Task/Runner 与映射基数继续有效；图中的原地 snapshotRef/writeScope 解释由 ADR-0003 的三模式 Workspace、完整冻结与交付契约替代。

系统在原有 `Role` / `Task` / `Run` / `Runbook` / `Handoff` 骨架上，正式将 **`Runner`** 与 **`Session`** 提升为一等实体，形成如下关系：

```text
Role (Worker | Librarian)
  │ defaultRunnerId (可按 Task 覆盖)
  v
Runner (driverType + command/model/args + maxConcurrency + contextWindowPolicy)
  │ 1 : N (并发受 maxConcurrency 限制)
  v
Session (外部 CLI 会话 / 线程：active | idle | rotated | tainted | closed)
  ^
  │ 1 Task : N Session (严格禁止跨 Task 共享 Session)
  │ 1 Session : 1..N Run (正常复盘/续跑可复用；触发隔离或上下文阈值则轮换)
  │
Task (逻辑任务：kind, role, runnerId, writeScope, requirementRevision)
  │ 1 : N
  v
Run (单次执行尝试：ExecutionIdentity, sessionId, snapshotRef, contextReceipt, handoffCard)
  │ 1 : 1..N (在线 steer 或续轮可能产生多个 CLI Turn)
  v
CLI Turn (底层驱动内的单轮请求/响应)
```

### 2.1 各实体职责边界

| 实体 | 职责 | 严禁承担的职责 |
| :--- | :--- | :--- |
| **`Role`** | 系统权限边界（`Worker` vs `Librarian`）、写域规则、默认绑定的 `Runner` | 严禁向模型硬编码注入特定提示词或冗长规范 |
| **`Runner`** | 可复用的外部 Agent 执行配置：驱动类型（`codex_app_server` / `acp` / `replay` / `external_mcp`）、命令与模型参数、并发上限 `maxConcurrency`、上下文窗口与轮换阈值配置 | 不持有单个任务的业务状态或写域锁 |
| **`Task`** | 逻辑任务单元：目标、类型（`general` / `kb_maintenance`）、`writeScope`、需求版本 `requirementRevision`、完成模式（`requires_human_review` / `auto_on_receipt`）与任务状态机 | 不直接绑定单一底层 CLI 进程句柄 |
| **`Run`** | 某次具体派单尝试：绑定 `ExecutionIdentity`（`runId`、`runEpoch`、`expectedTurnId`、`requirementRevision`）、运行前快照、冻结的上下文回执与确定性接续卡（Handoff Card） | 不跨多次派单复用同一 `runId` |
| **`Session`** | 对应一个官方 CLI 底层会话/线程（例如 Codex `thread_id` 或 ACP `session_id`），记录生命周期状态与上下文长度用量（token/字符估算与轮次） | **绝不跨 `Task` 共享**；不替代 `Task` 充当持久化真相源 |

---

## 3. Session 复用与强制轮换策略

### 3.1 严格隔离底线

- **跨 Task 零共享**：每个 `Session` 强绑定 `(taskId, runnerId)`。不同 `Task`（包括同一 `Runbook` 中不同 `Step` 实例化的 `Task`）必须使用各自独立的 `Session`，避免历史对话污染与写域错位。
- **`Librarian` 永远冷启**：所有 `kind: 'kb_maintenance'` 任务每次 `Run` 必须创建全新的干净 `Session`，确保影子提案可复现、不受历史整理过程干扰。

### 3.2 条件复用（`idle` → `active`）

仅当**同时满足**以下全部条件时，同一 `Task` 的下一次 `Run` 才复用上一次 `Session`：

1. `Task.kind === 'general'`；
2. 目标 `Runner`（含驱动类型与核心模型配置）与该 `Session` 一致；
3. 该 `Session` 状态为 `idle`（未被标记为 `tainted`、`rotated` 或 `closed`）；
4. 底层 CLI 会话仍可恢复/连通；
5. **通过上下文长度守卫（Context Length Guard）检查**。

典型合法复用场景：审校驳回后的小幅返修、同一任务内正常追问补充、审批通过后在同一上下文中继续推进。

### 3.3 强制新建干净 Session + 注入接续卡的五类触发条件

> 2026-12-27：污染、换 Runner、手动重置和丢失会话的触发条件保留；容量判断与接续卡内容按 ADR-0003，接续区分已核验事实、Agent 回报和未决事项。

只要命中以下任意一条，编排器必须结束/归档旧 `Session`，在目标 `Runner` 上新建干净 `Session`，并将上一次 `Run` 的确定性 **Handoff Card**（目标、已完成成果、已改动文件、未决问题、下一步）连同开场快卡一并注入新 `Session`：

| 触发场景 | 旧 Session 状态迁移 | 新 Run 记录的 `rotationReason` | 说明 |
| :--- | :--- | :--- | :--- |
| **1. 上下文长度超阈值** | `idle` → `rotated`（并关闭底层会话） | `context_limit` | 防止在上下文已非常长的情况下继续复用导致质量退化、延迟飙升或静默截断 |
| **2. 方向跑偏人工中止（`stopped`）** | `active` → `tainted`（永久禁止复用） | `session_tainted` | 避免污染历史继续影响后续执行；Handoff Card 明示保留与舍弃范围 |
| **3. 切换 Runner / Agent** | `idle` → `closed` | `runner_switched` | 跨工具/跨模型交接（如 Codex → Antigravity） |
| **4. 用户手动重置会话** | `idle` → `closed` | `manual_reset` | UI 提供「新开干净会话继续」按钮 |
| **5. 底层会话不可恢复 / 重启丢失** | `*` → `closed` | `session_lost` | 守护进程重启或外部 CLI 退出导致句柄失效 |

### 3.4 上下文长度守卫（Context Length Guard）细则

> 已由 ADR-0003 替代：可靠瞬时上下文水位或 maxSessionTurns 兜底；累计/估算 usage 仅用于会计展示，compact 信号本身不强制轮换。以下保留为历史设计。

为落实“避免上下文已经很长时继续复用同一 Session”的要求，每个 `Runner` 持有可配置的 `contextPolicy`：

```typescript
export interface RunnerContextPolicy {
  readonly contextWindowTokens: number;       // 模型上下文窗口上限（按模型默认表或用户覆写）
  readonly rotationThresholdRatio: number;    // 软轮换阈值，默认 0.70（70%）
  readonly maxSessionTurns: number;           // 单会话最大累计轮次兜底，默认 20
  readonly hardTokenBudget?: number;          // 可选绝对 token 预算上限（取与 ratio 计算值的较小者）
}
```

用量计量遵循三级优先级（绝不依赖额外大模型调用）：

1. **驱动原生上报优先**：若 `CodexAppServerDriver` / `AcpDriver` 事件流上报 `inputTokens` / `contextTokens` 或触发服务端 compaction/truncation 提示，直接以官方上报为准；一旦收到 compaction/truncation 信号，下次 `Run` 强制轮换（`rotationReason: 'provider_compaction'`）。
2. **确定性本地估算兜底**：当驱动未上报精确 token 时，累加该 `Session` 历次注入的 `TaskBrief`、在线 `steer` 增量、以及接收的文本与工具事件负载，按确定性保守估算器（如中文按 `1 char ≈ 1.5 token`、ASCII 按 `4 chars ≈ 1 token`）维护 `estimatedTokens`。
3. **轮换前可见反馈**：在 `Context Pill` 与任务卡片上展示当前会话上下文占比（如 `Context: 64% · 4 turns`）；触发自动轮换时，在上下文回执与时间线中显式记录“因上下文达阈值（72%）已自动切换干净会话并注入接续卡”，保证行为完全透明。

---

## 4. 并发调度与写域锁耦合规则

> 已由 ADR-0003 替代：独立 Workspace 与四类资源协调；确认执行结束及实际写方停止后才释放执行许可，未决副本保全，其他副本可继续。以下原地 writeScope 锁及立即释放规则为历史设计。

一个 `queued` 状态的 `Task` 仅在同时满足以下两道闸门时才能启动新 `Run`：

1. **Runner 并发闸门**：目标 `Runner` 当前占用槽位的活跃 `Run` 数 `< runner.maxConcurrency`；
2. **写域互斥闸门**：`Task.writeScope` 与所有活跃 `Run` 或处于 `pending_review_changes` 状态的 `Run` 的写域均无重叠。

槽位释放规则：

- `Run` 处于 `waiting_human`（等待人工审批）时，默认**保留** `Runner` 槽位（`holdsSlotWhileWaitingHuman = true`，可按 Runner 配置），避免后台堆积过多悬空外部 CLI 子进程；
- `Run` 结束或中断后若因存在未确认磁盘改动进入 `pending_review_changes`，**立即释放 `Runner` 并发槽位**（底层 CLI 已不再执行），但**继续持有 `writeScope` 写域锁**，直至用户在恢复卡完成处置。

---

## 5. `runtime/workspace.db` 持久化表设计增量

> 2026-12-27：Runner/Session/Run 的持久化关系和 WAL+FULL 保留；旧计量列不证明瞬时水位。当前增加单张 workspaces、五主态与 macOS fullfsync，按 ADR-0003 迁移，以下旧字段清单不构成当前完整 schema。

在原 `runtime/workspace.db` 6 表基础上，正式纳入 `runners` 与 `sessions` 两张核心表（均遵循 `WAL` + `synchronous = FULL` + `foreign_keys = ON`）：

- **`runners`**：`runner_id (PK)`, `name`, `driver_type`, `command_json`, `default_model`, `max_concurrency`, `context_window_tokens`, `rotation_threshold_ratio`, `max_session_turns`, `holds_slot_while_waiting_human`, `enabled`, `updated_at`。
- **`sessions`**：`session_id (PK)`, `task_id (FK -> tasks)`, `runner_id (FK -> runners)`, `external_session_id`, `status` (`active | idle | rotated | tainted | closed`), `turn_count`, `reported_tokens`, `estimated_tokens`, `context_limit_tokens`, `compaction_detected`, `created_at`, `updated_at`, `closed_at`。
- **`runs`** 新增外键列：`session_id (FK -> sessions)`, `runner_id (FK -> runners)`, `rotation_reason`（可空）。

---

## 6. 后果与验证约束

### 正面收益

- **清晰可推理**：开发者与 UI 都能一眼区分“这是第几个任务、跑在哪个 Runner 上、第几次尝试、复用了还是轮换了哪个 CLI 会话”。
- **长任务质量可控**：上下文长度守卫自动触发干净会话 + 确定性 Handoff Card 交接，在不引入隐藏 LLM 摘要调用的前提下避免上下文腐烂。
- **并发与隔离解耦**：`Runner.maxConcurrency` 管外部工具资源上限，`Task.writeScope` 管磁盘写安全，两者互不干扰。

### 必须覆盖的自动化验证项

> 2026-12-27：以下第 1/2/4 项隔离与复用要求继续有效；第 3 项累计/compaction 判定和第 5 项原地锁释放由 ADR-0003 与新 R03/R06/R12 验收替代。历史验证不代表新设计通过。

1. 不同 `Task` 绝不复用同一 `Session`（包括并行 Runbook 步骤）。
2. 同 `Task` 同 `Runner` 正常返修复用 `idle` 会话；`tainted`（人工停止）绝不复用。
3. 会话累计上下文达到 `rotationThresholdRatio`（分别测试驱动原生 token 上报与确定性估算兜底，以及 `provider_compaction` 事件）时，旧会话标 `rotated` 并关闭，新会话自动携带 Handoff Card 启动。
4. `Librarian`（`kind: 'kb_maintenance'`）连续两次执行强制使用不同 `Session`。
5. `Runner.maxConcurrency` 满载时后续任务保持 `queued` 并展示清晰阻塞原因；`pending_review_changes` 释放 Runner 槽位但保持写域锁。
