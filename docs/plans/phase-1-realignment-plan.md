# Phase 1 架构调整与当前阶段任务拆分

> **2026-12-30 顺序更新**：[工程与验证计划](./phase-1a-development-and-validation.md) 依据最新用户授权，先完成 #28～#33 工程与场景自动验证，再集中人工验收。本文 R09→R11/R14 开工限制及 #28/#31 blocked_by #26 两条依赖已被该计划取代；其他依赖、安全门槛和 T02/H4b 人工决策要求保持有效。下文为 2026-12-27 发布记录，不代表当前工程阻塞或验收通过。

状态：**已批准并发布，远端核验通过**。日期：2026-12-27。用户批准完整草案、16 票与直接依赖及默认规则；当前阶段为 Phase 0 + Phase 1A-0。尚未执行代码迁移或通过新验收。

## 设计与代码基线

设计仓库 `Notes-sur-l-IA` 当前工作区干净，HEAD `152314aabb92f7ed04c4dfe1a9cda703c7575131`（2026-12-27）；五份权威文档由其目录索引识别。Vane 当前分支 `feat/phase-1-foundation`、HEAD `01023b3a3ff95ecd84abaa6b7b0eb9f486247f6637975c0bb2356a08969d3214`。旧 P1-08 `7093a1c3e889926f5025c1737e389c2231b53f52f9e28eafd71e92838c4def05` 未集成，提交及 t3/task-engine、t3/verify-p1-08-tests 两分支可读取；原工作树 dirty/ignored 现场未确认。

一手入口：

- [设计目录索引](../../../Notes-sur-l-IA/Projects/Agent-console/README.md)
- [产品架构与首版工程规范](../../../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md)
- [并发隔离与工作区安全规范](../../../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md)
- [多-Agent 协作验收矩阵](../../../Notes-sur-l-IA/Projects/Agent-console/多-Agent-协作与控制-首版验收场景.md)
- [设计术语表](../../../Notes-sur-l-IA/Projects/Agent-console/GLOSSARY.md)
- [决策台账](../../../Notes-sur-l-IA/Projects/Agent-console/06-讨论演变与未决事项.md)
- [资源审计](./phase-1-resource-audit.md)
- [独立研究与完整一手映射](../research/2026-12-27-architecture-realignment.md)
- [已接受 ADR-0003](../adr/0003-workspace-isolation-and-trust-model.md)
- [已批准术语同步稿](./phase-1-realignment/glossary-proposal.md)
- [完整 Spec](./phase-1-realignment/spec.md)
- [逐票正文与发布清单](./phase-1-realignment/publication-manifest.json)
- [发布后校验与修正记录](./phase-1-realignment/publication-recheck.md)

用户原则：小改即可符合设计则复用，需要大幅改写则从当前范围退出。退出旧实现不要求破坏 Git 历史或删除未决现场。

## 已确认的调整

| 领域 | 现行要求 | 对旧规划的处理 |
| --- | --- | --- |
| 工作区 | read_only / external_proposal / worktree，取消 in_place | 原地快照/写域锁引擎不集成，按单表 Workspace 重建 |
| 状态 | 五持久化主态，恢复优先的六级派生态 | 旧多主态模型退出，等待/准备用原因展示 |
| 接续 | 物理已核验事实、Agent 未核验回报、未决/新约束三栏 | 保留证据/哈希方法，不复用旧卡语义 |
| 知识 | x_vane 兼容 x_console，双哈希、多解/截断 unknown，L2/L3 stable+fresh | 解析/精确 LF/FTS5 复用，纠正默认放行与锚点歧义 |
| 事实/缓存 | declared/observed/verified、Tier 0～3、可见缓存才计量 | 在既有索引/TaskBrief 边界扩展，不做 Repo-Map |
| 写职责 | 编排器统一审批/Target 锁/intent/批次恢复，工厂单文件 IO | 工厂批次权威入口退出，复用 writer |
| 驱动 | 动态能力握手，无版本上限；瞬时水位或轮数兜底 | 保留 Driver/Replay/Session，改 Doctor 与容量判定 |
| UI | 同一固定四面板 workbench-ui | 占位可复用项目结构，删除另建极简验证 UI 的计划 |
| 原生 | 唯一 vane-mcp，锁/Job/停止实证在代码写之前 | 最小锁与完整进程控制拆票，完整分发仍后置 |
| 路线 | 子1只读/提案 T02，子2安全双副本/ACP/Runbook H4b | 价值门槛前移，不以完整 Worktree 全集阻塞子1 |

