# ADR-0003：Workspace 隔离、知识信任与阶段写安全

> **2026-12-30 顺序补充（用户最新授权）**：[工程与验证计划](../plans/phase-1a-development-and-validation.md) 覆盖本文第 9 项中 R09/T02 人工继续批准先于 R11/R14 工程的要求。先完成 #28～#33 工程及场景自动验证，再集中人工验收；T02/H4b 保持待验收，不代表后续完整 Phase 1A 已放行。对应平台/实现版本的 OS 所有权、物理停止、Setup 授权与审批 CAS 门槛继续有效。以下原始决策保留用于追溯，冲突的工程顺序以本补充为准。

- 状态：**已接受（Accepted）**；用户于 2026-12-27 批准完整草案与默认规则。
- 日期：2026-12-27。
- 依据：2026-12-27 设计基线 152314a（主规范、并发专篇、验收矩阵、术语表、决策台账）。
- 范围：当前 Phase 0 + Phase 1A-0；本决策不代表实现/平台验收通过。
- 覆盖关系：部分替代 ADR-0001 的轮换/写锁释放和旧规划；ADR-0002 的历史协议样本仍为带版本证据。

## 背景

已集成解析、FTS5、驱动和 Session；未集成旧原地 TaskEngine。现行设计去掉 in_place，知识信任规则和恢复优先状态已变化。继续旧分层图将把代码写安全、价值验证与知识审批边界放错位置。

## 保留的有效决策

ZeroLLM/BYO-Agent；Role/Runner/Task/Run/Session/Step 的正交职责；Session 强绑唯一 Task/Runner；Librarian 每次干净 Session；独立纯 TS knowledge-factory；单写者运行账本、Replay 和官方驱动能力适配。

## 已接受的决策

1. **Workspace 三模式与五主态**：read_only、external_proposal、worktree；受支持 Git 代码写仅独立 detach 副本。Task 只持久化 draft/queued/active/done/canceled；恢复→确定未发的重启取消→waiting_human→in_review→停止失败→pending_dispatch 派生唯一主动作。准备/资源等待用原因字段。
2. **运行身份**：Workspace/owner incarnation 与 runId/runEpoch/expectedTurnId/requirementRevision 绑定控制与回执；旧身份只审计，预约/finalize CAS 不替代旧写方物理停止。
3. **Session 水位**：可靠 currentContextTokens 超阈或 maxSessionTurns 兜底；累计/估算 usage 仅会计展示，不冒充当前窗口，compact 本身不必轮换。其他污染/换 Runner/重置/丢失条件保留。
4. **知识信任**：x_vane 兼容旧 x_console；精确 LF 保留缩进，多解/缺基准/截断 unknown，期限/上游/环境独立复检。L2/L3 默认 stable+fresh，L1/待审/失效排除；仅 type 可导入但不伪造验证。project_facts 分 declared/observed/verified，Tier 0～3 稳定组装不承诺厂商缓存。
5. **单写者与写职责**：运行账本 WAL+FULL/macOS fullfsync；缓存 NORMAL。编排器负责审批/Target 锁/intent/备份/逐项恢复，工厂只做单文件 atomic IO 与派生检索。历史未决工厂批次先保全对账，不把恢复记录随缓存删除。
6. **平台放行与最小前置**：同一个 vane-mcp 二进制承载 OS 文件锁/受控启动/桥与唤醒。先交 R07 DataDir/Target 最小锁，以支持子1真实跨实例单写者/人工知识批准；完整 Job/进程组与物理停止在 R10 验证后才开放代码写。R11 的纯注册/物化可先准备，但执行白名单 Setup 前必须有对应平台和实现版本的 R10 受控启动/所有权/物理停止证据及明确授权；缺证据暂停所需 Setup、不标 ready、不派发，unknown 不盲目重跑。不引第二 helper、N-API 或 Rust 调度器。
7. **Workspace 生命周期**：单张 workspaces 记录 op/phase/epoch/payload，仓外 sidecar 与稳定锁，准备五阶段对账；Git/扫描/IPC/等待不在 DB 事务内。可变依赖独立；四类单资源队列不升级/互等，idle 执行槽和常驻进程占用分开。
8. **完整冻结与保全**：写方实际停止后完整成果冻结，绑定真实基线/目标/需求版本；重放并验证候选后 CAS 创建干净分支。不能交付则保留成果/依赖 patch，不误报 done。7 天只标待清理，未知/外部/新改动不删。
9. **单套工作台与阶段决策**：固定四面板复用到桌面；公开 daemon HTTP/WS/MCP 为主验收面，既有模块公开面与同一 native CLI 为补充证据。子1 Codex/Replay/只读提案先验 T02，子2干净双副本/ACP/Runbook验 H4b；两个决策由人按预定标准确认；仅依据对应代码/知识/配置版本证据明确继续才 completed 关闭人工关卡，并保存决策出处，回调/证据不足保持 OPEN。原生 blocker 关闭不替代继续记录，R11/R14 开工须引用对应版本 T02 证据和用户正向继续记录，回调或证据不明不得进入执行队列；R16 的后续放行采用同样规则。

