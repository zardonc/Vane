# Vane 架构调整核查与 Phase 1 重拆研究

研究日期：2026-12-27；最后 Git 来源快照核对：2026-12-27 18:53 UTC。本文件是独立研究建议，不是已批准的新 ADR、执行规划或 Issue 修改。只新建本文件；未改代码、原有文档、Git 分支/工作树、Issue 或 PR，未提交。未执行模型调用、代码测试、原生系统能力或双平台验收。旧规划和 tracker 正文按本轮读取时快照对照；主 Agent 后续形成的重拆文档/票不在本文评审范围内，本文不声称其仍与读取时相同。

## 1. 结论与证据等级

**已确认：当前设计已实质改变旧 Phase 1 的架构、验收口径与依赖顺序，应先更新规范/任务映射，再按两个可验收子里程碑推进。** 保留独立 TS 知识工厂、单 Node 写者、外部驱动和 Session 隔离基础；先以 Codex/Replay 的只读及仓外提案验证上下文复用价值，再在真实系统原语通过后开放干净仓 Worktree 双副本。不能继续把旧原地写域引擎、累计 Token 轮换、版本区间拦截及两条件 T02 当成现行要求。[D0:9–27；D1:40–61,176–204；D5:13–22]

**已确认的设计不等于已经验证的实现。** 设计自身把十/十一轮复审修正标为工程建议、未实现/未实测；H1a～H6 仍待实证。本文的“复用”“重写”“依赖候选”均是从文档与源码得出的工程判断，没有估算行数、节省比例或承诺兼容成本。[D2:6,219；D5:17,21,28–41]

### 读取的版本与原始状态

