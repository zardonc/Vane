# Vane 前端选型调研：Electron、GPUI 与 GPUI Kit

项目适用日期：**2026-12-25**。本次在线核查跨至 **2026-12-26 UTC**，主要外部源码按 `2026-12-25T23:59:59Z` 截止固定；不将次日主分支更新混入适用日结论。本文是调研建议，不修改已确认规格、ADR、实现或阶段授权。

## 1. 明确建议

**现阶段主线继续采用 Electron + React/TypeScript + 单写者 TypeScript 守护进程；将 GPUI + gpui-kit 作为有条件的资源优化候选，先完成同功能验证，再决定是否替换桌面前端。** 不建议直接采用裸 GPUI，不建议为追求“全 Rust”同时重写知识工厂和 Agent 网关，也不建议把 GPUI 内的大型常驻 WebView 当作默认折中方案。

这是基于需求适配和可验证性的工程判断，**不是 Electron 内存更低的结论**：

1. 你的权威规格要求复用编辑器、布局、图谱和 Diff，包含 Markdown 无损编辑、审批、HTML/SVG 产物预览、图谱交互及未来插件。Electron 能直接承接已选的 Web 组件；GPUI Kit 已覆盖很多原生组件，但仍有不同程度的替换、桥接和验收工作。[L1][S1][S4–S8]
2. 当前原生方案最可信的资源优势是**可以移除桌面 UI 的浏览器运行时**。应用仍需计算守护进程、MCP 代理、文本缓冲、索引和可选预览引擎；没有找到适用于 Vane 的公平内存/CPU 对照，不能从“Rust + GPU”推出净节省量。[S1][S10–S13][S16]
3. 用户已明确第一阶段代码可弃用；当前 Electron 壳和 UI 也确为占位。因此**旧代码沉没成本不构成保留理由**。真正代价是重新实现需求映射、变更打包路径、完成平台测试，并可能长期维护两套 UI。[L3]
4. 若同功能原型证明 GPUI Kit 能显著改善目标机器上的内存压力，同时满足编辑、预览、图谱、中文输入和后台通知要求，则应趁早迁移；届时首选 **Rust GPUI Kit UI + 一个 TS 守护进程**，而非先重写全部系统。第 8 节列出转换决策所需的证据。

**适合迁移的产品形态**：以原生任务卡、检索、接续卡、Markdown 和只读 Diff 为主，图谱交互可在合理成本内完成，Web 内容只偶尔按需打开，长期常驻且资源预算紧张。

**更适合保留 Electron 的产品形态**：复杂 Web 图谱与 HTML 产物是日常核心界面，希望直接使用 React 组件与 Web 插件，近期更重视验证多 Agent 工作流和保持单人维护效率。按当前全部需求，这一形态更接近既有设计。以上均为条件判断，不是已测得的产品收益。

## 2. 项目理解、现状和需求优先级

### 2.1 已确认设计

已阅读指定目录的 README、权威规格、验收矩阵、术语表和决策台账；对 `01`～`08` 的需求、组件、参考项目、阶段和数据流历史段进行了关联核对。历史文件明确让位于最终规格，不能把早期建议重新当作现行要求。例如“3 套默认模板”“不内置任何编辑器”“首版 Rust/WASM”“早期不托管 Agent”均不能覆盖后续收敛决策。[L1][L2]

| 维度 | 当前已确认设计 | 对本次选型的约束 |
| --- | --- | --- |
| 定位 | 面向经常同时推进 2～3 个任务的技术用户；集中管理知识、阻塞、执行接续；自用和求职展示为 P0，自用优先 | 关注低干扰常驻与多 Agent 并用；不靠重写 IDE 获得差异化 |
| 产品原则 | ZeroLLM/BYO-Agent；优先复用成熟开源模块；知识、执行与 UI 投影分离 | UI 框架不需要承担模型推理；组件生态与内核解耦都重要 |
| 执行模型 | Role、Runner/Session、Task、Run、Step/Runbook、Artifact/Handoff；首版提案—审校流程和 Librarian | 模型、写域和接续语义属于守护进程，不能搬入某个 UI 组件独占 |
| Phase 1A-0 | 守护进程同源提供极简 Web UI；派单、任务/接续卡、审批/Diff、检索、Context Pill；Codex 原生、ACP、ReplayDriver | 本阶段尚不依赖 Electron；不能将其误称已完成的 Electron 产品 |
| Phase 1A | Electron 薄壳；托盘、OS 通知、原生文件框、PATH、守护监督、兜底与 GPU 故障受控重启 | 采用 GPUI 后必须提供相应应用能力，而非仅能画窗口 |
| UI 选型 | React/TS；dockview-react；CodeMirror 6 + merge；React Flow；Mermaid；1 套默认布局 + 另存 | 是“已选方案”，不是全部已集成；原生替代必须逐项验证 |
| 后端/存储 | 唯一 Node/TS 写者；HTTP + WS/SSE；纯 TS 薄 CLI/MCP；better-sqlite3；OKF Markdown + FTS5；缓存 NORMAL、账本 FULL | GUI 更换不必更换数据和协议；不得让两个前端各写一套数据库 |
| 后续 | 1B 外部 MCP 写租约/只读 Cron；1.5 数据驱动优化；2 Worktree/代码探针/符号图谱；3 插件、多模板、手机遥控、可选图库 | UI 扩展、浏览器入口和原生插件成熟度必须单独考虑 |
| 排除 | 重型长聊天、交互式编码/多文件精审、HWND 吞并、自由白板、内置向量 RAG、自研三方 Git 合并 GUI等 | 不以完整 IDE、全功能 PTY 终端或第三方窗口嵌入作为首版必需项 |

依据：规格 §1～§6、验收 C1～C8/T01～T14/P2-1/P2-2、决策台账。[L1][L2] 产品规范中“0.5～1.5s 冷启动”等预期值不是本次实测；历史文档的“节省 150～250MB”“开发快一倍”等表述也不作为本次证据。

### 2.2 当前已实现代码

检查时 Vane HEAD 为 `01023b3a3ff95ecd84abaa6b7b0eb9f486247f6637975c0bb2356a08969d3214`。初始工作区干净。