## 对旧 ADR 的具体覆盖

| 旧口径 | 新口径 |
| --- | --- |
| ADR-0001 累计/估算上下文、compaction 轮换 | 真实瞬时水位，否则轮数；保留会计指标 |
| pending_review_changes 立即释放 Runner、持原 writeScope 锁 | 确认执行结束/实际写方停止才释放执行许可；未决 Workspace 保全门控，其他副本可继续 |
| RuntimeStore 八表与原地恢复 | 八表有效部分保留，新增单张 workspaces；主目录 apply 为后续单次批准恢复操作 |
| 旧工厂批次作为生产写控制入口 | 编排器同一审批/Target/attention_items，工厂单文件 IO |
| 多解锚点择最小行仍 fresh | unknown；精确 LF 计算复用 |
| 旧独立验证 UI、全编排后 T02 | 同套固定四面板，两个价值/安全子阶段 |

ADR-0001 已按相应章节标记部分被替代，仓库术语表已同步；ADR-0002 保留历史协议样本，其历史实施门控不再作为当前执行条件。有效实体关系和录制证据保持可追溯。

## 已批准的具体默认规则

- 新旧扩展并存：x_vane/x_console 同字段等价可去重；冲突告警、freshness unknown/禁默认注入，不静默选弱旧基准。批准的新写入用 x_vane，导入不自动重序列化旧文档。旧 sha256 仅在既有精确 LF 契约/实际选定字节匹配可确认时映射 exactLfSha256，冲突不放行。
- 路径：保留原生路径与协议 ID；NFC 用于逻辑键，协议大小写不变。同键多物理文件拒绝，不因 Windows 查找统一 lower-case。
- 无源码锚点知识：规则卡须显式确认内容/挂载快照为有效基准，记录批准/来源摘要与声明依赖；涉及源码/工具/环境的知识复检这些依赖，pitfall 绑定复现与适用版本。内容/依赖/期限仍有效才可 fresh；缺基准或依赖不明 unknown。fresh 仅是当前依据有效，不生成执行 verified。使用既有批准账本/派生索引保存依据，不增加第二记忆库或 OKF 必填字段。
- 批次阶段：子1仅单文件批准/索引恢复；子2同包新旧两文件替代对与中断恢复；Phase 1A 再验跨包30文件与主目录完整批次。两文件只是首个可验证路径，不是永久产品容量上限；未经对应平台/范围验证不开放更大写能力。

上述规则及最小锁顺序已获用户批准，是对研究 Q1/Q2/Q3/Q5 的具体落地决定。实验的数字/资源要求在 R09/R16 前置准备阶段固定，不在本次凭空设阈值。

## 实施与验证限制

- 最小 DataDir/Target 锁提前到子1、完整进程控制作为独立门槛的顺序已接受；真实平台能力尚待 R07/R10 验证。
- 无声明锚点/核验来源的 stable 条目只能导入，不能自动推 fresh；按上面的内容/依赖基准补足依据或继续 unknown，不自行添加 OKF 必填字段。
- 所有 OS/沙箱/进程/平台保证须真实夹具证据，租约/裸 PID/内存 mutex 无法替代；未知状态保全。
- T02/H4b 的质量/成本/继续标准在实验前固定；候选次数/预算不当已验证 SLO。

## 后果

可小改资源保留，大幅不适配的原地引擎/工厂批次权威入口不再承接。最小系统锁前置增加少量原生工程，但避免“TS价值优先”被错误理解为可无安全基础放行跨实例写。完整写平台/双副本/桌面与 WIP 仍分别验收，减少一次性全集门槛。