| 来源 | 本次读取的快照 | 说明 |
| --- | --- | --- |
| Vane | `01023b3a3ff95ecd84abaa6b7b0eb9f486247f6637975c0bb2356a08969d3214`，`feat/phase-1-foundation` | `git remote -v` 与 `gh repo view` 均确认 `zardonc/Vane`。开始时有 `AGENTS.md`、`docs/agents/domain.md` 修改及未跟踪 `docs/research/`；全部保留。 |
| 设计仓库 Notes-sur-l-IA | `152314aabb92f7ed04c4dfe1a9cda703c7575131` | `git status --short`、`git diff --name-only`、`git diff --cached --name-only` 均为空。现行设计来自已提交文件，没有工作区差异需要另行叠加。 |
| 未合入旧 P1-08 | `7093a1c3e889926f5025c1737e389c2231b53f52f9e28eafd71e92838c4def05` | `git worktree list --porcelain` 显示 `t3/task-engine` 与 `t3/verify-p1-08-tests` 两工作树保留该提交；主分支树没有 `src/engine/`。仅用 `git show` 读取，没有合并、清理或修改。 |
| GitHub tracker | [Spec #1](https://github.com/zardonc/Vane/issues/1) 与 [#2～#15](https://github.com/zardonc/Vane/issues/2) | 用 `gh issue list --state all --limit 100 --json number,title,body,url,comments,updatedAt,state,closedAt` 读取全部正文/评论，再逐项 `gh issue view --json number,blockedBy` 核验原生依赖。15 个全部 OPEN，评论均为 0；不是根据旧记忆推断当前状态。 |
| OKF 官方规范 | `dfef2d1572aba0f9a1b7d305f6cf02836b62cce1` | 通过 `gh api` 读取 ADR-0002 已固定版本的官方 `SPEC.md`；不宣称该固定版本是最新上游。标准只要求非空 `type`、允许未知类型/扩展，路径大小写敏感，扩展推荐 `x-` 前缀。[E1] |

### Git 历史确认的实际变化

已读取下列提交的主规范补丁，而非仅根据提交标题判断。时间均为设计仓库提交时间（`-0700`）。最新两次修正替代较早的绝对保证，不能回到 `627a952` 或第十轮草稿实施。

| 提交 | 日期与已核对的变化 | 对旧实现的影响 |
| --- | --- | --- |
| `d29ef7d` | 2026-12-26 10:32：瞬时水位取代累计上下文推断；独立 Node/关闭 runAsNode、双轨 MCP、跨平台生命周期方向收口。 | ADR-0001 与 Session 守卫必须重新对齐。 |
| `d78e282` | 2026-12-26 14:07：三条件 T02、三栏接续、ReviewLoop 不收敛出口、聚焦与双哈希方向；新增工作区安全专篇，仍存在原地写过渡方案。 | 两条件实验与旧摘要卡不够；该提交本身不能作为最终 Worktree 方案。 |
| `556a46f` | 2026-12-26 21:50：引入独立 Workspace、完整冻结/恢复要求；当时仍保留 `in_place` 和 `workspace_operations`。 | 后续简化已删除这些兼容项，不能按这个版本增加双引擎/双表。 |
| `82214e2` | 2026-12-26 23:25：补丁明确删除 `in_place`，采用 detach、`refs/vane/*`、单张 `workspaces`、单一原生二进制等简化方向。 | 原地 Agent 写引擎退出新 Phase 1。其早期纯 Node/依赖共享/落盘保证还需按当前安全专篇修正。 |
| `8772cb9` | 2026-12-27 00:23：主规范与安全专篇继续修正。 | 以最终安全文档的系统原语、staging/refs、短落盘与恢复契约为准。 |
| `627a952` | 2026-12-27 09:44：新增 Tier 0～3、`project_facts`、`pitfall`、触发溯源及后续迭代清单。 | 新增基础复用需求；当时“统一冻结全部工具”“非 stale 可注入”“永久禁试错”等表述不能直接采用。 |
| `7f703af` | 2026-12-27 10:40：限定 Vane 可控前缀；最小工具配置档、`stable+fresh`、事实分级、失败适用依据与统一审批恢复。 | 这些可信边界必须写入实现与验收。 |
| `152314a` | 2026-12-27 10:51：澄清 `6+9` 为逻辑基线表、补子里程碑 1 本地作用域鉴权与 L0 执行事实，并调整后续迭代。 | 不按物理 SQLite 表总数机械删表；早期闭环不能后置鉴权/执行事实。 |

对应现行替代记录见 [D5:13–22]；最终范围与责任见 [D1:72–78,92–108,117–135,197–220]。

## 2. 现行架构、范围与责任边界

| 已确认方向 | 当前要求 | 来源 |
| --- | --- | --- |
| 核心价值与产品范围 | 个人同时推进 2～3 个任务；防过期上下文、可核验接续、阻塞/额度控制；自用高频可用性优先。T02 比较原流程、人工喂同资料、Vane 自动组装三个条件，区分本地检索、厂商缓存和净人工收益。 | D1:13–34,193–204；D5:32–41 |
| 原有六层执行模型继续保留 | Role/Runner/Task/Run/Session/Step 的正交关系、Session 强绑唯一 Task/Runner、Librarian 每次新 Session 仍有效；Task 只持久化五主态，恢复卡优先的六级派生态不另造准备主态。 | D1:40–61；D4:13–18；D2:153 |
| 三模式与 Workspace | `read_only`、`external_proposal`、`worktree`；受支持 Git 代码写唯一走独立 detach 副本，不再有 `in_place`。外部既有 Worktree 是 ownership 属性，默认只读观察，不能自动接管/回收。一个 Run 绑定一个 Workspace/owner，Task 可多次尝试。 | D1:49,58,92–94；D2:12–27,95 |
| 单写者与鉴权 | 按 DataDir 唯一 Node daemon，HTTP/WS/标准 `/mcp`；Host/Origin、管理凭证和绑定 Project/Task/Run/Role/Access/Workspace 的运行凭证前置到 1A-0。UI 活跃 WS 纳入保活。 | D1:72–74,198；D3:63 |
| 系统原语与代码写门槛 | TS 管状态/队列；可靠 OS 锁、出生身份、Windows Job/受管进程停止不能用 `wx`/裸 PID/taskkill 冒充。只读与仓外提案可先验价值；代码写前必须验证，可提前同一个 `vane-mcp` 最小子命令。 | D1:73,78,199；D2:42–48,72–83,141–153 |
| Worktree 准备/恢复 | 单张 `workspaces` 行存 op/phase/owner/payload；仓外 `.meta` sidecar、稳定 WorkspaceLock；意图→占用→no-checkout 注册→锁外物化→CAS ready。旧未收敛意图不能覆盖，Setup 未知不能盲重跑。 | D2:54–68,125–153 |
| 队列与依赖隔离 | 只管 Runner/Git/Verify/Target 四类受控资源，禁止嵌套互等/升锁；idle 回合不占 Runner，常驻进程另计。可变依赖/输出/测试 DB 独立，不默认 Junction 主仓 node_modules；端口必须真实 bind/readiness。 | D2:87–109 |
| 成果与交付 | 停止写者后完整冻结未提交/未跟踪/二进制/模式，绑定实际版本。分支差量重放成功才叫干净分支；依赖 WIP 时保留基线 patch，不带入用户 WIP。主目录 apply 是单次批准操作，另有目标/index/类型 CAS、备份与逐项恢复，不保证多文件原子。 | D2:157–187 |
| 知识工厂 | 保持纯 TS 解耦，负责 OKF、锚点、检索、单文件写原语。多文件批准、Target 锁、批次恢复及权限归 orchestrator；不得从工厂绕过统一审批落盘。独立 npm 发包后置。 | D1:20,92,134–135,220 |
| 知识信任与新鲜度 | `x_vane` 兼容旧 `x_console`；保留来源/生成/核验与生命周期区别。双哈希保留缩进；多解及超 5 跳为 unknown。L2/L3 自动注入必须 `stable+fresh`，派单前实时核验实际 Workspace 源码，L3 挂载快照与 overrides 显式处理。 | D1:102–108,118–132 |
| 跨 Session 基础复用 | Tier 0 工具档、Tier 1 稳定知识、Tier 2 模块事实/踩坑、Tier 3 动态后缀；只约束 Vane 可控段。事实分 declared/observed/verified，绑定源码/依赖/环境；缺缓存数据记 unknown，不记零。pitfall 走 L1→人审 CAS→写入/索引，失败不可显示已生效。 | D1:120–135；D3:177–182 |
| 网关与 UI | 先 Codex+Replay，ACP 后接；能力握手优于版本号，未知事件宽容保留，可选能力降级。1A-0/1A 共用固定聚焦四面板；不复刻完整重型对话/代码审校 IDE。 | D1:29–33,75,141–176,198–199 |
| 后置边界 | Electron 分发/Win 双形态与 macOS JIT 冒烟属 1A；Mac DMG 与受控外部写/只读 Cron 属 1B。外部只读 MCP/Hook 优先于 Cron。自由布局、图画布、黑板/Repo-Map/切片/聚类、事件编排、重计算均按后续触发条件处理。 | D1:80–88,200–220；D5:47–57 |

## 3. 旧 ADR、规划与实现的逐项差异

### 3.1 ADR 与术语必须显式修订

| 旧来源 | 可保留 | 已不适用/需要重新确认的内容 |
| --- | --- | --- |
| ADR-0001:21–88 | 六层关系；Session 不跨 Task；同 Task/Runner 的 idle 条件复用；tainted 隔离；Librarian 新会话。 | :53 四元组身份扩为 Workspace/owner 六元组；:79 摘要卡升级三栏物理事实/Agent 回报/未决问题。新源码/角色权限与实际 Workspace 必须随接续重核。[D1:47,61,145–150] |
| ADR-0001:102–106,144–146 | 轮换可解释、maxSessionTurns、外部已上报数据保留作账目。 | 删累计字符估算用作窗口占用与 compaction 即强制轮换规则。新规则按可靠瞬时水位，否则轮次兜底；缓存 Token 是单请求账目，不能混作占用。[D1:47,126] |
| ADR-0001:110–129 | Runner 活跃回合计量，等待人类的能力/资源规则，WAL+FULL。 | 同主目录 writeScope 重叠作为全局代码并发闸门已被每 Workspace 单写者替代；未决副本保全不能阻塞其他独立副本。增加单表 Workspace、短资源队列与物理停止放行。原 8 表不是完整新账本。[D1:58,74；D2:99–105,149] |
| ADR-0002 | 固定版本的真实握手/协议录制、配置哈希防改、每线程 MCP 隔离、已知用量语义。 | 它只证明旧 Windows 安装版本与控制场景，不证明当前所有版本/平台、HTTP MCP、工具调用/恢复/停止。:100–102、142–143 的估算建议被现行水位规则替代；:49 taskkill 测试不证明 Job 归属。[V3:63–76,100–127,194–200；D1:176；D2:44–46] |
| Vane GLOSSARY | 核心领域名称、OKF 路径/包隔离、回执与只读发现。 | :9 零原生薄代理、:14 Task 持久化 in_review/paused、:24 原地写域、:25 原 Index 快照回滚、:27 四元组、:28 全任务默认 5s、:32 多解取最小行、:33 工厂批次职责、:34 版本区间等均需对齐。现行设计术语不是直接覆盖原文即可解决所有兼容问题。[D4:9–44] |

### 3.2 复用与删改建议（工程判断，非已批准变更）

| 部分与读取证据 | 建议 | 理由与复核范围 |
| --- | --- | --- |
| `okf/frontmatter.ts`、`okf/paths.ts`、`okf/index.ts:30–47`；`okf/console.ts:9–21,44–68` | **局部修改复用** | 保留无损文本、未知字段、URI 解析与 4096 字节资格。增加新扩展/双哈希/作用域/核验映射与兼容读；当前只读 `frontmatter.x_console`，draft 也可 defaultInlineEligible，不能继续等同可自动注入。[D1:102–108,118] |
| `discovery/index.ts`、P1-02 既有只读 DI | **复用并扩大验收** | 旧“临时干净仓 status 空”不足：补暂存/未暂存/原未跟踪/真实 index 哈希不变，以及特殊仓降级/路径身份。当前发现不是代码副本初始化。[D1:112–113；D3:53,59,62] |
| `store/schema.ts:3–25`、`search/index.ts:63–75` | **局部修改复用** | 保留 SQLite/FTS5 unicode61、TS 分词、字面匹配、增量与版本重建；加 project_facts、生命周期/新鲜度默认过滤、L3/overrides、版本绑定。当前 search 只是返回 freshness，无自动排除策略；不能把普通检索结果直接全部注入。[D1:118–132,196] |
| `freshness/anchors.ts:68–89`、`freshness/index.ts:43–64`、`graph/index.ts` | **修改复用** | 旧哈希已经保留缩进且 CRLF→LF，**不能把设计讨论中的 trim 漏报误说成当前函数 bug**。复用该 exact 算法；改双哈希 schema、歧义 unknown、hop 截断状态、Workspace/sourceVersion。当前多解仍 fresh，截断仅 notices，二者与设计冲突。[D1:105–108；D3:45,178] |
| `freshness/batches.ts`、`writer.ts`；`store/schema.ts:26–37` | **重划职责；需要较多修改的批次部分可替换** | 保留单文件完整字节/哈希校验和暂存写原语；工厂中的 write_batches/write_scopes 不能继续成为跨包审批/恢复权威。编排器 attention_items 负责批准内容/Target 锁/逐项 old-new/备份与崩溃恢复。`6+9` 为逻辑基线，不等于这三张现有支撑表必须无条件立即删除。[D1:74,92,134；D2:183–187] |
| `driver/replay.ts`、`drivers/stdio/transport.ts`、协议样本/合约夹具 | **复用** | 事件脚本、流边界、RPC/断连/权限负例仍有价值；修改身份/能力/回执契约。不得以旧清理测试替代真实 OS 停止验收。[D3:57,71,129–135] |
| `doctor/doctor.ts:52–59,82–96` | **删除版本上限门控，保留发现/去重/诊断骨架** | 当前先判断 supplied versionPolicy，非 supported 不 authenticate/handshake；应改能力探测后按最低必需能力决定，可选项降级，高版本不误拦。版本仍保留为证据。[D1:176；D3:57] |
| `driver/contracts.ts:2–7,69–80`，Codex/ACP 驱动 | **契约较大修改、传输实现复用** | 增 Workspace/owner 身份、能力与隔离等级、HTTP/stdio 决策和可选用量；旧接口是 handle/startTurn 形态且无 capabilities。方法名调整是工程选择，不能为了套签名重写全部传输。ACP 已存在可保留，其完成不再是早期 T02 硬前置。[D1:145–176,198–199] |
| `session/context-guard.ts:3–16`、`session-manager.ts:85–86,152–168` | **复用管理器，替换守卫语义** | 当前 fallback 累计估算，reportedTokens 还可来自 lastCall.inputTokens，并持久化 compactionDetected；保留 Session 绑定/轮次/tainted 与原始账目，不能继续用账目或 compaction 标记判断瞬时水位。[D1:47,126] |
| `store/runtime-store.ts:18–46` | **迁移扩展复用** | 8 表/WAL+FULL/关系与 JSON 载荷可保留；补 Workspace 单表、运行/批次语义与 macOS fullfsync、迁移/旧记录恢复。不要从开放 DB 构造器推断 daemon 单实例已验证。[D1:74；D2:64] |
| 未合入 `7093a1c` 的 `engine/types.ts:6`、`task-engine.ts:46–52`、`snapshot.ts:47–71,90–122` | **不整体合入；大幅重写部分可舍弃** | 旧 TaskStatus 持久化多种派生态，以 cwd/全局写域和原地 snapshot/restore 为中心，违背五主态/每副本模型。保留可证明适用的摘要/内容比较/幂等经验，重新实现 Workspace/owner/冻结/恢复；私有 Index 思路可借鉴，但 WIP 需稳定 staging、全文件类型/版本与完整冻结。保留原提交/工作树作为可复查证据，本文没有清理授权动作。[D1:49–61；D2:117–135,159–187] |
| `workbench-ui/src/index.ts:1`；当前源码树无 daemon/runbooks/librarian | **按新闭环实现** | UI 目前只是包常量，不存在可直接迁移的完整页面；daemon/Runbook 也不能被当成已集成功能。保留包边界，单套固定四面板；不前置自由布局/图画布。[D1:75,92,218] |

## 4. 已发布 Spec/Issue 与旧依赖映射

本表覆盖全部已读取 Issue；正文均未修改。旧原生边均与旧规划拓扑吻合，但全部 blocker 仍 OPEN，因此只能代表 tracker 当前阻塞状态，不能说明旧分支中没有实现。

| 旧 Issue / 规划任务 | 当前原生 blocked-by | 新范围映射与处理建议 | 一手依据 |
| --- | --- | --- | --- |
| [#1 Phase 1](https://github.com/zardonc/Vane/issues/1) | 父 Spec | **重写总目标/阶段验收与依赖图**。旧 M0→M1/M2→M3 分层链改成两个纵向子里程碑；不用“同时完成双真实驱动/完整 Runbook”阻塞早期 T02。 | V0:6,19–46；D1:197–204 |
| [#2 P1-01](https://github.com/zardonc/Vane/issues/2) | 无 | **保留历史证据，增加新能力缺口复核**；不重复所有已确定 OKF/协议事实。双平台/HTTP/瞬时水位/OS 隔离仍需新证据。 | V3:104–127,194–200；D1:176 |
| [#3 P1-02](https://github.com/zardonc/Vane/issues/3) | #2 | **修改复用**：x_vane/旧 x_console、核验/生命周期、双哈希 schema、NFC/物理身份、脏仓零侵入、特殊仓识别。 | V0:71–87；D1:102–113；D3:40,53,62 |
| [#4 P1-03](https://github.com/zardonc/Vane/issues/4) | #3 | **修改复用**：增声明级 facts、L2/L3 stable+fresh/overrides 与版本检索。保留 FTS/字面/分词版本检测，不前置原生 ICU tokenizer。 | V0:89–97；D1:118–132,196 |
| [#5 P1-04](https://github.com/zardonc/Vane/issues/5) | #4 | **拆成锚点/过滤改造与审批写原语**。多解取最小行变 unknown，截断要改状态；多文件恢复归编排器。旧 T07 不再是新 T07。 | V0:99–120；D1:105–108,92；D3:45,59 |
| [#6 P1-05](https://github.com/zardonc/Vane/issues/6) | #2 | **修改复用**：六元组/能力档/动态传输，Doctor 删除高版本拦截，Replay 扩展新场景。旧 T10 诊断迁到新 T05。 | V0:126–134；D1:145–176；D3:57,62 |
| [#7 P1-06](https://github.com/zardonc/Vane/issues/7) | #6 | **Codex/ACP 分开验证**：先 Codex+Replay；已有 ACP 保留，但在子里程碑 2 接入。HTTP 能力与安全隔离/停止按真实驱动验证。 | V0:136–145；D1:31,198–199 |
| [#8 P1-07](https://github.com/zardonc/Vane/issues/8) | #6 | **修改复用**：账本迁移单 Workspace、五主态/额度/触发元数据，可靠瞬时水位与轮次；删估算/compaction 即轮换验收。 | V0:147–155；V2:102–129；D1:47–58,74 |
| [#9 P1-08](https://github.com/zardonc/Vane/issues/9) | #8、#5 | **较大重拆**：先只读/提案 Task、三栏接续/身份/额度；再独立 Workspace/OS 停止/四资源队列/冻结。原地快照写引擎不整体合入。 | V0:157–165；D1:49–61；D2:125–175 |
| [#10 P1-09](https://github.com/zardonc/Vane/issues/10) | #9 | **拆轻量 pitfall 审批快环与 Librarian/ReviewLoop**。批准统一 CAS/Target/恢复；首轮全通过早停，两轮不收敛转人工，不伪造通过。“原子批次”字样必须纠正。 | V0:167–174；D1:60,134–135；D3:64,180–182 |
| [#11 P1-10](https://github.com/zardonc/Vane/issues/11) | #10、#5 | **服务与全套 Runbook 解耦**：鉴权 HTTP/WS/MCP、管理/运行凭证与 lookup_facts 前置；动态 HTTP/TS桥，1A 同一 vane-mcp 原生收口。不能等完整 #10 才提供检索/派单接口。 | V0:176–183；D1:72–78,198 |
| [#12 P1-11](https://github.com/zardonc/Vane/issues/12) | #11 | **更新为单套固定四面板**：复用同一 UI，带 Tier/来源/排除原因、单主动作、三栏接续/真实 cwd。旧“不引 Dockview”与当前“dockview-react 固定容器”有明确冲突。 | V0:189–197；D1:75,199；D3:6,21 |
| [#13 P1-12](https://github.com/zardonc/Vane/issues/13) | #12 | **加入统一审批/风险与索引失败状态**，保留 CodeMirror Diff；即时命中须建立在批准写入和索引完成，不承诺固定延迟。可同 #12 共建 DTO/布局，不必按面板机械串行开发。 | V0:199–206；D1:132–135 |
| [#14 P1-13](https://github.com/zardonc/Vane/issues/14) | #13、#7 | **分两套阶段验收证据**：早期 C/T/S 子集与后期 W/平台子集；更新编号与断言，不再硬等 ACP 或完整 Runbook 才测早期闭环。双平台仍是最终契约。 | V0:208–215；D3:6,71,173；D2:209–212 |
| [#15 P1-14](https://github.com/zardonc/Vane/issues/15) | #14 | **重写实验**：同知识/事实/踩坑快照三条件，记录净人工、遗漏/探盘、冷热与可见缓存；10 组只是试点，先固定继续/裁剪标准。ACP/多 Agent Runbook 移入子里程碑 2，不阻单驱动首门槛。 | V0:217–224；D1:193–204；D3:54 |

### 验收编号必须迁移，不能仅改标题

- 旧 **T07**（5,000 文档增量、锚点/图传播）迁入现行 **C6/S02** 的检索/锚点与停机替换断言；新 **T07** 是非 Git/特殊 Git 降级。旧 `≤1000ms` 是已发布旧验收条件，新 C6 改为 Recall@K/p95，是否继续保留旧硬阈值需确认，不能自行放宽。[V0:107,119,238；D3:45,59]
- 旧 **T10 诊断** 转到新 **T05** 高版本/未知字段/HTTP 降级；新 **T10** 是跨平台路径大小写/NFC/物理碰撞。[V0:241；D3:57,62]
- 旧 **T03** 增 Tier 稳定段、统一 pitfall、失败适用边界与三栏接续；旧 **T08/T09** 增恢复优先/派发未知对账与额度/物理停止；新 **T11** 前置本地作用域权限，不仅检查全局 Token。[D3:55,60–63]
- Worktree **W01～W12** 与 **S01～S06** 是新必需覆盖；S07/S08 是后续功能触发后案例，不能加入早期 Go/No-Go 硬阻塞。C7/C8 等 VM/平台证据不等于纯回放自动化已通过。[D3:46–47,71–184]

## 5. 新 Phase 1 可验收纵向切片与真实依赖候选

以下编号只在本文用于讨论，不是新 Issue 编号或已确认计划。依赖指**该切片可验收的真实前置产物**；DTO/端口/夹具固定后可并行开发，不应把整个大任务作为不必要 blocker。

### 子里程碑 1：只读/仓外提案与跨 Session 复用价值

| 候选切片 | 端到端可验收结果 | 真正前置 | 映射 |
| --- | --- | --- | --- |
| A1 知识与事实只读闭环 | 脏仓打开→仓外索引→L2/L3 风险过滤检索→事实分级/失效→实际 Workspace 源核验；全项目/index 无写入。 | 新扩展/锚点/无锚点基准问题确认；导入/检索接口。已有 #3/#4/#5 代码可改，不必重跑整个 M0。 | C1/C6，T01 只读部分、T10，S02/S03；D1:196 |
| A2 单驱动能力与 MCP 闭环 | 能力握手→HTTP 直连或 stdio 降级→Codex/Replay 派单→未知事件宽容→可靠/缺失用量回执。 | 身份/能力档接口；可控 MCP 服务夹具。完整 ACP 不阻塞。 | T05，S01；D1:31,176,198 |
| A3 受鉴权服务与固定工作台 | 单写者服务→同源四面板→知识预览与单主动作→管理/运行凭证权限拒绝、WS 保活。 | A1 数据接口；服务唯一性/锁放行边界见问题 Q4；A2 可先用 Replay。全套 Librarian/Runbook 不是前置。 | T11 1A-0 部分；D1:72–75,198 |
| A4 只读 Task/Session/接续闭环 | 派单→阻塞/审批→结束或换 Session→三栏接续→quota/旧身份/未发与未知派发正确处理。 | A2、A3 最小派单接口及 A1 上下文查询；新的五主态/六元组/守卫契约。 | C4，T03/T08/T09，S01/S02/S05；D1:47–61 |
| A5 单项 pitfall 人审生效闭环 | L1 速记→预览内容/来源/适用域→绑定摘要批准→统一 Target 写锁/单文件落盘→刷新索引→下次派单召回；失败不误报生效。Run 的观察证据可重建 facts。 | A1、A3 管理鉴权、A4 运行证据；可靠 DataDir/Target 锁及审批落盘责任（Q4）；仅借工厂单文件原语。 | C3/C4 对应单项基础，S03/S04；D1:129–135,198 |
| A6 自动证据与三条件 T02 首门槛 | 真实 SQLite/Git/FS+Replay 回归，固定样本/质量/人工耗时口径，Codex 只读或仓外提案三条件对照，给继续/回调结论。 | A1～A5 的最小闭环；实验门槛预先确认（Q6）。全 W 集/ACP/完整 T12 不作为此门槛。 | T02、阶段 C/T/S 子集；D1:193–204；D3:54 |

S06 的提案分组/同内容去重可以先用确定性输入验证；跨文件 replacement/退池中断恢复仍应在对应批次切片完整验收，不能宣称 A5 单文件用例已覆盖 S06 全部。首版仍须落实 S01～S06，具体分配见 Q5。[D3:173,180–182]

### 子里程碑 2：代码写安全门槛与干净仓双副本

| 候选切片 | 端到端可验收结果 | 真正前置 | 映射 |
| --- | --- | --- | --- |
| B1 单一 vane-mcp 系统能力 | OS 文件锁/稳定 key、出生身份、受控启动/Job 或进程组、停止后代/服务与故障降级可证明。 | RuntimePlatformPort 合同与目标平台支持范围；可独立准备，与早期知识价值验证不互相串行。其代码写验收是 B2 的硬 gate。 | W08/平台 W12；D2:44–46,72–83,141–151 |
| B2 干净仓双 Workspace 与冻结交付 | 登记意图→锁→detach no-checkout→锁外独立物化→两个副本运行→安全停止→完整冻结→可重放分支/基线 patch；主目录/index 不变，错误/未知保全。 | B1 已验证；A4 Run/身份与 A1 版本知识；单 Workspace 表/sidecar、四类资源队列。不可用“writeScope 字符串互斥”替代。 | W01～W03/W06/W08/W10/W11、对应 W12；D2:210 |
| B3 ACP 能力接入 | 相同驱动合约下 ACP 能力/传输/用量降级，真实只读或提案接续。 | A2/A4 合约与服务。无需等 B2 全部代码写验收才做只读 ACP。 | D1:199；旧 #7 后半 |
| B4 Librarian/ReviewLoop | 独立仓外提案→内容同摘要去重/备选→首轮收敛早停或两轮人工裁决→统一批准/批次恢复。 | A4/A5、提案 artifact 与静态 Step/Runner 资源接口；实际跨包写时所需锁/恢复。提案并行不天然依赖完整代码 Worktree。 | T12、S06；D1:60,135,199 |
| B5 双副本安全与净收益门槛 | 确定性屏障验证真实 Git/FS/SQLite/进程；同任务集串行 vs 2～3 副本比较准备/等待/冻结/验证/集成/恢复/人工与磁盘；绑定实际成果版本。 | B2；双驱动/Runbook 的对应阶段验收由 B3/B4 独立加入，不把“并发数更大”当收益。 | H4b；D2:210,215；D5:38 |

**后续阶段边界保持清楚**：WIP、独立可变环境/缓存、目标分支重放验证、主目录短落盘、全 W01～W12、Electron/Win 分发与 Mac 签名冒烟属 1A；Mac VM、受控外部写与只读 Cron 属 1B。若具体代码写用到了 Job/锁，不能因“1A 完整分发”把这些原语后置。外部只读 MCP/notify Hook 优先于 Cron；不把新版设计后置的图谱/事件引擎重新加回当前 Phase 1。[D1:200–220；D2:209–213]

## 6. 必须确认的冲突与未明确契约

以下是具体来源之间的冲突或实现所必需但尚未定义的边界，**本文不自行决策**。可先完成不依赖这些决策的只读调查、协议证据和独立接口设计。

**收尾补清的两条边界**：1A-0 子1含单写者服务与人审知识落盘，并非所有路径都只读。跨实例 DataDir/Target 的可靠 OS 锁不能由 `wx` 或内存 mutex 替代；主 Agent 的拟实施方向是提前同一个 `vane-mcp` 最小锁子命令，完整 Job/出生身份/受控启动与停止另行验收后才开放代码写。这是针对 Q4 的具体落地方向，尚非本研究证明系统原语已经通过。其次，`status=stable` 只代表生命周期，不等于 `fresh`；无锚点且缺少所需核验基准时保持 `unknown`，不自动注入。非源码知识如何建立有效基准仍按 Q3 待确认。[D1:72–78,103–108,118,134,198–199；D2:44,72–79]

| 问题 | 明确来源与缺口 | 影响与应确认内容 |
| --- | --- | --- |
| Q1 新旧扩展/锚点同时存在 | D1:104 明确导入兼容 x_console，:105 改 exactLfSha256；旧 #3/#5 与代码只读 x_console/sha256。文档未规定双字段并存/冲突优先级。 | 确认只读兼容映射与冲突处理、写回只写哪种扩展、旧 sha256 映射 exact 的条件。不能静默重序列化原文或让一份更弱基准覆盖另一份。 |
| Q2 NFC 逻辑键与 OKF 标识 | D1:102 要逻辑键 NFC；D2:81 要逻辑大小写/NFC 与物理 ID；旧 #3/ADR-0002 和官方 OKF:385 要协议路径大小写敏感。 | 保留原协议 ID 与原生路径，明确规范化/物理别名/碰撞拒绝层次；不能为 Windows 查找统一 lower-case 协议标识。需要确认 NFC 等价但不同物理文件/引用如何表达。 |
| Q3 非源码知识的 fresh 基准 | D1:108 为“缺失所需基准 unknown”，:118 L2/L3 必须 stable+fresh，:134 新批准 pitfall 要可召回；现有 freshness/index.ts:44–47 对无 anchors 一律 unknown。 | 明确没有源码锚点的规则卡/L3/pitfall 怎样判 fresh：正文/挂载快照、来源/环境依赖、人工核验的实际基准。人审不能自动变为执行验证；不应为让新卡可用直接把无锚点全部标 fresh。 |
| Q4 纯 TS 子1与全局 OS 锁 | D1:78、D2:44 允许 TS 只读/仓外提案先验；但 D1:72 要 DataDir 唯一写者，D2:72–79 要全局 OS DataDir/Target 锁，D1:134 要统一 pitfall 落盘 Target 锁。Node 标准 fs 原语不足已在当前设计明确。 | 早期单写者服务/知识批准需要哪些已验证原语；是否提前同一 vane-mcp 的 DataDir/Target 最小子命令，还是明确限制某些运行/落盘能力。不能把进程内锁声称为跨 DataDir 安全，也不能自行删掉子1的 pitfall 闭环。 |
| Q5 子1批次验收最小边界 | D1:198 子1含统一 pitfall 快环；D1:199 子2接 Librarian/Runbook；D3:173 首版含 S01～S06，C3:42 涉跨包30文件，而 D2:211 把全批次/主目录恢复列到1A。 | 明确子1单文件批准/索引恢复、子2 replacement/提案批次、1A跨包与主目录恢复的验收分配。不能让完整 T12/全 C3 阻塞早期只读实验，也不能声称单项批准覆盖全批次恢复。 |
| Q6 T02/H4b与历史性能阈值 | D1:204 要实验前固定质量、开销、继续/裁剪标准且10组不自动统计显著；旧 #5 明确增量 ≤1000ms，而新 C6:45 使用 Recall@K/p95。 | 确认任务集、主指标/阈值、顺序/冷热控制、双平台可用验证资源；是否保留旧1000ms为回归门槛。缺厂商缓存数据仍可验遗漏/人工耗时，但不能伪造显著收益。 |
| Q7 新权威设计与旧已发布契约 | AGENTS.md:17、domain.md:7,53 要冲突提示确认；旧 ADR/Issue 仍接受旧规则。D5:17,21 又把最新安全/可信修正标为工程建议待验证。 | 用 ADR/重拆票记录现行设计替代的旧契约与尚待验证的修正。主任务已授权按新设计对齐时，不重复要求同范围批准；只对尚未明确或超出已授权基线的决策请求确认。研究建议不能直接被解释为用户批准。 |

固定四面板使用 `dockview-react`、禁版本上限、移除 in_place、后置 Cron/自由图谱等在当前权威主规范已有明确答案，旧规划的相反要求应作为上述基线更新的一部分处理；不需要重新虚构选型问题。[D1:29,75,176,182,201–218]

## 7. 可复查的一手证据索引

所有设计行号对应设计仓库 `152314aabb92f7ed04c4dfe1a9cda703c7575131`。Vane 文档/源码行号对应本次读取的 `01023b3a...`；主 Agent 后续编辑后应按该 SHA 重读，不能把新行号与旧结论混用。

| ID | 路径与主要行号 |
| --- | --- |
| D0 | [设计 README](C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/README.md:7)，7–27，五权威文档、当前核心方向与历史资料区分。 |
| D1 | [产品架构与首版工程规范](C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md:38)，13–34 产品边界，40–61执行核心，72–94架构，102–135知识契约，145–185驱动/工作区，193–220阶段。 |
| D2 | [并发隔离与工作区安全规范](C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md:8)，12–27模式/保证，42–48平台，54–83单表/锁，87–109依赖/队列，115–153准备/停止，157–195成果/恢复/回收，207–219阶段与证据限制。 |
| D3 | [分层验收矩阵](C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/多-Agent-协作与控制-首版验收场景.md:34)，40–66 C/T，71–167 W，173–184 S。 |
| D4 | [设计 GLOSSARY](C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/GLOSSARY.md:7)，7–45 现行术语。 |
| D5 | [讨论演变与未决事项](C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/06-讨论演变与未决事项.md:9)，13–22替代关系，28–41证据等级与假设，47–57后续范围。 |
| V0 | [旧 phase-1-plan](C:/Users/inthe/IdeaProjects/Vane/docs/plans/phase-1-plan.md:1)，1–46旧阶段/依赖，55–224任务，232–243旧编号。 |
| V1 | [Vane GLOSSARY](C:/Users/inthe/IdeaProjects/Vane/GLOSSARY.md:9)，9–36旧术语。 |
| V2 | [ADR-0001](C:/Users/inthe/IdeaProjects/Vane/docs/adr/0001-task-runner-run-session-model.md:21)，21–88关系，102–106旧用量，110–129旧锁/表，144–148旧验证。 |
| V3 | [ADR-0002](C:/Users/inthe/IdeaProjects/Vane/docs/adr/0002-driver-protocol-probe-findings.md:9)，9–36 OKF，44–61探针边界，63–143真实协议/用量，183–200证据限制。 |
| C1 | [OKF 当前解析入口](C:/Users/inthe/IdeaProjects/Vane/packages/knowledge-factory/src/okf/index.ts:30)，30–47；[旧 console schema](C:/Users/inthe/IdeaProjects/Vane/packages/knowledge-factory/src/okf/console.ts:9)，9–21,44–68。 |
| C2 | [锚点实现](C:/Users/inthe/IdeaProjects/Vane/packages/knowledge-factory/src/freshness/anchors.ts:68)，68–89；[freshness 合成](C:/Users/inthe/IdeaProjects/Vane/packages/knowledge-factory/src/freshness/index.ts:43)，43–64。 |
| C3 | [知识缓存 schema](C:/Users/inthe/IdeaProjects/Vane/packages/knowledge-factory/src/store/schema.ts:3)，3–37；[检索](C:/Users/inthe/IdeaProjects/Vane/packages/knowledge-factory/src/search/index.ts:63)，63–75。 |
| C4 | [Agent Doctor](C:/Users/inthe/IdeaProjects/Vane/packages/agent-gateway/src/doctor/doctor.ts:52)，52–59,82–96。 |
| C5 | [驱动契约](C:/Users/inthe/IdeaProjects/Vane/packages/agent-gateway/src/driver/contracts.ts:2)，2–7,28–46,69–80；[Codex](C:/Users/inthe/IdeaProjects/Vane/packages/agent-gateway/src/drivers/codex/index.ts:13)，13–27；[ACP](C:/Users/inthe/IdeaProjects/Vane/packages/agent-gateway/src/drivers/acp/index.ts:66)，66–80。 |
| C6 | [上下文守卫](C:/Users/inthe/IdeaProjects/Vane/packages/orchestrator/src/session/context-guard.ts:3)，3–16；[Session 管理](C:/Users/inthe/IdeaProjects/Vane/packages/orchestrator/src/session/session-manager.ts:85)，85–86,152–168。 |
| C7 | [运行账本](C:/Users/inthe/IdeaProjects/Vane/packages/orchestrator/src/store/runtime-store.ts:18)，18–46，原8表及WAL+FULL。 |
| C8 | 未合入 `7093a1c...`：`git show 7093a1c:packages/orchestrator/src/engine/types.ts` :6；`task-engine.ts` :46–52；`snapshot.ts` :47–71,90–122。路径在主树不存在，须按该提交读取。 |
| C9 | [workbench-ui 当前入口](C:/Users/inthe/IdeaProjects/Vane/packages/workbench-ui/src/index.ts:1)，仅 PACKAGE_NAME。 |
| E1 | [OKF 官方固定版本 SPEC](https://github.com/open-knowledge-format/open-knowledge-format/blob/dfef2d1572aba0f9a1b7d305f6cf02836b62cce1/SPEC.md#L151)，151–168类型/扩展，377–385路径解析与大小写。 |

复查关键命令（均只读）：

```powershell
git -C C:/Users/inthe/IdeaProjects/Vane rev-parse HEAD
git -C C:/Users/inthe/IdeaProjects/Vane status --short
git -C C:/Users/inthe/IdeaProjects/Vane worktree list --porcelain
git -C C:/Users/inthe/IdeaProjects/Vane show 7093a1c:packages/orchestrator/src/engine/types.ts
git -c safe.directory=C:/Users/inthe/IdeaProjects/Notes-sur-l-IA -C C:/Users/inthe/IdeaProjects/Notes-sur-l-IA status --short
git -c safe.directory=C:/Users/inthe/IdeaProjects/Notes-sur-l-IA -C C:/Users/inthe/IdeaProjects/Notes-sur-l-IA log -12 --format='%H %ad %s' --date=iso -- Projects/Agent-console
git -c safe.directory=C:/Users/inthe/IdeaProjects/Notes-sur-l-IA -C C:/Users/inthe/IdeaProjects/Notes-sur-l-IA show 152314a -- Projects/Agent-console/产品架构与首版工程规范.md
gh repo view --json nameWithOwner,url
gh issue list --repo zardonc/Vane --state all --limit 100 --json number,title,body,url,comments,updatedAt,state,closedAt
gh issue view 11 --repo zardonc/Vane --json number,blockedBy
gh api -H 'Accept: application/vnd.github.raw+json' 'repos/open-knowledge-format/open-knowledge-format/contents/SPEC.md?ref=dfef2d1572aba0f9a1b7d305f6cf02836b62cce1'
```

## 8. 执行路径、阻碍与限制

默认 `exec_command` 多次因 `codex-windows-sandbox-setup.exe` 路径不存在而报 `orchestrator_helper_launch_failed`/OS error 3；显式 cwd 仍失败。随后使用可用的 Node REPL 读取文件和只读 `git`；设计仓库 ownership 检查用单次 `git -c safe.directory=<指定设计仓库>` 处理，没有修改全局配置。沙箱用户 `gh` 无既有认证，授权的只读 host `exec_command` 成功完成 `gh repo view`、Issues/依赖及官方规范读取。以上均是环境/身份差异，**不是自动审批拒绝**，也没有更改用户认证。

没有留下资料读取阻碍。剩余阻碍是第6节的设计确认和未来的实际平台/价值验收；本次静态研究不能证明 Worktree/OS 锁/Job/掉电恢复、macOS、当前模型缓存或 T02/H4b 已达标。读取一次公开 Git 文档的 web 工具没有返回可用内容；本文外部标准结论仅使用已成功读取的固定 SHA 官方 OKF，工作区安全要求引用用户当前权威文档，不把该网络尝试当验证证据。