- `apps/desktop/src/index.ts` 只有 `APP_NAME` 常量，package.json 没有 Electron 依赖。
- `packages/workbench-ui/src/index.ts` 只有 `PACKAGE_NAME` 常量；package.json 已声明 React/React DOM 和 Vite，未见 dockview、CodeMirror、React Flow、Mermaid 的集成代码或依赖。
- 知识工厂已有 OKF、发现、SQLite/检索、新鲜度、锚点、写批次源码；网关已有 Replay/Doctor/Codex/ACP 驱动相关源码；编排器已有运行账本和 Runner/Session 模块。它们与 UI 选型可以分开处理。
- 仓库有 P1-04/P1-07 等历史测试回执，但本文只核查源码与回执，没有重跑测试，不将回执描述为当前整机或前端验收。

所以本次准确的问题是：**在桌面 UI 大量实现之前，是否调整已选路线**。用户允许弃用初期实现，仍不代表应该丢弃已有协议契约、数据语义或有效验收证据。[L3]

## 3. 对 GPUI 和 gpui-kit 的事实核查

### 3.1 名称、版本和成熟度

用户给出的 `longbridge/gpui-kit` 可访问，确为当前仓库名称；旧 `longbridge/gpui-component` 指向同一仓库。当前 Kit 是入口 crate，下有 `gpui-base`（行为/状态基础）和 `gpui-component`（样式组件），可另加 `gpui-shell`（JS 扩展宿主）。不能把这些层混称为“GPUI 自带组件”。[S1][S2]

- Kit 源码快照：`3f6890d576e66bb58e0d15294c7213e71d253a61`。截至适用日可见 v1.1.0 release，发布于 **2026-12-21**；workspace 为 1.1.0，固定 GPUI 家族 **0.3.0**，另有可选 GPUI Fast。[S1][S2]
- GPUI 官方源码快照：`9b5c8f975d1888f4d4c343af726f7a463d027bba`。官方明确 pre-1.0、可能破坏 API、不保证 MSRV；有生产产品采用不等于 API 长期稳定。[S3]
- Kit 宣称被 Longbridge Pro 使用，具有 75+ 组件、编辑器、Dock、列表、Markdown、AccessKit、测试工具。这是第一方覆盖和使用声明，**不是 Vane 的平台/性能验收**。[S1]
- Shell 当前依然有 M0/非稳定接口限定；WebView 明确 experimental；WASM 文档明确 showcase-only。不能以 Kit 的 1.x 版本给这些子系统全部背书。[S10][S14][S15]

以上版本指已读取的 workspace/依赖或可见 release；没有下载、构建所有发布制品，也没有证明最新源码全部已包含于 v1.1.0 二进制。

### 3.2 三种主方案与两个混合方案

| 方案 | 资源影响：证据与推断 | 开发/维护代价 | 适用判断 |
| --- | --- | --- | --- |
| **Electron + React/TS** | **事实**：Chromium 多进程 + Node，窗口/Web embed 可有独立 renderer。**推断**：较重 UI 固定基线，但空闲 CPU/总内存由实际界面和调度决定 | 直接用已选 Web 模块；同 TS 类型与工具链；需维护 Electron/Chromium 更新和原生模块打包 | **当前主线首选**：全面需求复用最直接 |
| **裸 GPUI** | **事实**：Rust 原生绘制，可不加载浏览器 UI。**推断**：可能降低 GUI 基线；无法定量证明总应用更低 | 自己组合样式、编辑、布局、图谱、平台集成；API 仍 pre-1.0 | 不符合当前“尽量复用”的投入分配；仅在 Kit 确实妨碍必要设计时考虑 |
| **GPUI + gpui-kit** | **事实**：原生组件可不引入 Shell/WebView。**推断**：具备降低 UI 基线的最佳原生候选条件；Kit 功能、字体、缓冲仍有成本 | 可复用 Dock/Editor/Diff/TextView/列表；Web 图谱与部分预览需替换；Rust/TS 双工具链 | **值得验证的迁移候选**；选它比裸 GPUI 合理 |
| **GPUI Kit + gpui-shell** | **事实**：增加 QuickJS-JIT 等运行时；默认 features 包含 WebView，并联动 Fast。不是 Node/DOM | 可用脚本定义原生 Tab/面板，但需新 API和权限契约；生态仍早期 | 为插件需求有选择地引入；不为“继续写 JS”默认选它 |
| **GPUI Kit + React WebView** | **事实**：引入 WebView2/WKWebView/WebKitGTK；Windows 遮挡、Linux Wayland 限制明确。**推断**：部分或全部浏览器开销回来 | TS Web 模块可保留，另加 native/Web 两套布局、焦点、通信、生命周期和安全验收 | 适合少量按需隔离页面；不作为保证低内存的默认架构 |

依据：[S1–S3][S10–S12][S16]。表中“推断”未附估计 MB/CPU 百分比，刻意不把进程数或语言转换为未经测量的收益。

## 4. 内存与 CPU：可支持的结论与测量方法

### 4.1 先界定“应用自身”

```text
Vane 自身 = 桌面 GUI 全部进程
          + 唯一守护进程
          + 所有 Vane CLI/MCP 代理
          + 按需 WebView/渲染辅助进程
          + 内存中的索引、缓冲和图投影

同机总负载 = Vane 自身 + 外部 Agent + Agent 启动的 MCP/工具/构建任务
```

索引/缓冲属于相应进程内存，实际汇总时**不要再额外加一次**。第三方 Agent 和其工具单列；Vane 自己创建的 MCP 代理仍算 Vane 自身。需要同时报告“应用自身”和“同机总负载”，才能看出换 UI 是否改善可用并发数。[L1][S16][S18]

**重要推断**：用一个 TS 守护进程集中网关、SQLite、监听和调度，避免每个面板重复加载全部知识库，比单纯换绘制框架更直接地影响资源上界。若多个 Agent 各启动一个 TS MCP 代理，也可能出现多份 JS 运行时；“薄代理零原生依赖”并不表示“零内存”。实际数量必须通过进程归属记录核实，不能默认每个任务都新建一个 Node。[L1]

### 4.2 证据能说明到哪一步

