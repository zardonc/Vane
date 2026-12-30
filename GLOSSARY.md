# 术语表（GLOSSARY）

更新日期：2026-12-27（十一轮更新复审 · 修正缓存、事实可信度与踩坑审批定义，共 39 个核心概念）。

| 术语 | 一句话定义 | 主要出处 | UI 面向用户通俗表述 |
| :--- | :--- | :--- | :--- |
| **Project（项目）** | 绑定一个本地目录（可选 Git 仓）、已挂载知识包及运行态任务账本的工作空间单元 | [规范 §4.2](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 项目 |
| **ZeroLLM / BYO-Agent** | 底座不接模型 API Key、不内置黑盒推理循环，仅通过通用协议或官方原生接口调度用户本机外部 Agent | [规范 §1.1](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 本地连接你已有的 AI 工具 |
| **自适应双轨 MCP 与单写者** | 按 `<DataDir>` 唯一的独立 Node 守护进程持有数据库；自管会话探测 `mcpCapabilities.http` 优先直连 `/mcp`（不支持则自动降级 `stdio` 薄桥），外部宿主经纯 Rust `vane-mcp` 唤醒与桥接 | [规范 §3.1](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 后台本地服务 |
| **Rust融合（单一原生二进制）** | TS负责状态/队列；只读提案可先行，代码写须先验证OS原语，可提前同一个vane-mcp系统子命令；首版不引N-API/第二helper | [主规范 §3](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 本地系统能力 |
| **同构双形态与便携切换（`portable.txt`）** | Windows 同时产出 NSIS 安装包与 100% 同构 `.zip/.7z` 解压包（`current_exe()` 相对寻址 + 置顶轻横幅通知保底）；`.exe` 同级建 `portable.txt` 自动创建并切换至 `portable-data/` | [规范 §3.2](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 安装版 / 便携绿色模式 |
| **两段式托盘休眠（Two-Stage Tray Sleep）** | 草稿持续保存；点 `×` 先 `window.hide()`（明示“隐藏窗口，后台任务继续运行”），静默满 10 分钟销毁 `BrowserWindow` 省内存（macOS `Cmd+Q` 为真正完全退出） | [规范 §3.1](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 隐藏窗口（后台运行） |
| **`Role`（系统角色抽象）** | 定义权限边界、默认 `writeScope` 与默认 `Runner` 的系统抽象（不硬编码冗长角色提示词），首版内置 `Worker` 与 `Librarian` | [规范 §2](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 执行角色 / 管理员 |
| **`Runner`（执行器配置）** | 外部 Agent 的可复用执行配置与并发槽位实体（驱动类型、模型参数、`maxConcurrency`、70% 瞬时上下文水位轮换阈值与 `maxSessionTurns`） | [规范 §2](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | AI 执行配置 |
| **`Session`（底层 CLI 会话）** | 对应外部 CLI 底层会话，强绑唯一 `(Task, Runner)` 绝不跨任务共享；瞬时窗口水位达 70%（防 `/compact` 误杀）、跑偏或换 Runner 时自动轮换新会话并注入三栏接续检查点 | [规范 §2](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 底层 AI 会话 |
| **`Librarian`（知识库管理员）** | 专用于执行 `kind: 'kb_maintenance'` 知识维护任务的系统专属角色，每次强制新开干净 `Session`，消费 L1 线索与过期列表批量提交影子提案 | [规范 §2, §4.3](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 知识库管理员 |
| **`Task`（5 主态 + 6 级派生态 + 额度）** | `Task` 仅持久化 5 主态（`draft/queued/active/done/canceled`），按 6 级唯一优先顺序派生单主动作状态，并内置轮次/时长/自动接续额度硬熔断 | [规范 §2](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 任务（含执行预算） |
| **`Runbook` 与 `ReviewLoopStep`** | 顶层静态串联阶段且产物写仓外沙箱目录；内置确定性 `ReviewLoopStep` 驱动合成与审校 ≤2 轮（内部结构化门控，满上限未收敛自动转人工裁决，绝不伪造通过） | [规范 §2](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 协作流程模板 |
| **TargetRWLock** | 实际知识包/主目录受管短读写锁；主目录apply另需目标/index摘要与批次恢复，不约束任意外部IDE | [并发安全 §3、§7.3](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 目标正在被占用 |
| **OKF Concept ID 与路径键** | 知识条目按 pack/相对路径标识；逻辑键处理规范化/大小写，权限与锁另核验原生路径及物理目录身份，碰撞拒绝自动合并 | [并发安全 §3](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 知识条目 / 实际目录 |
| **知识工厂（L0～L3 隔离）** | L0 运行账本、L1 原始线索、L2 项目可写编译知识、L3 跨项目只读共享包；默认自动注入仅含同时满足 `status=stable` 与 `freshness=fresh` 的 `L2` 及显式挂载 `L3`，默认排除 `L1`、`draft`、`deprecated`、`stale`、`unknown`、`updating` | [规范 §4.3](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 项目知识 / 共享技能库 |
| **`flag_observation` 与去重影子提案** | 先记L1；Worker/Librarian共用提案入口，按concept/base分组，仅内容摘要相同才去重，不同patch保留备选，批准后统一落盘 | [规范 §4.3](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 知识线索 / 文档更新提案 |
| **新鲜度四态（`freshness`）** | 派生状态：`fresh`（最新）、`stale`（上游或锚点已变）、`updating`（写批次期）、`unknown`（缺基准、多解歧义或超 `max_hops=5` 传播截断，严禁误标 `fresh`） | [规范 §4.1](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 最新 / 已过期 / 更新中 / 待核查 |
| **开场快卡（`x_vane.entry_node: true`）** | 文档自身标记的项目摘要卡（`≤4 KB`，兼容 `x_console`），派单前经实时哈希复检后内联，也可手动同步至 `AGENTS.md`（`<!-- vane:start -->`） | [规范 §4.1, §4.2](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 项目速览卡 |
| **派单 vs 公告** | 需唤醒外部 Agent 动手执行并要求带证据回执的称为「派单」；仅落盘备查、不唤醒 Agent 的称为「公告」 | [规范 §2](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 派发任务 / 写入记录 |
| **派单四件套（`TaskBrief`）** | 固定四要素：① 目标与现状；② 验收/自检条件；③ 经实时哈希复检的开场快卡与知识指针；④ 期望回执格式（结论 + 证据 + 落盘路径） | [规范 §4.3](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 任务简报 |
| **writeScope 与首次写确认** | 以实际执行目录校验冻结/落盘差量范围；首次代码写展示目录、基线、排除项与权限等级，不能替代系统沙箱 | [并发安全 §1、§7](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 任务允许修改的范围 |
| **`ExecutionIdentity`（六元组身份）** | 执行与控制命令绑定的精确身份：`workspaceId`、`ownerIncarnation`、`runId`、`runEpoch`、`expectedTurnId`、`requirementRevision` | [主规范 §5.1](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 本轮副本执行身份 |
| **恢复卡与短落盘批次收敛** | 知识提案或主目录快捷应用补丁多文件落盘中断、越界改动时展示处置卡片；停止后外部编辑文件单列且**批量默认不勾选**，按逐项 old/new 实时哈希幂等收敛 | [并发安全 §7.3](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 变更恢复确认卡 |
| **审批 CAS 摘要绑定** | 强制绑定 `ExecutionIdentity`、冻结成果 `artifactId`、目标基线与 `targetFilesDigest` 及幂等 `approvalRequestId`，落盘前二次复检防掉包 | [并发安全 §7.1, §7.3](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 审批内容已防篡改核对 |
| **`pending_dispatch` / `canceled_by_restart`** | 只读0s、插单/批量默认5s可撤；重启确知未发才给重发卡，有恢复项先处置，已发/未知先对账 | [规范 §2](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 即将发送 / 重启后未发送 |
| **三栏可核验接续检查点（Verified Handoff）** | 分栏列已核验事实、Agent单方回报、未决问题；失败经验附适用源码/环境/需求及证据，修复后允许复跑；frozenPaths的提示/事后检查与真实沙箱分别标注 | [规范 §2](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 可核验交接卡 |
| **四段式稳定组装契约（Tier 0～3）** | 同知识/工具配置档与源码核验结果下稳定序列化工具、项目规范、模块事实、动态后缀；知识升级允许换段，CLI最终前缀/厂商缓存按能力实测，不扩大权限保缓存 | [规范 §4.3](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 稳定上下文组装 |
| **事实索引（project_facts）与踩坑微卡（type: pitfall）** | 索引区分declared/observed/verified并绑定实际版本/依赖；pitfall是OKF允许的自定义类型，经统一人审CAS、落盘与索引成功后按域召回，冲突/失效保守处理 | [规范 §4.1, §4.3](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 项目事实与踩坑经验 |
| **可解释上下文预览 & 回执** | 展示Tier、来源/证据与选入/排除原因；执行后冻结Vane段摘要和可见的输入/缓存统计，缺指标标unknown，区分本地检索与模型缓存收益 | [规范 §4.3](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 上下文预览与缓存回执 |
| **双哈希源码锚点（`x_vane.anchors`）** | 仅统一 `\n` 保留缩进的 `exactLfSha256` 匹配才判 `fresh`（消除锚定行内 `trim` 造成的缩进漏报；仅保护已选锚点字节，不替代 `stale_after` 或文档结论正确性）；仅 `trimmedSha256` 匹配标待复核 `stale`；多处特征行匹配返 `unknown` | [规范 §4.1](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 关联代码位置 |
| **Workspace / Worktree** | 执行资源实体，三模式中的Git写为独立detach副本；internal refs不产生运行heads，仍共享Git核心；external属性不代表取得宿主写权 | [并发安全 §1、§3.3](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 任务代码副本 |
| **WorkspaceLock / ownerToken** | 稳定全局OS占用锁，配仓外.meta sidecar与进程出生身份；过期/拿到空闲锁不证明旧写者已停止 | [并发安全 §3、§6](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 当前副本占用者 |
| **GitCommonLock** | common-dir受管管理锁，基线构造/物化/合并验证锁外，必要注册/refs CAS短锁；不替代Git自身锁 | [并发安全 §3、§5.2](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 仓库管理操作等待 |
| **ResourceCoordinator** | TS四类单资源队列，仅管底座Runner/Git/Verify/Target，共享独占/容量/取消；禁止嵌套互等，不承诺全机容量或FIFO | [并发安全 §4](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 等待执行资源 |
| **WIP baseline** | private index由稳定源构造的工作文件起点，不改用户index但写objects/内部refs；净差量可能依赖WIP，refs命名空间不是秘密保护 | [并发安全 §5.1、§7.2](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 含草稿的执行起点 |
| **单表durable intent / reconciliation** | workspaces的op/phase/epoch/payload与仓外sidecar先登记，事务外Git/FS后幂等对账；旧未决操作不能被新op覆盖 | [并发安全 §3.1、§5～6](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 恢复未完成操作 |
| **冻结成果与明确交付** | 写者停止后底座完整冻结，分支重放成功才称干净分支，失败保留依赖patch；快捷落盘另有批次恢复，不称零风险 | [并发安全 §7](../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md) | 交付分支 / 基线patch |
| **`Agent Doctor`（前向兼容能力自检）** | 动态探测外部 CLI 协议握手、MCP 传输与解压版路径移动；**严禁写死版本上限拦截新版 CLI**（未知字段宽容忽略，可选能力平滑降级） | [规范 §5.1](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | AI 工具环境体检 |
| **`ReplayDriver` & `external_mcp`** | `ReplayDriver` 确定性脚本回放支撑双端 CI 与离线演示；`external_mcp` 在 1A 即优先提供只读 MCP、`vane notify` 阻塞 Hook 与 3 分钟 🟡「状态不明提醒」 | [规范 §1.3, §6](../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md) | 离线演示 / 外部工具接入 |

## 当前阶段已批准的补充口径

依据：[ADR-0003](./docs/adr/0003-workspace-isolation-and-trust-model.md) 与 [Phase 1 调整计划](./docs/plans/phase-1-realignment-plan.md)。全产品术语中的桌面分发、WIP、主目录 apply 与外部宿主能力按相应后续阶段实施。

- x_vane/x_console 同字段等价可去重，冲突告警并标 unknown、阻止默认注入；批准的新写入采用 x_vane，导入不重写旧文档。
- 无源码锚点知识须显式确认内容/挂载基准，并复检声明的来源、环境依赖与期限；缺基准或依赖不明仍 unknown，fresh 不生成执行 verified。
- OKF 协议身份保持大小写敏感；NFC 逻辑键与原生物理路径核验分开，同键多物理文件拒绝自动合并。
- 同一 vane-mcp 的最小 DataDir/Target OS 锁前置到子1；完整受控启动与物理停止是独立代码写门槛。子1仅单文件批准/索引恢复，子2同包新旧替代对，完整跨包批次在 Phase 1A。