## 当前阶段范围与门槛

**Phase 0**：R01～R02 的兼容导入、零侵入、双哈希、受信检索与声明级事实小索引；R05 在工作台展示并组装，执行观测在 R06 由实际 Run 补入。声明/组装票不等待尚未实现的执行回执。

**Phase 1A-0 子1**：R03/R04/R05/R06/R07/R08，形成 Codex+Replay、鉴权 daemon、稳定上下文、三栏接续、人审知识快环与固定四面板；R09 以真实三条件试验确认继续/回调。R07 只提前最小 DataDir/Target 文件锁，避免靠不可靠 TS 锁宣称跨实例唯一写者；这一顺序已获本轮用户批准。

**Phase 1A-0 子2**：R10 平台受控启动/物理停止可与子1工程并行准备；R11 及其代码工作流须在 R09 继续决策后开始。R11 的纯注册/物化可先准备，执行白名单 Setup 前必须引用对应平台和实现版本的 R10 受控启动/所有权/物理停止证据及明确授权；缺证据暂停所需 Setup、不标 ready、不派发，unknown 不盲目重跑。R11～R14 完成干净仓双副本、单表恢复、四资源队列、完整冻结/保全与 ACP/静态 Runbook。R15 双端自动化证据，R16 H4b 人工继续/回调。

**延期**：完整 Electron/Windows 双形态/macOS JIT 及 DMG、WIP/主目录 apply/全量 W 系列、外部宿主只读/Hook 与写租约、Cron 按 Phase 1A/1B；自由布局/图谱/共享黑板/Repo-Map/切片/事件引擎等只记录后续方向。

人工关卡 R09/R16 只有用户基于对应代码/知识/配置版本的固定证据明确批准继续，才以 completed 关闭，并保存决策出处；回调或证据不足保持 OPEN 和 ready-for-human。原生依赖的关闭状态不等于继续批准，R11/R14 开工须引用对应版本的 T02 证据和 R09 用户正向继续记录，回调或证据不明不得进入执行队列；R16 的后续放行采用同样规则，不因本轮规划已获批准而跳过实际 T02/H4b。

## 任务清单

每票完整正文在独立文件，依赖仅列真实直接阻塞边；R09/R16 为人工决策，不把工程实现完成当阶段接受。