| 判断 | 证据级别 | 可采用结论 |
| --- | --- | --- |
| Electron 有浏览器/多进程固定设施；纯原生 GPUI UI 可省去该设施 | 官方架构事实 + 比较推断 | 原生方案有降低 **GUI 基线** 的合理机会 |
| GPUI/Kit 的原生列表、文本、Dock 能复用 | 源码/官方文档 | 不必从零造整个工作台；虚拟化有现成基础 |
| GPUI 一定让 Vane 少用几百 MB、CPU 降某百分比 | **未证实** | 本报告不给这种数字 |
| 120 FPS 证明更低 CPU/功耗，或证明空闲一直 120 次刷新 | **不成立的外推** | FPS 是响应/呈现指标，与 CPU 时间、GPU 功耗和空闲 cadence 分开测 |
| Kit 列表虚拟化使所有数据内存恒定 | **不成立的外推** | 可见元素可减少；原始日志、行大小元数据、缓冲和索引仍可能增长 |
| Kit FPS HUD 的 MEM 可以跨平台、跨应用直接比较 | **不成立** | macOS phys_footprint、Windows private commit、Linux RssAnon 的口径不同，且 HUD 只看其自身进程 |
| Zed 比 VS Code 轻，因此 Vane 的 GPUI 方案一定比 Electron轻 | **未控制变量** | 两个成品的扩展、语言服务、索引和后台任务不同；不能推导框架因果收益 |

依据：[S3][S9][S11][S13][S16–S18]。

找到的 GPUI realistic_ui/dashboard、Kit text/table、Shell snapshot/repaint 基准主要用于其内部版本回归，**没有共同的 Vane 功能、硬件、负载与计数口径**。Kit 官方比较页也明确没有跨框架统一 FPS 证据。[S11][S13]

此外，Kit 同一提交中的 `website/shell/engine.md` 仍保留旧 rquickjs/无 JIT 叙述与历史内存/延迟；当前 Cargo 和实现已使用 QuickJS-JIT，hosting 文档明确部分数据早于切换。**这些旧数字不能当作当前 Shell 的占用，更不能拿来与 Electron相减**。[S12] 本次没有重测。

### 4.3 每个方案都应采用的资源控制

以下为工程建议，非已实现状态或实测结果：

- 把 `agent-session` 保持在设计要求的“状态 + 流式尾行 + 转向 + 外链”；内存只留有上界的尾部，历史按需读盘，不加载整个长会话。
- 对 2～3 路流式更新批量合并、只刷新可见区域；控制日志解析和 Markdown 重解析，不把每个 token 都触发全工作台重布局。
- 托盘状态停止不必要的可视动画/图谱布局；守护进程继续维护任务和通知。关闭窗口是否释放 GUI 还是隐藏保留，需要实测后选择，并保持通知点击恢复体验。
- 编辑器/预览/代码语法按需加载；关闭面板时释放 buffer、订阅、纹理及 WebView，而非只设置不可见。
- 后端保留增量索引、防抖、分页、有预算图查询；避免启动时建立完整的第二份图谱内存模型。T07 的“5,000 篇约 100MB”是检索/增量验收语料，不是应该驻留于 UI 的数据量。
- 把索引/布局等耗时任务移出 UI 线程；限制和取消过时工作。Electron 的官方性能指南支持按需分配、避免阻塞 main/renderer 等方向；同样的目标也适用于原生界面。[S17]

### 4.4 能作出迁移决定的公平实验

**本次只提出实验，不构建原型、不启动模型、不消耗 Agent 配额。** 使用同一 TS 守护进程、同一数据库与同一 ReplayDriver 事件流比较以下三套：A Electron/React；B GPUI Kit 纯原生；C GPUI Kit + 实际所需 WebView。裸 GPUI 不是优先实验对象。

| 场景 | 固定条件 | 观察指标 |
| --- | --- | --- |
| 无任务空闲、窗口可见/后台/托盘 | 同字体、DPI、窗口、显示刷新率；分别稳定采样 | 全应用内存、CPU 时间、后台 wakeups、通知正确性 |
| 2/3 个并行会话 | 相同输出字节率、总事件数、权限事件、缓存尾部长度 | GUI/守护/代理各自开销；事件到展示 p95；是否堆积 |
| 编辑 + Markdown + 审批 Diff | 相同文档、编辑动作、YAML/CRLF/中文、未保存外部修改 | 内存峰值、输入延迟、撤销/选择/保存正确性 |
| 图谱操作 | 相同节点/边、布局策略、可见范围、拖拽/连线行为 | CPU/GPU 时间、交互延迟、节点到源码映射 |
| HTML/SVG 预览 | 相同可信/恶意 fixtures；同安全边界 | 额外进程/内存，overlay/焦点/安全是否通过 |
| 反复打开关闭面板 | 相同次数，观察关闭后稳定段 | 释放是否回落，是否有持续增长 |
| 多 Agent 真实自用补充 | 版本/模型/任务记录，先通过 Replay 可控实验 | 同机资源压力和真实体验；与框架可控实验分开报告 |

建议每种 Release 构建固定完整 SHA、features、依赖、OS/GPU/逻辑核数；关闭 devtools/调试 HUD，冷启动与预热分开，交换运行顺序并至少重复 3 次；稳定场景采样数分钟，汇总中位数、p95和峰值。节点数和文档大小取真实自用样本再加压力档，不把自选压力档写成已确认产品要求。

Windows 同时记录 **Private Bytes（私有提交量）** 和 **Private Working Set（私有驻留）**，另列 Working Set 与 GPU 内存；总 Working Set 含共享页，不能把简单求和说成独占物理 RAM。Linux 若使用 PSS，也必须注明它与 Windows private commit 不同。CPU 主指标用各归属进程累计 CPU 秒的差值，并统一归一化：

```text
单核当量 = 所有 Vane 进程的 ΔCPU秒 / Δ墙钟秒
全机CPU百分比 = 单核当量 / 逻辑核数 × 100%
```

Electron 的 `app.getAppMetrics()` 可补充应用进程统计；独立 daemon、代理和 WebView 仍需 OS 层归属清单。`idleWakeupsPerSecond` 在 Windows 固定返回 0，不能拿它证明没有唤醒。Kit 自带 HUD 的 MEM 不作为本实验统一计量器。[S18]

