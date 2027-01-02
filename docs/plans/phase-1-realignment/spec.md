> **2026-12-30 当前顺序**：[工程与验证计划](../phase-1a-development-and-validation.md) 和 GitHub #17 的更新覆盖本发布快照中 R09/T02 人工批准先于 #28/#31 工程的限制。先完成工程与场景自动验证，再交人工验收；T02/H4b 与平台/授权安全门槛未被宣告通过。以下旧正文仅保留追溯，当前任务以 GitHub Issues 为准。

## Problem Statement

2026-12-27 的现行设计已调整为跨 Session 复用与确定性控制面，采用三种 Workspace 模式、恢复优先的五主态/六级派生态、单张 Workspace 账本、受控资源队列与分阶段写安全。现有 Phase 1 规划和已发布子 Issue 仍按原地写域/快照、旧知识字段、独立极简 UI 与较晚价值验证拆分。代码已部分集成，任务仍全部开放；继续原依赖图会积累错误实现或重复开发。

用户需要先保留可小改复用的资源，退出需要大幅改写的旧执行路径，再按当前设计发布可独立验证的任务。

## Solution

完成 Phase 0 和 Phase 1A-0 的两段闭环：

1. 先用知识检索、固定四面板、Codex/Replay、稳定上下文、三栏接续和仓外提案/人审踩坑快环验证 T02 相对人工喂同资料的增量价值。
2. 最小 OS 锁保证 DataDir/人工目标写互斥；完整进程所有权与物理停止验证后，才开放干净普通 Git 仓的独立 detach 双副本、冻结交付与 ACP/静态 Runbook，最后验证 H4b 净收益。

完整 Electron 分发、WIP 和主目录短落盘留给 Phase 1A；后续功能不提前详细拆解。

## User Stories

1. As a personal developer, I want to open an existing clean or dirty project without changing files or staging, so that I can try Vane safely.
2. As a personal developer, I want to import standard OKF documents and legacy Vane extensions, so that I can keep useful knowledge.
3. As a personal developer, I want to keep protocol identity distinct from physical path aliases, so that different documents are not silently merged.
4. As a personal developer, I want to see freshness, lifecycle and verification separately, so that I can judge what a knowledge item proves.
5. As a personal developer, I want to exclude stale, unknown and unapproved knowledge by default, so that my next Agent receives current constraints.
6. As a personal developer, I want to mount shared packs with explicit overrides and snapshot changes, so that shared advice stays controlled.
7. As a personal developer, I want to detect indentation changes and ambiguous source anchors, so that byte checks do not overstate correctness.
8. As a personal developer, I want to find short Chinese terms and literal identifiers, so that I can retrieve relevant project knowledge.
9. As a personal developer, I want to see declared, observed and verified engineering facts, so that a listed command is not confused with a passed test.
10. As a personal developer, I want to preview the stable and dynamic parts of a task brief, so that I can explain and adjust what is sent.
11. As a personal developer, I want to see actual cache visibility rather than guessed cache savings, so that I can assess measured benefit.
12. As a personal developer, I want to connect installed Agents through live capability handshakes, so that new CLI versions remain usable.
13. As a personal developer, I want to use a complete offline Replay workflow, so that I can validate Vane without a real Agent.
14. As a personal developer, I want to rotate a Session using reliable current context or turn count, so that cumulative usage does not cause false rotation.
15. As a personal developer, I want to keep Sessions bound to one Task and Runner, so that parallel work does not mix context.
16. As a personal developer, I want to use one authenticated daemon and one fixed four-panel workbench, so that I have a coherent control surface.
17. As a personal developer, I want to restrict runtime credentials to their actual role and task, so that an Agent cannot approve its own writes.
18. As a personal developer, I want to start read-only tasks immediately and cancel buffered batch dispatch, so that I avoid unnecessary waiting and mistakes.
19. As a personal developer, I want to see one main action and the highest-priority blocker, so that recovery cannot be bypassed by redispatch.
20. As a personal developer, I want to limit rounds, elapsed time and automatic continuations, so that a failed task does not run indefinitely.
21. As a personal developer, I want to distinguish a stop request from confirmed physical termination, so that a surviving writer is not mistaken for a free resource.
22. As a personal developer, I want to receive separate verified facts, Agent claims and unresolved questions, so that another Session can continue responsibly.
23. As a personal developer, I want to review a pitfall or knowledge proposal before it is written, so that useful experience becomes reusable under my control.
24. As a personal developer, I want to recover a partially applied knowledge batch without overwriting external edits, so that approved changes remain reviewable after a crash.
25. As a personal developer, I want to keep conflicting proposals and retire old knowledge only after approval, so that alternatives are not silently lost.
26. As a personal developer, I want to compare Vane with manually feeding the same knowledge, so that I can identify Vane's incremental value.
27. As a personal developer, I want to unlock code writing only after platform ownership and stop controls are verified, so that write safety is an actual gate.
28. As a personal developer, I want to run clean Git tasks in independent detached Workspaces, so that parallel Agents do not write my main directory.
29. As a personal developer, I want to see workspace preparation, ownership and resource waits, so that I know when a task can really start.
30. As a personal developer, I want to continue another independent Workspace while one is preserved, so that a local recovery does not block unrelated work.
31. As a personal developer, I want to receive a complete frozen artifact tied to the tested version, so that uncommitted and untracked outputs are not omitted.
32. As a personal developer, I want to receive an independently replayed clean branch or an explicit dependent patch, so that delivery is not confused with main-directory application.
33. As a personal developer, I want to approve cleanup only after identity and preserved work are verified, so that new or unknown work is not deleted.
34. As a personal developer, I want to run a bounded proposal-review Runbook through Codex and ACP, so that non-convergence returns to a human decision.
35. As a personal developer, I want to reproduce public workflows and failure windows on Windows and macOS, so that platform claims have traceable evidence.
36. As a personal developer, I want to compare serial and parallel end-to-end manual effort, so that concurrency is expanded only when it helps.
37. As a maintainer, I want to reuse compatible modules and replace substantially incompatible scopes, so that architecture realignment avoids carrying an obsolete engine.
38. As a maintainer, I want to keep previous Issue and planning evidence while publishing the new dependency graph, so that the next Agent follows the correct scope.

