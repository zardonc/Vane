# Vane 术语表（GLOSSARY）

更新日期：2026-12-25。统一代码实现、文档与协作 Agent 对 Vane 核心概念的命名，避免口径漂移。

| 术语 | 一句话定义 | UI 面向用户通俗表述 |
| :--- | :--- | :--- |
| **Project（项目）** | 绑定本地目录（可选 Git 仓）、已挂载知识包及运行态任务账本的工作空间单元 | 项目 |
| **ZeroLLM / BYO-Agent** | 底座不接模型 API Key、不内置推理循环，仅通过通用协议或官方原生接口调度本机已安装的外部 Agent | 本地连接你已有的 AI 工具 |
| **单写者架构（Single-Writer Daemon）** | Vane 运行态由本地守护进程作为全局唯一数据库写者；CLI 与 MCP 为零原生依赖薄代理，桌面未开时自动无窗口拉起守护进程 | 后台本地服务 |
| **`Role`（系统角色抽象）** | 定义权限边界、允许写域与默认 `Runner` 的系统层抽象（不向模型硬编码注入特定提示词），首版内置 `Worker` 与 `Librarian` | 执行角色 / 管理员 |
| **`Runner`（执行器配置）** | 外部 Agent 的可复用执行配置与并发槽位实体（绑定驱动类型、命令/模型参数、`maxConcurrency` 与上下文轮换策略），由 `Role` 默认指向并可按 `Task` 覆写 | AI 执行配置 |
| **`Session`（底层 CLI 会话）** | 对应外部 CLI 的一次真实会话/线程（`active`/`idle`/`rotated`/`tainted`/`closed`），强绑定单个 `(Task, Runner)` 绝不跨任务共享；上下文超阈值、方向跑偏或换 Runner 时自动轮换新会话并注入接续卡 | 底层 AI 会话 |
| **`Librarian`（知识库管理员）** | 专用于执行 `kind: 'kb_maintenance'` 知识库维护特殊任务的系统专属角色，可绑定任意 `Runner`，每次运行强制新开干净 `Session` 并仅通过影子提案更新 L2 知识 | 知识库管理员 |
| **`Task` / `Run` / `Step`** | `Task` 是逻辑任务单元（`1:N` 对应 `Run` 与 `Session`，含 `in_review` 与 `paused`）；`Run` 是某次具体执行尝试；`Step` 是流程模板中的单步定义，实例化为独立 `Task` | 任务 / 本次执行 / 步骤 |
| **`Runbook`（流程模板）** | 由若干声明独立输出写域与 `dependsOn` 依赖的 `Step` 组成的静态流程模板（非低代码条件流引擎），首版内置「提案—审校 Runbook」 | 协作流程模板 |
| **OKF Concept ID / 内部主键** | 对齐 OKF v0.3 的概念标识（Bundle 内大小写敏感相对路径去掉 `.md`；路径引用先按文档相对或 Bundle 根相对解析再规范化）；底座内部主键为 `(pack_id, rel_path_without_ext)` 防跨包冲突 | 文档路径 / 知识条目 |
| **知识关系（`x_console.relations`）** | 用户确认的 `{type, target}` 列表；`type` 为 `depends_on` / `derived_from`，`target` 遵循 OKF URI 路径解析，保留未知字段且不要求 `synced_hash` | 关联知识 |
| **知识工厂（L0～L3）** | 按信任度与生命周期分四层：L0 运行账本、L1 原始素材与 `flag_observation`、L2 项目可写编译知识、L3 跨项目只读共享包与 Skills | 项目知识 / 共享技能库 |
| **`flag_observation`** | 前台任务执行或人工审批附理由时顺手投递至 L1 的轻量观察线索，供后续 `Librarian` 整理成 L2 更新提案 | 知识线索 / 待整理记录 |
| **新鲜度四态（`freshness`）** | 外置索引计算的派生状态：`fresh`（最新）、`stale`（上游或锚点已变、既有 `stale_after` 到期）、`updating`（写批次进行中）、`unknown`（缺校验基准、来源缺失或无效期限） | 最新 / 已过期 / 更新中 / 未知 |
| **开场快卡（`x_console.entry_node: true`）** | 文档自身通过 `x_console.entry_node: true` 标记的项目摘要卡（正文 UTF-8 字节 ≤4096 才具备默认内联资格；超预算保留全文并告警、禁用默认内联），每次派单按资格默认内联，也可手动勾选同步至 `AGENTS.md` 受管区段 | 项目速览卡 |
| **派单 vs 公告** | 需唤醒外部 Agent 动手执行并要求带证据回执的称为「派单」；仅落盘备查、不唤醒 Agent 的称为「公告」 | 派发任务 / 写入记录 |
| **派单四件套（`TaskBrief`）** | 派单简报的固定四要素：① 目标与现状；② 验收/自检条件；③ 内联开场快卡与知识指针（配 MCP 按需查）；④ 期望回执格式（结论 + 证据 + 落盘路径） | 任务简报 |
| **写域（Write Scope）** | 某写任务允许修改的路径边界；普通 `Worker` 默认等于 `cwd` 减去知识包目录，Runbook 步骤声明各自不重叠输出文件实现真并行 | 任务写入范围 |
| **Git 临时 Index 快照** | 复制用户真实 `.git/index` 作 `GIT_INDEX_FILE` 起点并用 `git write-tree` 挂私有 ref，回滚用 `git restore --worktree` 绝不动用户暂存区 | 运行前安全快照 |
| **恢复卡（Recovery Card）** | 任务中断/崩溃产生未确认文件改动时出现在收件箱的处置卡片，合并展示仓内 Git 与仓外知识包快照，支持「全留/全回 + 勾选例外」与冲突单列 | 文件恢复确认卡 |
| **`ExecutionIdentity`** | 执行与控制命令绑定的四元组身份：`runId`、`runEpoch`、`expectedTurnId`、`requirementRevision` | 本轮执行 / 第 N 版要求 |
| **`pending_dispatch` / `canceled_by_restart`** | 手动新建/插单默认进入的防误操作倒计时缓冲态（5s，可配 0s）；崩溃重启遗留待发转为 `canceled_by_restart` 并在收件箱出「一键重发」卡 | 即将发送 / 重启后未发送 |
| **接续卡（Handoff Card）** | 任意执行结束或中断后确定性生成的交接摘要（目标/已完成/改动文件/未决问题/下一步），零额外模型调用，一键转交下一位 Agent | 交接摘要卡 |
| **上下文回执 & `Context Pill`** | `Context Pill` 展示“本次注入知识与字节数”并支持 `Pin`/`Mute`；执行后冻结保存为可导出的「上下文回执」 | 已注入知识（点开调整） |
| **源码锚点（`x_console.anchors`）** | 知识文档声明的 `{path, lines: [start, end], sha256}` 代码引用（行号 1-based inclusive，对行范围内容算哈希）；行号偏移先按内容重定位，内容变更或找不到才标 `stale` | 关联代码位置 |
| **锚点校验基准** | 源码按 CRLF/LF 统一 LF，inclusive 行范围以 LF 拼接并按 UTF-8 算 SHA-256，不额外添加末尾换行；缺基准或来源为 `unknown`，重定位只更新缓存行号；相同内容多候选优先缓存位置、否则最小行号，并报告无法确定语义身份 | 代码内容校验 |
| **显式知识写批次（Write Batch）** | `beginWriteBatch` 只记录指定包／路径范围及 `updating`；`commitWriteBatch` 只应用调用方显式提供的完整文档及 `base_sha256`，不序列化全包、不改无关 Markdown；进程内失败恢复原件，恢复失败保留证据和锁，不承诺跨文件断电原子性 | 确认知识更新 |
| **`Agent Doctor`** | 外部 Agent 环境自检面板：探测可执行路径、支持版本区间、认证/握手状态、能力标签与排查指引，并自动去重同一工具的多入口 | AI 工具环境体检 |
| **`ReplayDriver`** | 按录制或手写事件脚本回放的驱动实现，支撑确定性 CI 自动化测试与无 Agent 离线演示 | 离线演示模式 |
| **`external_mcp`** | 第二梯队外部宿主（T3 Code、OpenCode 等）经薄 MCP 代理接入的模式；1A 末开放只读/状态上报，1B 补齐代理自动心跳写租约 | 外部工具接入 |