**建议决策门槛，非实测数据**：先按目标机器与可接受并发确定预算；若需要一个起点，可要求 B 在相同常用场景中的 Vane 自身私有提交量降低至少 30%，且私有驻留明显下降、托盘/空闲 CPU 不恶化、p95 输入/审批延迟不退化。30% 是建议的工程门槛，不是预测值；如果 C 才能满足需求，则必须用 C 的总数判断，不能采用 B 的漂亮结果。超过预算且 native 能解除现实内存压力，才足以承担长期迁移成本。

## 5. 功能逐项适配

表内“可实现”不代表组件已替应用完成业务；“缺现成证据”限定本次所读公开组件和源码，不是断言技术上不可能。成本为相对工程判断，无未经验证的人天估计。[L1][L2]

| 需求及阶段/验收映射 | Electron + 已选 Web 模块 | 裸 GPUI | GPUI + gpui-kit | 限制、解决方式及代价 |
| --- | --- | --- | --- | --- |
| 1A-0 极简 **Web** 验证入口、T02/T05 | 可直接沿用 React 和同源守护服务 | Native UI不等于 Web UI | 可另做 native；WASM 有展示入口但未验证完整产品 | 保留极简 Web 页并共享 API；或明确修改 1A-0 验证设计。前者带来两种 UI 的维护，不能用 showcase 替代验收 [S14] |
| 派单、5s撤销、任务状态/阻塞、T08/T12 | React 表单/列表 | 基础元素可实现 | 表单、列表、按钮等可复用 | 倒计时与最终状态归 daemon；UI 两端都按回执更新，不能各自判定派单 [S1][L1] |
| Handoff、Runner/Session占比与轮换、T03/ADR-0001 | 标准视图 | 可实现 | 文本/徽章/列表可复用 | 是协议数据投影；不需要全功能聊天/PTY。清理订阅、分页历史 [S1][S9] |
| 权限/验收收件箱、拒绝理由、C4/T04 | 表单+服务调用 | 可实现 | 现成基础控件 | 幂等审批、旧身份拦截和重连由后端；中文输入及焦点/热键需验证 [L1][S19] |
| Context Pill、Pin/Mute、可导出回执 | React视图 | 可实现 | 基础组件可复用 | 选定知识/字节预算与冻结回执继续由知识工厂/编排器负责 [L1] |
| Agent Doctor | React表格/诊断 | 可实现 | Table/List等可复用 | 命令路径/版本/能力探测在 daemon，原生UI不改善协议兼容本身 [L1][S1] |
| 内置无损 Markdown/YAML编辑、T11 | CM6文本 buffer，最接近原设计 | 需自己接编辑能力 | 有 Editor/EditorState、undo/redo、搜索、语法、装饰接口 | 可复用原生编辑器，不必抽 Zed；但未知字段、缩进/注释、CRLF、未知语法、外改未保存保护需应用验证。属性面板不能整份重序列化文件 [S4][S21] |
| Librarian影子提案并排 Diff、C3/T11 | `@codemirror/merge` | 需组件或自绘 | 原生 Diff支持 split/unified和虚拟化 | Diff只读，输入为应用提供的patch，**不替应用计算差异/落盘**；审批可在旁边处理。若要求可编辑的逐段merge，需补Editor/应用逻辑，不能称CM merge完全等价 [S5][S21] |
| Markdown阅读、链接/代码/流式尾行 | Web渲染成熟模块可复用 | 需渲染模块 | 原生 TextView与插件接口 | 简单HTML不等于浏览器；项目语法、源码锚点、图片资源和选择要适配 [S6] |
| 默认工作台、拖拽Tab/分栏/另存布局、T11 | Dockview支持序列化/拖拽等 | 自行组合布局和恢复 | Dock支持嵌套split、Tab和序列化 | 可替换行为，不能直接读Dockview schema；默认回退、版本迁移、面板工厂由应用做 [S7][S22] |
| 知识/任务拓扑图、节点选择/依赖变更 | React Flow最直接 | canvas/path/输入基础可开发 | 有绘制基础与charts；未发现React Flow等价通用图编辑器 | 布局、pan/zoom、端口连线、命中、虚拟化、键盘与可访问性、语义回写要开发；可复用TS布局结果，但那只解决布局，不解决交互。成本较高 [S8][S20] |
| Mermaid流程/时序/架构图 | 直接用Mermaid | 可借助外部输出SVG | 可通过TS daemon产SVG再原生显示 | **Mermaid 13无需DOM**，2026-12-16有正式release；不能泛称必须WebView。需要验证GPUI SVG特性、字体、主题、链接和节点命中；HTML-label/interactions插件仍可能有浏览器需求。静态SVG不等于可编辑语义图 [S23] |
| HTML/SVG产物预览、CSP/sandbox、T11 | 同原设计sandbox iframe，仍须测试 | 原生HTML子集不等价任意产物 | TextView适合文档；完整Web行为需WebView | 原生限制脚本可减少攻击面，但并不直接满足现有iframe规格。若复用WebView，需保护token/bridge、导航/外部资源并验证平台限制；不能用外部打开悄悄删掉内置预览 [S6][S10] |
| 托盘、OS通知与点击定位、T04 | Electron提供原生API，应用实现交互 | OS/库桥接 | Kit不自动包办应用服务 | 可用独立平台模块，需Windows通知身份、托盘恢复等验收。非GPUI画窗口即完成 [S16][S19] |
| PATH继承、文件框、打开外部编辑器 | Electron OS/Node入口 | Rust/OS模块 | 同左的独立平台模块 | 对实际CLI/launcher和URI协议验收；外部VS Code/Obsidian可以保持文件级共生，非依赖单一编辑器 [L1][S19] |
| 守护监督、退避、兜底、退出标记、C7/C8 | 原设计已安排 | Rust宿主可实现 | Kit只提供UI基础 | TS daemon可保留；重新实现进程归属、supervisor、恢复与关闭策略，UI不得另持SQLite写权 [L1] |
| 无系统Node环境、`<App>.exe --mcp`、C8 | 设计使用Electron runAsNode | 失去原打包机制 | 同左；不是组件自动解决 | 单独打包Node runtime/daemon + Rust launcher/MCP proxy，或保留TS代理。ABI、升级与无窗口进程树须重验；不是仅替换renderer [L1][L3] |
| GPU故障降级、C8 | Electron有相关API但必须先于ready受控重启 | 依赖平台图形能力 | 同裸GPUI；可选Fast增加路线 | Windows同等软件降级尚无确定证据；原生D3D路径不保证规避RTSS/驱动注入。需实际目标机/VM，不能承诺“彻底无白屏” [S19] |
| OKF/检索/锚点/增量、C1/C6/T01/T07 | 后端实现，与UI分离 | 可继续调TS服务 | 可继续调TS服务 | 框架不决定FTS召回和写语义；保持knowledge-factory纯TS独立，不要为UI选型改数据库/索引 [L1][L3] |
| 写域/快照/恢复/重试、C2/C3/C4/T06/T09/T10 | daemon/Git/driver | 同后端可保留 | 同后端可保留 | UI需展示恢复、冲突和待确认，不必自研三方合并GUI；新协议桥必须保留ExecutionIdentity [L1][L2] |
| external_mcp写租约、只读Cron，C5/T13/T14/1B | daemon/代理功能 | 不受GUI直接限制 | 不受GUI直接限制 | 心跳/休眠/时区是服务契约；换UI不能提升外部宿主上报能力 [L1][L2] |
| Worktree/Lanes/CodeProbe、Phase2/P2-2 | 后端插件+Web投影 | 服务层可保留 | 服务层可保留 | 子进程/文件隔离仍独立；不能以“Rust线程安全”替代写域/Git隔离 [L1][L2] |
| 符号级交互代码图谱、Phase2/P2-1 | React Flow与代码位置模块可复用 | 应用开发量大 | Kit没有已证实完整组件 | 中间图可来自现有探针；版本/锚点/stale、视觉命中与交互仍需适配。是原生路线主要后期成本 [S8][S20][L2] |
| 自定义插件Tab/Staging、Phase3 | React插件/面板体系易与现有栈衔接 | 需设计自己的声明/扩展契约 | Shell可探索JS原生面板，接口仍早期 | JS API不是DOM/Node兼容层；native Rust插件无稳定Rust ABI可依赖，优先声明式或进程协议 [S12][S15] |
| 手机遥控/浏览器入口、Phase3 | React可共享或裁剪布局；服务安全需新设计 | Native view不能直接运行于手机浏览器 | WASM可运行示例但showcase-only | 不能断言完全无Web支持；完整产品仍需字体/输入/Canvas可访问性/部署验证，或维护简化Web控制页 [S14] |
| 全功能终端、自由白板、HWND吞并 | 本次不作为必需 | 本次不作为必需 | 无Kit完整terminal/PTY证据 | 将来若新增TUI/ConPTY等需求，再独立选VT/PTY组件并评估；终端图标或Zed成品不证明Kit有该能力 [L1][S20] |