## Implementation Decisions

- 保留 knowledge-factory、agent-gateway、Runner/Session/Run 账本与公开测试契约。复用既有无损解析、URI 路径解析、FTS5/TS 分词、精确 LF 哈希、协议样本、Replay 和 Session 隔离；小改满足新设计即复用。
- 不集成未合流的旧原地 TaskEngine/snapshot；以新五主态、三模式、WorkspacePort 和统一审批重建执行路径。历史提交/未决现场保留，退出当前执行范围不等于强删工作树。
- 工厂负责解析/检索/锚点/单文件写；编排器负责身份/权限、Target 锁、审批 CAS、持久 intent、备份与逐项恢复。旧工厂级批次权限/进程内锁不再作为生产写入口。
- x_vane 为当前扩展，兼容 x_console；采用双扩展并存时字段相同可去重，冲突则告警/unknown 并停止默认注入，不静默选更弱基准；经批准的新写入采用 x_vane，导入不重写原文。OKF 协议大小写语义与 NFC 逻辑键/物理别名核验分开。仅 type 可导入，不伪造 fresh/verified。
- 双哈希保留缩进，多解/缺基准/传播截断 unknown；期限、上游与实际 Workspace 版本独立复检。旧 sha256 仅在既有精确 LF 契约/实际匹配可确认时映射，双基准冲突 unknown。采用无源码锚点规则卡只有在显式确认内容/挂载快照为有效基准且声明的来源/环境依赖仍有效时可 fresh；无基准或依赖不明 unknown，批准不生成执行 verified；pitfall 必须绑定适用源码/环境与复现依据。L2/L3 默认仅 stable+fresh；共享快照显式更新与 overrides。
- project_facts 先做显式声明索引；执行观测从 Run 证据派生，区分 declared/observed/verified，绑定依赖和工具链/环境，不内置 Repo-Map 或第二记忆库。
- TaskBrief Tier 0～3 确定性组装；实际输入/缓存可见性单独计量，未知 null/unknown，相同有效快照字节一致不保证厂商缓存。
- Doctor 用真实能力/握手，取消版本上限。Session 仍强绑 Task/Runner；真实瞬时水位或轮数兜底，累计 Token/compact 不直接触发容量轮换。
- Task 只持久化 draft/queued/active/done/canceled，恢复等六级状态派生唯一主动作；createTask 保留可空 trigger_meta_json 记录来源，不建设事件引擎；ExecutionIdentity 纳入 Workspace/owner incarnation，需求版本/旧 epoch 迟到反馈只审计。
- DataDir 单写者使用 WAL+FULL，macOS fullfsync；公开 HTTP/WS/MCP 回环鉴权前置。管理与 projectId + Task/Run/role/accessMode/Workspace 作用域凭证分开，Worker 不拥有审批权。
- 采用同一固定四面板 workbench-ui，后续桌面复用；HTTP MCP 能力探测与早期 TS stdio 薄桥，不构建第二套验证 UI。
- 为消除纯 TS 与可靠跨实例 DataDir/Target 锁的冲突，前置同一个 vane-mcp 的最小锁子命令；这是本轮已批准的实施顺序，不引第二原生二进制/N-API/Rust 调度器。完整受控启动/Job/进程组是独立的代码写门槛。
- workspaces 单表承载 lastOpId/phase/ownerEpoch/payload 与复用现有审计；仓外 sidecar、稳定锁和五步准备，DB 事务内不做 Git/扫描/等待。R11 纯注册/物化可先准备；执行白名单 Setup 前必须有对应平台和实现版本的 R10 受控启动/所有权/物理停止证据及明确授权，缺证据暂停所需 Setup、不标 ready、不派发；unknown 不盲目重跑。
- 干净本地提交代码写唯一使用 detach Worktree；可变环境独立，四类资源队列有界/可取消，idle 执行槽与进程/Workspace 占用分开。
- 写方确认停止后完整冻结；候选在实际目标版本重放与验证，短锁 CAS 创建唯一分支。Task done 依据显式交付契约，不隐含主目录应用。
- 子1先验单项 pitfall 批准/索引恢复；子2在同一目标包验新旧两文件替代链/恢复，完整跨包30文件与主目录批次留 Phase 1A。踩坑与 Librarian 提案同一审批/恢复入口，内容相同才去重，互斥方案保留，获批后才退役旧卡；恢复/索引失败显示未生效。
- 提案—审校 Runbook 静态阶段、最多两轮审校；首轮全过提前结束，未收敛交人工 arbitration，避免逐小步人工干预。
- T02/H4b 是独立人工阶段决策，未达到预先约定条件回调。R09/R16 仅在用户依据对应代码/知识/配置版本的证据明确批准继续后以 completed 关闭，并保存决策出处；回调/证据不足保持 OPEN 和 ready-for-human，原生依赖关闭不等于人工放行，R11/R14 开工须引用对应版本的 T02 证据及 R09 正向继续记录，回调或证据不明不得进入执行队列。R16 的后续放行采用同样规则。最小锁可早做，完整双副本案例不阻塞早期只读价值试验。
- 旧父 Issue 保持不改；发布新 Spec/子 Issue 的原生父子/阻塞关系，并按已批准映射标替代旧子 Issue，历史实现不冒充新验收通过。