| 票 | 标题 | 被哪些票阻塞 | 交付 |
| --- | --- | --- | --- |
| [R01 / #18](https://github.com/zardonc/Vane/issues/18) | [OKF 兼容导入与脏仓零侵入接入](./phase-1-realignment/issues/01-knowledge-intake.md) | 无 | 用户打开已有干净或脏项目后，得到仓外知识导入与预检结果，项目文件和真实 index 保持原样。 |
| [R02 / #19](https://github.com/zardonc/Vane/issues/19) | [双哈希复检与 L2/L3 安全检索](./phase-1-realignment/issues/02-trusted-search.md) | R01 | 用户检索到带来源与排除原因的知识；过期、未知、歧义或未批准的内容不会默认进入下一次任务。 |
| [R03 / #20](https://github.com/zardonc/Vane/issues/20) | [能力握手与 Session 轮换契约复用](./phase-1-realignment/issues/03-driver-session-compatibility.md) | 无 | 用户已安装的新版外部 CLI 通过能力握手接入，水位未知时按轮数安全轮换，不因版本上限或累计 Token 被误拦截。 |
| [R04 / #22](https://github.com/zardonc/Vane/issues/22) | [鉴权守护进程与固定四面板项目入口](./phase-1-realignment/issues/05-daemon-workbench.md) | R02、R07 | 用户通过同一套四面板工作台打开项目、检查环境并检索知识；所有客户端由同一鉴权守护进程服务。 |
| [R05 / #23](https://github.com/zardonc/Vane/issues/23) | [分级工程事实与 Tier 0～3 上下文预览](./phase-1-realignment/issues/06-context-facts.md) | R04 | 用户派单前能看到选入知识、事实、预算与排除理由；相同有效快照生成稳定的可控输入。 |
| [R06 / #24](https://github.com/zardonc/Vane/issues/24) | [只读派单、额度与三栏接续闭环](./phase-1-realignment/issues/07-readonly-task-handoff.md) | R03、R05 | 用户发起 Codex 或 Replay 只读任务，处理阻塞、停止或换 Agent 后得到有证据的接续卡和唯一下一步动作。 |
| [R07 / #21](https://github.com/zardonc/Vane/issues/21) | [单一 vane-mcp 最小 OS 文件锁能力](./phase-1-realignment/issues/04-native-locks.md) | 无 | 守护进程和人工知识落盘在同用户跨实例下获得可靠 DataDir/Target 锁；只读价值验证只等待这组最小系统能力。 |
| [R08 / #25](https://github.com/zardonc/Vane/issues/25) | [知识影子提案与踩坑人审快环](./phase-1-realignment/issues/08-proposal-pitfall-approval.md) | R06 | Worker/Librarian 在仓外提出知识或踩坑修改，用户一次审阅批准后安全落盘并在下一次派单可见。 |
| [R09 / #26](https://github.com/zardonc/Vane/issues/26) | [T02 三条件价值试验与第一阶段决策](./phase-1-realignment/issues/09-t02-value-gate.md) | R08 | 用户在只读/仓外提案任务上判断 Vane 相对人工直接喂同资料是否有增量收益，再决定进入代码双副本阶段。 |
| [R10 / #27](https://github.com/zardonc/Vane/issues/27) | [同一 vane-mcp 受控启动与物理停止门槛](./phase-1-realignment/issues/10-owned-process-control.md) | R03、R07 | 代码写任务在启动前已有可发现 owner 与进程身份，停止后能确认实际受管写方及服务退出。 |
| [R11 / #28](https://github.com/zardonc/Vane/issues/28) | [干净仓 detach Workspace 五步准备与恢复](./phase-1-realignment/issues/11-clean-workspace-prepare.md) | R09 | 用户选定本地干净提交后获得独立 detach 副本，任何准备断点重启都能对账，未物化完成不派发。 |
| [R12 / #29](https://github.com/zardonc/Vane/issues/29) | [双副本代码派单与四类资源协调](./phase-1-realignment/issues/12-parallel-workspace-run.md) | R10、R11 | 两个独立副本能并行执行代码任务，同副本的新写方在旧写方未确认停止时被拒绝；等待原因可解释。 |
| [R13 / #30](https://github.com/zardonc/Vane/issues/30) | [完整成果冻结、干净交付与安全保全](./phase-1-realignment/issues/13-artifact-delivery.md) | R12 | 代码任务停止后得到完整可审成果和绑定版本的干净分支/补丁；失败、未知归属或新增未冻结内容保留现场。 |
| [R14 / #31](https://github.com/zardonc/Vane/issues/31) | [ACP 与提案—审校/知识替代链闭环](./phase-1-realignment/issues/14-acp-review-runbook.md) | R09 | 用户用 Codex/ACP/Replay 在仓外并行盲写提案，并在有限审校轮次内提前收敛或交人工裁决。 |
| [R15 / #32](https://github.com/zardonc/Vane/issues/32) | [双平台公开入口端到端证据集](./phase-1-realignment/issues/15-dual-platform-evidence.md) | R13、R14 | 任何开发者可通过相同公开工作流复现两个子阶段，并得到对应源码与平台的完整证据包。 |
| [R16 / #33](https://github.com/zardonc/Vane/issues/33) | [H4b 双副本净收益与 Phase 1A 放行](./phase-1-realignment/issues/16-h4b-phase1a-gate.md) | R15 | 用户以实际端到端净投入决定是否进入桌面、WIP 和分发阶段，而不是以并发数或理论性能承诺决定。 |

发布拓扑顺序：R01 → R02 → R03 → R07 → R04 → R05 → R06 → R08 → R09 → R10 → R11 → R12 → R13 → R14 → R15 → R16。这只是合法发布顺序，工程执行可以并行；当前 frontier 为 **R01、R03、R07**。R10 可在 R03/R07 完成后准备平台能力，不等 R09；真正双副本工程 R11/R14 受价值决策门控。依赖已做环/缺失/冗余边检查。

## 验收接缝

主接缝为 daemon 的公开 **HTTP/WS/MCP** 面：工作台与 CLI 为客户端，验打开项目→预览→派单→阻塞/审批→接续/交付。daemon 尚未建成时复用 knowledge-factory 公开导入/检索/复检、AgentDriver/Replay/Session 契约。OS 能力经同一 vane-mcp CLI 的真实多进程夹具补证，不新增一套业务测试 API。

| 当前矩阵 | 负责票 |
| --- | --- |
| C1 / T01 / T10 知识与零侵入 | R01、R02、R04、R05、R08 |
| C2 Workspace 单写者与沙箱能力 | R10、R12、R13 |
| T11 回环作用域鉴权与 UI 保活（1A-0 部分） | R04、R15 |
| T07 普通仓之外的最小只读/提案降级 | R01、R06、R11；完整特殊仓支持留 Phase 1A |
| C6 / S02 锚点、检索与失效 | R02、R05 |
| T05 / S01 驱动、缓存可见性 | R03、R04、R05、R14 |
| S03 声明/观测/验证 | R01、R02 声明索引；R05 预览、R06 执行证据 |
| T03 / T08 / T09 / S05 状态、接续、额度 | R06、R08、R12 |
| C3 / C4 / S04 / S06 知识批次/身份/提案 | R08；R03、R06、R12～R14 各验自身身份边界 |
| T02 / H1b 子1价值门槛 | R09 |
| W01～W03 / W06 / W08 / W10 / W11 / 对应 W12 | R07、R10～R13 |
| T12 / C4 Runbook | R14 |
| 当前阶段双平台集成 | R15 |
| H4b 子2净收益 | R16 |

C5/C7/C8、T04/T06/T13/T14、T07 完整特殊仓支持、T11 的 vane open 票据/HTML 预览沙箱、W04/W05/W07/W09 及 S07/S08 后续触发案例，不声称本阶段全量通过。C5 的外部只读/Hook 在 Phase 1A，写租约在 Phase 1B；S07/S08 仅在对应后续功能触发后验收。C3 在子1仅验单文件批准/索引恢复，子2验同包新旧两文件替代链；跨包30文件/主目录恢复在 Phase 1A，不能把局部断言称全量通过。旧 T07/T10 编号不得移植。

## 旧 Issue 与历史资源处置

发布前已完整读取 GitHub #1～#15 正文/评论；当时全部 OPEN、无评论，#1 有 14 个原生子 Issue。发布后旧 #2～#15 已按映射标替代，以 NOT_PLANNED 关闭并标 wontfix，原正文保留。实际代码集成范围与 Issue 状态不一致。旧父 #1 的正文、状态和标签保持不改；旧 PR #16 未在本次接管/修改。

新依赖图与旧 14 票分层图差异较大，已批准发布新 Spec + 16 票；旧 #2～#15 按映射说明保留实现/历史证据、标记被新范围替代并退出可执行队列。**不以 completed 关闭来伪造新验收**；具体替代/关闭动作按本轮已批准映射执行。已实现资源直接为新票所用，不重新做整套基础。

| 旧 Issue | 实际状态/新范围映射 |
| --- | --- |
| #2 协议/OKF 勘测 | 已有提交与录制，复用 R01/R03；版本/平台结论仍是历史样本 |
| #3 解析/探测 | 已集成，R01 小改复用 |
| #4 外置检索 | 已集成，R02/R05 复用 |
| #5 新鲜度/工厂批次 | 已集成；R02 纠正歧义/截断，R08 重置写职责 |
| #6 Driver/Doctor | 已集成，R03 去版本上限与拓展身份 |
| #7 Codex/ACP | 已集成，R03/R06/R14 复用协议适配 |
| #8 账本/Session | 已集成，R04/R06/R11/R12 复用并补模型 |
| #9 原地执行器 | 7093a1c 未集成；不合新架构，R06/R12/R13 重写，提交/两分支保留，原工作树现场未确认 |
| #10 Librarian/Runbook | 主树未实现，R08/R14 重新拆分 |
| #11 daemon/桥 | 主树未实现，R04/R07/R10；单写者鉴权前移 |
| #12 派单 UI | 仅占位，R04/R05/R06，同套四面板 |
| #13 审批检索 UI | 仅占位，R08/R13 |
| #14 E2E | R15 按新矩阵重写 |
| #15 价值试验 | R09/R16 分两个独立人工门槛 |

本次仅实际移除旧计划的“当前执行依据”身份；历史正文原样归档。未执行删除用户改动、旧研究材料或工作树的操作，没有实施新的功能代码。当前 Git 仅登记主树，C:\Users\inthe\.t3\worktrees\Vane 目录为空；原工作树路径与未提交/忽略文件现场未确认，不把提交可读当作现场完整保全。

## 已批准的发布步骤

1. 用户已批准新 ADR 覆盖旧冲突章节、主验收接缝、最小锁前置及票粒度/依赖；R09/R16 用 ready-for-human，其余用 ready-for-agent。
2. 激活本计划并同步仓库术语表/ADR 的当前指向；历史有效基数/协议事实保留，不把旧录制当当前平台接受。
3. 明确指定 zardonc/Vane 发布新 Spec；依拓扑顺序创建各票和原生父子/blocked-by，逐个 link_issue。
4. 按新引用更新旧子 Issue 的替代说明、移出 ready 标签并按 not-planned 关闭被替代范围，父 #1 不改。
5. 拉取核对发布后正文/标签/父子/阻塞/链接；生成实际 Issue 对照。此阶段不自动进入实施。

## 本轮批准记录

- 主验收面采用 daemon HTTP/WS/MCP，复用既有模块公开入口和同一原生 CLI 辅助证据。
- 同一个 vane-mcp 的最小 DataDir/Target 锁提前到子1；完整受控启动/停止另验，完整分发仍后置。
- 双扩展冲突告警/unknown，不静默优先旧值；无锚点知识显式确认内容/挂载基准并复检来源/环境依赖，缺依据仍 unknown，不伪造 verified。子1单文件，子2同包替代对，完整跨包/主目录批次到 1A。
- 16 票保持批准粒度与直接依赖，不再合并/拆分；两个人工门槛标签与关闭前实际人工决策已确认。
- 新父 Spec + 新票替代旧子范围，保留旧父与历史提交/分支，不执行工作树删除；原未提交现场保全状态单独核对。

要求来自用户提供的 to-spec/to-tickets 技能与仓库设计对齐规则；没有以等待时间充当确认。

## 实际发布与核验结果

新 Spec：[Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） / #17](https://github.com/zardonc/Vane/issues/17)。保持已批准的 16 票粒度与阻塞边；原生父子 16 条、原生依赖 18 条，当前线程关联 31 个新建/替代 Issue。

| 新票 | 标题 | 原生阻塞 | 标签 |
| --- | --- | --- | --- |
| [R01 / #18](https://github.com/zardonc/Vane/issues/18) | [P1R-01] OKF 兼容导入与脏仓零侵入接入 | 无 | ready-for-agent |
| [R02 / #19](https://github.com/zardonc/Vane/issues/19) | [P1R-02] 双哈希复检与 L2/L3 安全检索 | #18 | ready-for-agent |
| [R03 / #20](https://github.com/zardonc/Vane/issues/20) | [P1R-03] 能力握手与 Session 轮换契约复用 | 无 | ready-for-agent |
| [R07 / #21](https://github.com/zardonc/Vane/issues/21) | [P1R-07] 单一 vane-mcp 最小 OS 文件锁能力 | 无 | ready-for-agent |
| [R04 / #22](https://github.com/zardonc/Vane/issues/22) | [P1R-04] 鉴权守护进程与固定四面板项目入口 | #19、#21 | ready-for-agent |
| [R05 / #23](https://github.com/zardonc/Vane/issues/23) | [P1R-05] 分级工程事实与 Tier 0～3 上下文预览 | #22 | ready-for-agent |
| [R06 / #24](https://github.com/zardonc/Vane/issues/24) | [P1R-06] 只读派单、额度与三栏接续闭环 | #20、#23 | ready-for-agent |
| [R08 / #25](https://github.com/zardonc/Vane/issues/25) | [P1R-08] 知识影子提案与踩坑人审快环 | #24 | ready-for-agent |
| [R09 / #26](https://github.com/zardonc/Vane/issues/26) | [P1R-09] T02 三条件价值试验与第一阶段决策 | #25 | ready-for-human |
| [R10 / #27](https://github.com/zardonc/Vane/issues/27) | [P1R-10] 同一 vane-mcp 受控启动与物理停止门槛 | #20、#21 | ready-for-agent |
| [R11 / #28](https://github.com/zardonc/Vane/issues/28) | [P1R-11] 干净仓 detach Workspace 五步准备与恢复 | #26 | ready-for-agent |
| [R12 / #29](https://github.com/zardonc/Vane/issues/29) | [P1R-12] 双副本代码派单与四类资源协调 | #27、#28 | ready-for-agent |
| [R13 / #30](https://github.com/zardonc/Vane/issues/30) | [P1R-13] 完整成果冻结、干净交付与安全保全 | #29 | ready-for-agent |
| [R14 / #31](https://github.com/zardonc/Vane/issues/31) | [P1R-14] ACP 与提案—审校/知识替代链闭环 | #26 | ready-for-agent |
| [R15 / #32](https://github.com/zardonc/Vane/issues/32) | [P1R-15] 双平台公开入口端到端证据集 | #30、#31 | ready-for-agent |
| [R16 / #33](https://github.com/zardonc/Vane/issues/33) | [P1R-16] H4b 双副本净收益与 Phase 1A 放行 | #32 | ready-for-human |

| 旧票 | 替代新票 | 发布后状态 |
| --- | --- | --- |
| [#2](https://github.com/zardonc/Vane/issues/2) | [R01 / #18](https://github.com/zardonc/Vane/issues/18)、[R03 / #20](https://github.com/zardonc/Vane/issues/20) | wontfix / NOT_PLANNED |
| [#3](https://github.com/zardonc/Vane/issues/3) | [R01 / #18](https://github.com/zardonc/Vane/issues/18) | wontfix / NOT_PLANNED |
| [#4](https://github.com/zardonc/Vane/issues/4) | [R02 / #19](https://github.com/zardonc/Vane/issues/19)、[R05 / #23](https://github.com/zardonc/Vane/issues/23) | wontfix / NOT_PLANNED |
| [#5](https://github.com/zardonc/Vane/issues/5) | [R02 / #19](https://github.com/zardonc/Vane/issues/19)、[R08 / #25](https://github.com/zardonc/Vane/issues/25) | wontfix / NOT_PLANNED |
| [#6](https://github.com/zardonc/Vane/issues/6) | [R03 / #20](https://github.com/zardonc/Vane/issues/20) | wontfix / NOT_PLANNED |
| [#7](https://github.com/zardonc/Vane/issues/7) | [R03 / #20](https://github.com/zardonc/Vane/issues/20)、[R06 / #24](https://github.com/zardonc/Vane/issues/24)、[R14 / #31](https://github.com/zardonc/Vane/issues/31) | wontfix / NOT_PLANNED |
| [#8](https://github.com/zardonc/Vane/issues/8) | [R04 / #22](https://github.com/zardonc/Vane/issues/22)、[R06 / #24](https://github.com/zardonc/Vane/issues/24)、[R11 / #28](https://github.com/zardonc/Vane/issues/28)、[R12 / #29](https://github.com/zardonc/Vane/issues/29) | wontfix / NOT_PLANNED |
| [#9](https://github.com/zardonc/Vane/issues/9) | [R06 / #24](https://github.com/zardonc/Vane/issues/24)、[R12 / #29](https://github.com/zardonc/Vane/issues/29)、[R13 / #30](https://github.com/zardonc/Vane/issues/30) | wontfix / NOT_PLANNED |
| [#10](https://github.com/zardonc/Vane/issues/10) | [R08 / #25](https://github.com/zardonc/Vane/issues/25)、[R14 / #31](https://github.com/zardonc/Vane/issues/31) | wontfix / NOT_PLANNED |
| [#11](https://github.com/zardonc/Vane/issues/11) | [R04 / #22](https://github.com/zardonc/Vane/issues/22)、[R07 / #21](https://github.com/zardonc/Vane/issues/21)、[R10 / #27](https://github.com/zardonc/Vane/issues/27) | wontfix / NOT_PLANNED |
| [#12](https://github.com/zardonc/Vane/issues/12) | [R04 / #22](https://github.com/zardonc/Vane/issues/22)、[R05 / #23](https://github.com/zardonc/Vane/issues/23)、[R06 / #24](https://github.com/zardonc/Vane/issues/24) | wontfix / NOT_PLANNED |
| [#13](https://github.com/zardonc/Vane/issues/13) | [R08 / #25](https://github.com/zardonc/Vane/issues/25)、[R13 / #30](https://github.com/zardonc/Vane/issues/30) | wontfix / NOT_PLANNED |
| [#14](https://github.com/zardonc/Vane/issues/14) | [R15 / #32](https://github.com/zardonc/Vane/issues/32) | wontfix / NOT_PLANNED |
| [#15](https://github.com/zardonc/Vane/issues/15) | [R09 / #26](https://github.com/zardonc/Vane/issues/26)、[R16 / #33](https://github.com/zardonc/Vane/issues/33) | wontfix / NOT_PLANNED |

发布时逐项核对通过：新票正文与本地获批文件一致、无占位依赖文字、父子/阻塞/标签正确；旧子正文及无关标签保留、每票唯一替代说明；旧父 #1 正文/状态/标签/评论及原生子关系保持一致。历史规划原文归档一致，未改变生产源码或源码 HEAD。本次发布后复验补强门控/验收并更正历史工作树表述，详见[校验记录](./phase-1-realignment/publication-recheck.md)。

完整实际编号与映射见 [发布清单](./phase-1-realignment/publication-manifest.json)；完整远端快照和核验记录保留在本地 target/architecture-realignment。当前可开始的新票为 [R01/#18](https://github.com/zardonc/Vane/issues/18)、[R03/#20](https://github.com/zardonc/Vane/issues/20)、[R07/#21](https://github.com/zardonc/Vane/issues/21)。尚未开展新架构实施、平台测试或 T02/H4b 人工验收。