### 平台补充

GPUI 支持 Windows/macOS/Linux，已有 Windows IME、macOS IME、Wayland text-input-v3、X11 XIM、AccessKit 接入与测试源码，**不应再概括为“GPUI 没有中文输入/可访问性”**。但 Vane 自定义控件、图谱和所用输入法的实际体验仍未验证。[S19]

GPUI 核心可运行 Wayland，**gpui-webview 的 native Wayland 路径不支持**；需 X11/XWayland。Windows WebView2 child 覆盖原生 popover/dialog/menu/tooltip，当前文档建议在需要重叠时另窗等处理；这直接影响可拖拽工作台。Linux/macOS 在选定 Fast/特征下有部分composition能力，不能外推为所有平台无差异。[S10]

## 6. 现有开源项目/组件复用与扩展能力

### 6.1 复用应分成数据、算法、UI、应用四层

| 可复用对象 | Electron路线 | GPUI Kit路线 | 关键边界 |
| --- | --- | --- | --- |
| CodeMirror 6 / merge | 直接复用浏览器编辑/merge UI；需业务读写/冲突保护 | 不能直接运行其DOM view；可放WebView，或改用Kit Editor/Diff | 原生替代不是原API兼容；CM GitHub README已指向新官方forge，维护判断不能只看旧镜像 [S4][S5][S21] |
| React Flow / Dockview | 直接复用现有React/CSS组件 | Flow需自研/桥接；Dock可用Kit替代 | 布局JSON、自定义React节点和事件不能原封不动移到Kit。Dockview普通包MIT，enterprise是独立商业许可，不混用 [S7][S8][S22] |
| Mermaid 13 | 直接库调用；也可后台生成输出 | TS daemon生成SVG或模型后原生呈现 | 复用解析/布局而非重写Mermaid；需要验证渲染/交互插件及SVG兼容 [S23] |
| Zed editor/terminal | 不建议为了编辑器嵌整套Zed | 同GPUI不等于可直接抽取 | 当前固定editor/terminal为GPL-3.0-or-later，且大量依赖内部project/workspace/theme等crate；GPUI自身Apache与它不同。不是低成本宽松组件 [S24] |
| VS Code/Obsidian等外部编辑器 | 文件互通、URI/薄伴生插件 | 同样可用文件/服务协议互通 | 可降低集成成本，但不能以外部编辑代替用户已要求的独立内置编辑器；许可也不因“外部开源项目”一并转移 |
| 已有TS知识/调度/协议逻辑 | 同语言复用 | 单一daemon仍可复用 | UI语言不迫使重写官方协议SDK、FTS和持久化；跨语言接口需固定schema/版本 [L1][L3] |
| 代码探针、Git与工具CLI | 后端调用/数据投影 | 后端调用/数据投影 | 可复用源码位置与图数据；框架不提供实际代码理解或多Agent安全 [L1][L2] |

GPUI 和 Kit 软件源码的 Apache-2.0 与项目宽松复用方向相符。Zed 当前 GPL 并不等同文档明确排除的 AGPL，也不能因此简单称为“绝对禁止”；但它不能直接视作可改以 MIT/Apache 发布的独立组件。该结论只记录固定源码的许可与耦合，本报告不替具体发行方式作法律裁定。[S3][S24]

**相对成本判断**：Kit 自带 Editor/Diff 的集成成本明显更可控于抽取 Zed 编辑器；在复杂语义图谱上，直接使用 React Flow 比从 canvas/path构建完整交互更可控。这是由组件责任范围推导的工程判断，没有实际抽取实验或人天估算。[S4][S5][S8][S20][S24]