## Testing Decisions

- 主验收入口是 daemon 的公开 HTTP/WS/MCP 行为，工作台/CLI 作为客户端；从打开项目到派单、审批/恢复、接续与交付验证外部行为，减少分散测试接缝。
- 在 daemon 落地前，继续使用既有 knowledge-factory 公开导入/检索/复检入口和 AgentDriver/Replay/Session 契约；系统原语经同一 vane-mcp CLI 的真实多进程夹具验收。
- Replay 与真实 SQLite/Git/FS/受管进程验证竞态，使用确定性阶段屏障；只 mock 不可控真实模型，不用内存数据库/PID 假象证明平台安全。
- 覆盖当前阶段的 C/T/W/S 案例，逐项区分 Phase 0、子1、子2与延期平台/VM/真实模型条件，避免旧编号/阈值漂移。
- 新版 CLI/未知事件、0 测试收集、缺缓存指标、多解锚点、缩进变化、迟到身份、恢复优先、跨实例锁、准备/落盘断点、幸存进程、完整冻结及不收敛 Runbook 是必测外部失败行为。
- 既有解析/检索/新鲜度、驱动/Replay、运行账本/Session 测试和演示提供前例；更新旧行为断言，旧证据保留版本与适用范围，不以历史通过证明新设计。
- 双端证据包记录源码/配置、操作与状态、实际目录与身份、文件/index 前后摘要、命令退出码/收集数、p50/p95和限制，排除凭证。
- T02 区分原流程、人工喂同资料和 Vane，控制知识快照/熟悉度/模型/冷热缓存；H4b计完整端到端人工投入，Vane 与 Agent 进程树 CPU/内存分开。缺平台或真实试用证据明确未验证。

## Out of Scope

- Phase 1A 的完整 Electron/通知/Quick Inbox/休眠、Windows NSIS/解压双形态与 macOS JIT 签名/完整分发。
- WIP 稳定快照、特殊 Git 高级支持、主目录快捷 apply、完整跨包30文件批次与对应恢复链。
- Phase 1B 外部写租约/进程控制移交、macOS 干净 VM DMG 与只读 Cron；外部只读/Hook 在 1A 优先于 Cron。
- 自由布局、知识/代码图谱、自动 Repo-Map/切片/共享黑板、L1 聚类、通用事件引擎、插件框架与重计算下沉。
- 非 Git 整目录快照、原地 Agent 写引擎、第二 helper、内置 Go/Python 运行时。
- 删除活动/未知归属工作树、未提交用户改动或既有研究资料；修改或关闭旧父 Issue。

## Further Notes

设计基线：2026-12-27 的五份权威文档及设计提交 152314a；代码核对基线 01023b3a，旧未集成执行器 7093a1c。本 Spec 是重规划，不宣称新功能已实施或平台门槛已通过。

发布后现场复验：旧 7093a1c 提交及 t3/task-engine、t3/verify-p1-08-tests 两分支仍可读取；当前 Git 仅登记主树，C:\Users\inthe\.t3\worktrees\Vane 目录为空。原工作树绝对路径及其中 dirty/ignored 现场未确认，不声称这些未提交资源已完整保全；本次核验未执行删除操作。

用户于 2026-12-27 已批准主验收接缝、最小锁前置顺序、扩展冲突/无锚点基准/批次阶段分配、16 票粒度/直接依赖及两个人工门槛标签。ADR-0003 已接受，旧 ADR 冲突按章节标替代，有效 Session 基数和历史协议证据保留。
