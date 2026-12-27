# Phase 1 资源审计与旧任务处置

日期：2026-12-27。核对代码 HEAD `01023b3a3ff95ecd84abaa6b7b0eb9f486247f6637975c0bb2356a08969d3214`；设计 HEAD `152314aabb92f7ed04c4dfe1a9cda703c7575131`，设计工作区干净。以下为静态源码与完整 Issue 核对，不是新标准下的运行验收。

## 规划与 Issue 事实

旧 [阶段计划](./phase-1-plan.md) 为 2026-12-25 的 14 票分层拆分；[原样归档](./archive/phase-1-plan-2026-12-25.md) 保存完整正文。已批准调整见 [调整计划](./phase-1-realignment-plan.md)。

完整读取 [#1](https://github.com/zardonc/Vane/issues/1) 与 #2～#15 的正文、评论、标签和原生子关系；发布前（2026-12-27）全部 OPEN、无评论，#1 的 14 个原生子任务仍挂载。不能按 Issue OPEN 推断尚未实现，也不能按旧提交推断新设计验收已完成。完整快照位于本地 `target/architecture-realignment/issues-before.json` 与 `parent-native-before.json`，本轮发布前已刷新。

Git 主树已集成的历史范围：

| 范围 | 提交 |
| --- | --- |
| 协议/OKF 勘测和公开驱动/Replay/Doctor | `de39d87b`、`4c14aed` |
| 解析/零侵入探测 | `4d39cf1` |
| SQLite/FTS5/检索 | `1ee8564` |
| Codex/ACP 驱动 | `a15967f` |
| 运行账本/Runner/Session | `69e8b8f` |
| 新鲜度/图遍历/显式批次 | `01023b3` |
| 旧原地 TaskEngine | `7093a1c` 未集成，提交与两个分支可读取，原工作树现场未确认 |

工作台和 desktop 只有名称占位：`packages/workbench-ui/src/index.ts:1`、`apps/desktop/src/index.ts:1`。daemon/Librarian/Runbook 尚未出现在主树；不把 package 存在当功能完成。

## 可复用与需替换的源码

| 资源 | 源码事实与新设计差异 | 处置/新票 |
| --- | --- | --- |
| 无损 Frontmatter/OKF 解析 | 原文与未知值保留，已有协议路径解析；当前扩展主要是 x_console | 复用底层解析；补 x_vane/applies_to/overrides/新锚点；R01 |
| URI 与主键 | `packages/knowledge-factory/src/okf/paths.ts:16` 进行路径解析/规范化；未体现新逻辑 NFC 与物理碰撞全契约 | 小改复用，协议大小写保留，物理别名另验；R01 |
| 零侵入探测 | `packages/knowledge-factory/src/discovery/index.ts:28` 已设 GIT_OPTIONAL_LOCKS=0，并禁止 fsmonitor/untrackedCache；未完整证明脏仓多层字节/双平台不变 | 直接复用入口，补当前外部断言；R01/R04 |
| FTS5 与 TS 分词 | `packages/knowledge-factory/src/store/schema.ts:20` 使用 unicode61；检索/字面回退已存在 | 复用，不引前置 ICU 原生 tokenizer；R02 |
| 默认检索 | `packages/knowledge-factory/src/search/index.ts:36` 查询 FTS 并补 freshness，未按 lifecycle/layer/freshness 做统一默认过滤 | 改公开默认策略和排除解释；R02 |
| 精确 LF 哈希 | `packages/knowledge-factory/src/freshness/anchors.ts:69` 保留缩进、CRLF→LF、无额外末尾换行，已符合新 exactLf 哈希的底层计算 | 直接复用计算函数；新字段/可选辅助哈希另补；R01/R02 |
| 多解锚点 | 同文件 `:86`～`:89` 即使多个候选仍选缓存或最小行并返回 fresh | 删除该放行规则，歧义 unknown，唯一候选才重定位；R02 |
| 传播截断 | `packages/knowledge-factory/src/freshness/index.ts:57` 起的状态合成仅添加截断 notice，未以 truncated 强制 unknown | 复用图遍历/四态框架，纠正状态，不为整库引新图引擎；R02 |
| 工厂批次 | `packages/knowledge-factory/src/freshness/batches.ts:63` 的 begin/commit 和进程内作用域锁掌管写入；批次放在可重建索引库 | 原生产权威入口退出，审批/intent/恢复迁到编排器既有 attention_items；R08。若历史未决批次存在，先保全/迁移，不删索引丢现场 |
| 单文件 IO | `packages/knowledge-factory/src/freshness/writer.ts:13` 的边界/读/路径检查可复用，但 `:29` 直接 writeFileSync，不是 fsync+原子替换 | 保留边界方法，重写落盘实现；R08 |
| 图查询 | 现有纯 TS 有界遍历已提供知识依赖查询，不需要 Graphology/图库 | 复用只读查询，完整图 UI 后置；R02 |
| Driver/Replay 与录制 | 现有 Codex/ACP/stdio/Replay 样本有价值；新 ExecutionIdentity 要求 Workspace/owner | 复用协议/fixtures/公开 seam，拓展身份；R03/R06/R14 |
| Doctor | `packages/agent-gateway/src/doctor/doctor.ts:52`～`:59` 用 min/max 判断 supported；`:86`～`:96` 只对 supported 做握手 | 删版本区间先拦后握手逻辑，命令/能力判断；R03 |
| 用量/Session | `packages/orchestrator/src/session/context-guard.ts:14` 起用 reportedTokens ?? estimatedTokens，manager `:159` 可退到 lastCall.inputTokens、compaction 也触发轮换 | 保留 Session 基数/持久化/轮换机制，修正瞬时水位与轮数兜底；R03/R06 |
| RuntimeStore | `packages/orchestrator/src/store/runtime-store.ts:19` 已 WAL+FULL、8 基线表，但无 workspaces/fullfsync 和新模型 | 复用 DB 边界与既有记录；加单表/迁移/macOS fullfsync；R04/R11 |
| 旧 TaskEngine | `7093a1c` 的 `engine/task-engine.ts:38` 起绑定原 cwd/writeScope 并原地 snapshot；`engine/types.ts:6` 多持久化状态 | 整体不集成；新 R06/R11～R13 重建，避免承接错误安全模型 |
| 旧 snapshot | `7093a1c` 的 `engine/snapshot.ts:46` 起复制真实 index，非 Git 也记录/恢复原文件 | 从当前执行方案删去；不迁移到 WIP 方案，不开发非 Git 整目录快照 |
| UI 占位 | 只包含 package/app 名称 | 复用包结构；统一四面板 R04～R08/R12～R14，不另建极简验证 UI |
| 旧测试与证据 | 验旧 schema/状态/锚点/轮换，且旧 T07/T10 已换义 | 留下有用夹具与历史证据，更新外部行为断言；旧数值/通过不能当新接受；R15 |

上述引用只描述实际源码。新字段、鉴权、单表、原生能力与平台通过仍属于待实施要求；新增需求依据现行主规范 §2～§6 和并发专篇，不依据历史研究选型。

## ADR 与实施顺序冲突

- ADR-0001 的 Session/Task/Runner 基数有效，保留；其累计 token/compaction 轮换和 pending_review_changes 立即放执行槽需按现行可靠水位/物理停止重写。
- 旧知识 schema 使用 x_console/sha256 和多解选最小行；现行 x_vane/exactLf/unknown 优先，仅底层精确 LF 可直接复用。
- 旧 14 票把 daemon/UI/价值试验后置到编排全集；新两个子里程碑先读/提案价值，再安全代码双副本。
- 单写者/人工知识批准需可靠 DataDir/Target OS 锁，不能以纯 TS wx/内存锁满足跨实例承诺。已批准提前同一 vane-mcp 的最小锁子命令（R07）；完整 Job/停止仍是 R10 的代码写门槛。该顺序已获本轮用户批准，采用同一 vane-mcp。
- 已批准的无锚点知识 fresh 判据须有显式内容/挂载基准及有效声明依赖，否则保持 unknown；不把仅有 stable 当人审/当前核验，也不增必填标准字段。需要把可确认 freshness 依据写入实现验收；真实 T02 用同一可复检快照。

## 实际修改与暂未执行

本轮修改仅为规划与审核材料：旧规划保留原样归档并撤下现行入口，新计划/Spec/逐票/ADR 已获批准；研究 Agent 另写单文件证据。

未修改生产源码、执行历史工作树删除、提交/推送或接管 PR。按已批准新图发布并标替代旧子范围；旧父 #1 保持不改。这样已经不再把大幅不适配的旧代码当下一步复用对象，同时保留可追溯的提交和规划记录；未提交现场是否保全须另行确认。

## 验证限制

没有运行新架构自动化、真实双 Agent、macOS/干净 VM 或 T02/H4b。此轮可验证的是文档/源码/Issue 映射与 DAG。历史默认测试曾有 cleanup_failed/cleanup_inspection_failed 和旧 T07 时间问题；本轮未重跑，因此不能声称现已修复。验收编号以 2026-12-27 矩阵为准。

## 发布后的资源处置

已发布新 Spec #17 与 16 票 #18～#33；旧 #2～#15 按本表映射添加替代说明并标 wontfix/NOT_PLANNED，原正文、历史提交与规划资料保留，旧父 #1 保持不改。R09/#26、R16/#33 为 ready-for-human。实际引用和核验结果见 [调整计划](./phase-1-realignment-plan.md) 与 [发布清单](./phase-1-realignment/publication-manifest.json)。

## 发布后现场复验（2026-12-27）

当前 `git worktree list --porcelain` 仅登记主树；`C:\Users\inthe\.t3\worktrees\Vane` 存在但目录为空，`.git/worktrees` 登记目录不存在。旧 `7093a1c` 提交及 `t3/task-engine`、`t3/verify-p1-08-tests` 两分支仍可读取。未确认原工作树绝对路径及其中 dirty/ignored 文件，不再声称历史工作树完整保留，也不据此推断删除经过。本次校验未执行删除操作，证据和修正见[发布后校验记录](./phase-1-realignment/publication-recheck.md)。