### 6.2 后续扩展的实际限制

- **多模型/接续/知识工厂**：三种UI均可共享独立服务，主要扩展压力在driver、运行账本与契约，GUI不是限制点。原生不应拥有第二份真实状态。[L1]
- **编程插件**：Worktree、探针与版本绑定可以保持现有服务逻辑；可视化代码图谱和大量源码装饰让Web组件复用优势扩大。原生需持续投资图谱交互，而不是仅画一张静态图。[L2][S20]
- **插件**：Electron可复用React组件生态，但插件权限/生命周期仍由项目定义；GPUI Kit Shell提供脚本面板的方向，M0接口及缺完整宿主管理会增加维护风险。不要为了未来插件提前把全部UI运行于Shell。[S15]
- **远程/手机**：保留HTTP/WS服务使两种路线都能另建Web控制页；GPUI WASM已经存在，不能说“绝不支持Web”，但官方仍限定完整应用未验证，原生UI可复用到手机的比例不应预先承诺。不要默认为Phase3免费获得同一界面。[S14]
- **大型图索引/图库**：先测后引入符合现有Phase1.5原则。Rust/TS两边都可通过进程或绑定使用计算库，选GPU绘制框架不决定数据库是否适合。[L1]
- **长期维护**：Electron需跟进Chromium/Node与组件；GPUI需应对pre-1.0/API/工具链变化，Kit/Fast/Shell多个层的版本一致性也增加选项。单人项目不宜同时维护两种生产桌面UI和两种核心后端。[S2][S3][S12][S16]

**Tauri补充比较**：若真正目标是保留React生态、尝试降低打包和宿主成本，Tauri + 同一TS daemon也可作为单独候选。官方确认它仍是Rust core + WebView多进程，Windows用WebView2，且跨平台引擎不同；它不是纯原生UI，也不能自动解决已有白屏/RTSS问题或保证RAM降幅。本次不把它加入主线建议，避免让研究扩展为第二次全面框架迁移。[S25]

## 7. 多语言融合：可行，重点是少运行时和清晰契约

### 7.1 最可控的两条实现路线

**保留主线：Electron/React/TS UI + TS daemon；只在确有热点时增加Rust计算模块。** Node-API提供跨Node版本的稳定C API/ABI基础，也可选择WASM算法模块。这样保留Web组件与官方TS SDK，计算优化不迫使换整个UI；但算法转换、线程调度和复制开销必须测，不能把“Rust/WASM”当自动省内存。[S26]

**迁移候选：Rust GPUI Kit UI + 一个TS daemon + 可选Rust CLI/MCP proxy。** 这同时满足原生UI与TS组件/协议复用的需要：

```text
Rust GPUI Kit GUI ── HTTP/WS（版本化schema） ── 唯一TS daemon
                                                    ├─ knowledge-factory / SQLite
可选Rust CLI/MCP proxy ── 同一服务契约 ───────────────┤
                                                    └─ Agent drivers → 外部CLI
```

这是架构建议，不是已有可直接复用的daemon接口已经全部完成。较小Rust proxy可能减少多份TS代理运行时，代价是独立实现/验证MCP framing、流量上界、错误和退出行为；未测占用，不承诺具体节省。UI、CLI、代理都不能绕过daemon写SQLite。[L1][L3]

### 7.2 其他融合方式及成本

| 方式 | 可以解决什么 | 限制/代价 |
| --- | --- | --- |
| Rust + TS，HTTP/WS或stdio进程协议 | 原生UI、TS知识库/SDK、独立生命周期 | 多进程开销仍在；需schema版本、请求ID、订阅/重连、错误与取消；避免每个窗口新建daemon |
| Rust + gpui-shell JS | JS原生面板/插件，业务UI脚本化 | QuickJS-JIT不是Node/浏览器；纯JS算法可尝试移植，但TS须先编译，npm依赖须审计，现有React DOM/SDK不能默认运行 [S12][S15] |
| Rust + TS WebView | 复用CM/Flow/HTML | 恢复浏览器内存和平台依赖；native/Web焦点/叠层限制；bridge安全与页面生命周期成本 [S10] |
| TS + Rust Node-API | 保留UI，对已测得的CPU热点做原生计算 | 绑定和打包/平台制品；线程与数据复制；不应把SQLite写权分散给addon [S26] |
| TS + Rust/WASM | 复用确定性计算，可能兼顾浏览器 | WASM不能当通用OS/CLI替代；模块/线性内存/字符串转换仍有成本；Intl/UTF-8/锚点语义须保持 |
| Rust/TS + Python或Go工具进程 | 使用确有必要的分析、导入或工具库 | 再加运行时、部署和进程树；按需短任务或现有外部CLI更合适，不为“语言丰富”增加常驻服务 |
| 全Rust后端+原生UI | 可以探索减少Node并直接使用Rust库 | 重写TS SDK适配、FTS/分词/持久化/测试；改变knowledge-factory纯TS独立原则；性能收益未知，当前不建议 |

**建议最少语言组合为TS + Rust（若迁移）**；第三种语言只有在带来不可替代组件时加入。“多语言融合”可以满足需求，但它不能在无WebView情况下让DOM组件自动转成GPUI组件。

## 8. 迁移收益、代价、风险与下一步

### 8.1 真实收益与未证实收益分开

**有证据支撑的基础条件**：原生UI可免去浏览器绘制设施；Kit提供可复用编辑、Diff、布局、虚拟列表和Markdown；现有TS后端能通过服务边界保留；用户允许弃用初期代码。[S1–S7][L3]

**合理但未证实的预期**：常驻GUI内存基线可能下降，原生文本/列表交互可能改善，少量Rust代理可能减少多Agent的重复JS运行时。未知其幅度、是否抵过字体/缓冲/WebView、是否改善整机可用并发。

**需要付出的工作**：需求到新组件的适配；Lossless编辑/预览/图谱；托盘/通知/PATH/更新和打包；TS daemon与Rust UI的schema；Windows进程监督和无系统Node验证；新的UI测试；GPUI/Kit版本跟进。若保持Web验证入口，则还要界定两种UI共享哪些逻辑。[L1][S3][S10]

**主要风险**：为了复用不得不常驻WebView而抵消原生优势；图谱自研偏离项目原则；原生输入/可访问性/GPU故障处理不达自用底线；过早引入不稳定Shell；把旧或成品基准当Vane收益；误把Zed GPL组件当GPUI Apache组件；前端更换牵连不必要的后端重写。[S10–S15][S19][S24]

### 8.2 第一阶段可弃用情况下的合理顺序

1. **保住契约，允许更换实现。** 先列出需保持的Task/Run/Session、ExecutionIdentity、OKF、写域和C/T验收；不因换框架重新设计这些已经收敛的语义。[L1–L3]
2. **完成主线的最小真实闭环。** 1A-0仍用最小Web UI验证T02和多Agent提案/审批，不先投入精细桌面装饰。这里可以抛弃占位代码；继续保留“验证多Agent价值”这个阶段目标。[L1][L2]
3. **在桌面UI大量开发前做一个有边界的GPUI Kit验证。** 用同一daemon和ReplayDriver，至少含默认Dock、任务/接续卡、一个无损编辑器、Librarian并排Diff、真实需求的图谱操作、Markdown/Mermaid、代表性HTML/SVG预览；补Windows中文输入/通知/打包。只做hello world或性能HUD不能改变选型结论。
4. **按第4节测整体资源。** 如果纯原生不满足需求而要引入WebView，比较最终混合方案。必须同时显示GUI、daemon、proxies、preview与外部Agents的归属。
5. **只在通过功能门和资源门后改技术规格。** 原生路线需明确替换Electron runAsNode、1A桌面要求、T11预览方式、默认布局schema，以及“首版纯TS/no Rust”这一既有决策；保留knowledge-factory纯TS独立、单写者、手动初始化和Stage2/3范围。无需因为修改建议而重写ADR-0001的执行模型。

若验证未显示足以改变真实资源压力的收益，继续Electron并执行第4.3节的资源上界控制；不要长期维护两套生产桌面壳。若验证显示明显收益且功能过门，则迁移GPUI Kit是合理且应尽早执行的决定，初期代码可弃用减少切换阻力。

## 9. 证据与访问边界

- **已核实**：本地文档可以访问；Vane源码与计划可以访问；用户指定gpui-kit仓库可访问。主要结论来自官方仓库源码/文档和本地权威设计，非二手文章。
- **工具限制**：`web.run`搜索与打开在本次均空返回，无法提供搜索结果式引用；已用GitHub插件、Context7定位并回到官方固定源码核查。Dockview旧仓库重定向在插件返回不完整，用一次只读GitHub API查询确认canonical为`dockview/dockview`，随后通过插件读取其固定源码与许可。
- **不是能力缺失**：Mermaid旧代码路径、Dockview旧仓库/错误license文件路径等404均已追到新的真实路径，不据此判断库不支持。
- **未完成**：Vane各方案同功能整机基准；原生Editor/图谱/HTML/SVG集成原型；中文输入/屏幕阅读器/软件GPU验收；具体发布制品传递许可审计；新daemon接口的实装。本文不把这些当已通过。
- **仅研究交付**：新增本报告和一手来源笔记；没有迁移代码、删除初期实现、创建issue/PR或运行模型/性能测试。

## 10. 可复核资料

### 本地依据

- **[L1] 权威规格**：[产品架构与首版工程规范.md](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md:9)，重点§1/§3/§4/§5/§6；SHA-256 `36EF6B39CB7B3DAA7F9F3C74BDF897A9E74CA22E4873C3F2F73E08ACBC54A652`。
- **[L2] 验收和决策**：[多-Agent-协作与控制-首版验收场景.md](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/多-Agent-协作与控制-首版验收场景.md:37)，[06-讨论演变与未决事项.md](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/06-讨论演变与未决事项.md:11)，[目录README](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/README.md:7)，[术语表](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/GLOSSARY.md:1)。验收SHA-256 `BD29519A17D9D3913DEEEE8113E7687C9D3E287C9BE0CCEC0350F62E082FCF75`；台账SHA-256 `901014DE773691C37505B3F27E8AC4C54397370240DA301DF87C3FE6DEDB56C8`。
- **[L3] Vane现状**：[desktop占位](/C:/Users/inthe/IdeaProjects/Vane/apps/desktop/src/index.ts:1)，[UI占位](/C:/Users/inthe/IdeaProjects/Vane/packages/workbench-ui/src/index.ts:1)，[UI依赖](/C:/Users/inthe/IdeaProjects/Vane/packages/workbench-ui/package.json:1)，[阶段计划](/C:/Users/inthe/IdeaProjects/Vane/docs/plans/phase-1-plan.md:1)，[ADR-0001](/C:/Users/inthe/IdeaProjects/Vane/docs/adr/0001-task-runner-run-session-model.md:1)，[ADR-0002](/C:/Users/inthe/IdeaProjects/Vane/docs/adr/0002-driver-protocol-probe-findings.md:1)。历史证据：[P1-04](/C:/Users/inthe/IdeaProjects/Vane/packages/knowledge-factory/tests/P1-04-evidence.md:1)、[P1-07](/C:/Users/inthe/IdeaProjects/Vane/packages/orchestrator/tests/P1-07-evidence.md:1)。源码基线HEAD见§2.2。

### 官方外部依据

以下固定Git SHA指所读源码快照，不保证与当前已发布npm/crate制品全部一致；未固定来源明确标注为观察时默认分支。

- **[S1] GPUI Kit总览**：[README](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/README.md)、[v1.1.0 release](https://github.com/longbridge/gpui-kit/releases/tag/v1.1.0)。
- **[S2] Kit版本、架构与features**：[workspace](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/Cargo.toml)、[facade](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/kit/Cargo.toml)、[架构](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/docs/ARCHITECTURE.md)。
- **[S3] GPUI平台、pre-1.0和许可**：[官方README](https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/README.md)。
- **[S4] Kit Editor**：[功能与provider接口](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/component/editor.md)。
- **[S5] Kit Diff**：[输入、split/unified、只读与落盘边界](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/component/diff.md)。
- **[S6] Kit TextView**：[Markdown/简单HTML/流式/选择](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/component/text-view.md)、[HTML源码](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/base/src/text/format/html.rs)。
- **[S7] Kit Dock**：[拖拽和持久化](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/component/dock.md)。
- **[S8] React Flow**：[官方README](https://github.com/xyflow/xyflow/blob/main/README.md)、[React包README](https://github.com/xyflow/xyflow/blob/main/packages/react/README.md)，观察时main，用于组件责任范围而非版本排名。
- **[S9] VirtualList**：[实现及行尺寸存储](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/base/src/virtual_list.rs)。
- **[S10] WebView**：[平台和overlay限制](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/docs/webview.md)、[README](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/webview/README.md)。
- **[S11] Kit比较/基准限定**：[comparison](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/docs/comparison.md)、[text_scroll基准](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/base/benches/text_view_scroll.rs)。
- **[S12] Shell实际运行时与旧基准错位**：[Cargo](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/shell/Cargo.toml)、[JitRuntime实现](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/shell/src/engine/quickjs/mod.rs)、[旧engine数据](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/shell/engine.md)、[hosting限定](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/shell/hosting.md)、[Snapshot/失效说明](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/shell/performance.md)。
- **[S13] GPUI内部基准、HUD口径**：[realistic_ui](https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_platform/benches/realistic_ui.rs)、[Kit FPS README](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/fps/README.md)、[Windows PrivateUsage](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/fps/src/memory/windows.rs)。
- **[S14] WASM范围**：[showcase-only官方说明](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/docs/webassembly.md)。
- **[S15] Shell能力/成熟度**：[README](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/shell/README.md)、[DOM globals边界](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/shell/src/engine/quickjs/sandbox.rs)。
- **[S16] Electron架构**：[官方process-model](https://github.com/electron/electron/blob/54b8578b4db6f629df14f2ee884235863ef710c8/docs/tutorial/process-model.md)。
- **[S17] Electron性能建议**：[官方performance](https://github.com/electron/electron/blob/54b8578b4db6f629df14f2ee884235863ef710c8/docs/tutorial/performance.md)。
- **[S18] Electron资源计数**：[process metrics](https://github.com/electron/electron/blob/54b8578b4db6f629df14f2ee884235863ef710c8/docs/api/structures/process-metric.md)、[memory单位/含义](https://github.com/electron/electron/blob/54b8578b4db6f629df14f2ee884235863ef710c8/docs/api/structures/memory-info.md)、[CPU间隔/Windows wakeups](https://github.com/electron/electron/blob/54b8578b4db6f629df14f2ee884235863ef710c8/docs/api/structures/cpu-usage.md)、[app.getAppMetrics](https://github.com/electron/electron/blob/54b8578b4db6f629df14f2ee884235863ef710c8/docs/api/app.md)。
- **[S19] 平台、IME、AccessKit、GPU**：[Windows指南](https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/docs/src/platforms/windows.md)、[Windows IME测试](https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_platform_windows/src/window/tests/input.rs)、[AccessKit](https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/docs/src/app/accessibility.md)、[D3D device](https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_renderer_d3d11/src/directx_devices.rs)。其他IME/Linux/Mac固定来源见来源笔记G05–G13。
- **[S20] 自绘与组件公开范围**：[canvas/path示例](https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui/examples/painting.rs)、[Kit component modules](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/component/src/lib.rs)、[base modules](https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/base/src/lib.rs)。缺通用图谱/terminal的判断另基于完整recursive tree，非仅文件名搜索。
- **[S21] CodeMirror官方材料**：[merge README及MIT声明](https://github.com/codemirror/merge/blob/main/README.md)、[EditorView DOM接口](https://github.com/codemirror/view/blob/main/src/editorview.ts)、[dev镜像迁址提示](https://github.com/codemirror/dev/blob/main/README.md)。观察时main；新版forge未额外读取，未声称旧镜像反映全部最新维护活动。
- **[S22] Dockview**：[README](https://github.com/dockview/dockview/blob/4fc11e2f9bec09dedf95819a14b921a0a1dc92ea/README.md)、[普通/enterprise许可边界](https://github.com/dockview/dockview/blob/4fc11e2f9bec09dedf95819a14b921a0a1dc92ea/LICENCE.md)、[React包](https://github.com/dockview/dockview/blob/4fc11e2f9bec09dedf95819a14b921a0a1dc92ea/packages/dockview-react/package.json)。
- **[S23] Mermaid 13**：[2026-12-16正式release](https://github.com/mermaid-js/mermaid/releases/tag/mermaid%4013.0.0)、[无DOM输出README](https://github.com/mermaid-js/mermaid/blob/ef22d26f0e006097633e95145c004f625708b6da/packages/mermaid/README.md)、[架构/纯模型/SVG writer](https://github.com/mermaid-js/mermaid/blob/ef22d26f0e006097633e95145c004f625708b6da/packages/docs/community/architecture.md)、[manifest 13.0.0/MIT](https://github.com/mermaid-js/mermaid/blob/ef22d26f0e006097633e95145c004f625708b6da/packages/mermaid/package.json)。
- **[S24] Zed源码复用边界**：[editor Cargo/GPL/依赖](https://github.com/zed-industries/zed/blob/653d9b9fb1201edc55902db5996e190e260f720c/crates/editor/Cargo.toml)、[terminal](https://github.com/zed-industries/zed/blob/653d9b9fb1201edc55902db5996e190e260f720c/crates/terminal/Cargo.toml)、[terminal_view](https://github.com/zed-industries/zed/blob/653d9b9fb1201edc55902db5996e190e260f720c/crates/terminal_view/Cargo.toml)。
- **[S25] Tauri补充**：[官方process-model](https://github.com/tauri-apps/tauri-docs/blob/v2/src/content/docs/concept/process-model.md)，观察时v2分支，不作历史版本或性能排名。
- **[S26] Node-API**：[官方ABI与多语言说明](https://github.com/nodejs/node/blob/main/doc/api/n-api.md)，观察时main，仅用于稳定C API/ABI原则，不外推所有addon打包自动兼容。

更完整的58项原生源码索引及逐项证据边界：[gpui-primary-source-notes.md](/C:/Users/inthe/IdeaProjects/Vane/docs/research/gpui-primary-source-notes.md:1)。
