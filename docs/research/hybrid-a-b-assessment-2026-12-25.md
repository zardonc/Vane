# Vane 混合方案 A / B 补充评估

适用日期：2026-12-25。延续 [GPUI 选型调研](./gpui-kit-migration-assessment-2026-12-25.md)，本次只比较用户提出的两种保留 React 的混合方案。没有编写代理、重写后端或运行内存/启动/CPU 测试；下文的收益方向为架构推断，数字均未获实测证明。

## 1. 结论

**当前选择修正后的 A：Electron + React / 单一 TS daemon / Rust MCP 代理；计算核在实际出现热点后引入。B 保留为以后替换 daemon 的候选，不在首阶段同步推进两种后端。**

这不是已经证明 A 的投入产出比最高。判断依据是：A 能保留既定 Web 组件、知识工厂 npm 接口与已有驱动/数据逻辑，把原生工作限制在可能重复启动的边缘进程；B 在同样使用 Rust 代理后，额外优化的主要对象是唯一 daemon。B 的实际增量收益与重新实现知识/执行语义的成本均须验证。[L1–L4][E1–E8]

用户允许弃用初期代码，因此不以“已经写了 TS”作为必须保留的理由。更重要的理由是独立知识工厂的目标、现成组件/SDK的复用、先验证多 Agent 闭环，以及缩小首次跨语言契约的范围。如果这些目标改变，且唯一 daemon 的实际资源压力足够大，B 可以成为正确选择。

## 2. 用户方案中需要修正的断言

| 原说法 | 核查结论 | 建议表述 |
| --- | --- | --- |
| 约 200 行、零依赖的完整 Rust 代理和唤醒器 | 行数不是完整性指标。简单转发核心可以很短；生产可用还要覆盖协议、并发启动、鉴权、退出和流量上界。使用 SDK/HTTP/JSON crate 不等于需要安装额外运行时 | “独立分发、不依赖系统 Node 的 Rust 薄代理；选择必要依赖，不追求零 crate” |
| 5 个代理合计数 MB、冷启动 <20ms | 本次没有能支持这些数字的同功能 Vane 实测。依赖/编译、系统、杀毒扫描、缓存和计量口径均会影响结果 | “有机会降低每个代理的运行时基线；按 1/3/5 实例测 Release 制品” |
| Rust 代理彻底消灭 Node/V8 多实例叠加 | 仅可消除被替换的 Vane 代理里的 JS 运行时；不会消除单一 daemon、Electron 或外部 Agent 的 Node/V8。Agent 会话数也不必等于代理进程数 | “降低实际存在的重复 Vane 代理成本，并核实进程归属” |
| 换 Rust 代理后不再开启 runAsNode fuse | **不完整。现行 daemon 本身也通过 ELECTRON_RUN_AS_NODE=1 启动**；只换代理仍依赖该 fuse | 同时明确 daemon 的分发/启动路线，见第 4 节 |
| B 的内存和二进制体积降至极致 | 移除后台 JS 运行时是资源优化条件，不是最低占用证明；SQLite、缓存、任务状态、线程和代理仍存在 | “具备进一步压缩独立 daemon 基线和去掉独立 Node 分发的机会” |
| B 无需打包 Node | 对 Rust daemon 成立；若前端仍用 Electron，安装包仍含 Electron 自带 Node/V8。浏览器模式则把浏览器依赖移到系统中 | 分开比较 daemon、前端宿主和整机负载 |
| B 主要代价是类型生成 | 低估了迁移。类型边界只是其中一项，知识库/账本/驱动/恢复/安全语义需要重新实现与验收 | 先冻结行为契约，再测单一 daemon 的替代收益 |

依据：现行规范明确 daemon 与 CLI 都使用 Electron runAsNode；Electron 官方 fuse 文档解释开关效果；MCP 规范说明完整 transport/lifecycle；本次未得到代理性能测量。[L1][E3–E6]

## 3. 同一前端宿主下的公平比较

以下把 A 与 B 都放在 Electron + React 中，避免把“换后端”和“改用系统浏览器”混成一个收益。

| 维度 | 修正后的 A：TS daemon + Rust proxy | B：Rust daemon + Rust proxy |
| --- | --- | --- |
| Web UI复用 | 保留 React、Dockview、CodeMirror、React Flow、Mermaid | 同样保留；这是两者共同优点 |
| 多实例代理资源 | 可去掉被替换代理里的 JS runtime | 同样可去掉；不是 B 相对 A 的独有收益 |
| 唯一 daemon 基线 | 仍有 Node/V8 和 JS 数据结构 | 不需在 daemon 中加载 Node/V8，额外收益方向合理但幅度未知 |
| CPU | 代理以 I/O 为主；热点可局部用 Rust | 重写可能优化热点，也可能因算法/线程/复制无改善；没有测量不能保证 |
| 知识工厂 | 保留当前 npm API和 TS实现；计算模块可通过可选接口注入 | Rust库可独立复用，但不再原样复用当前纯 TS 实现；可另做 npm 客户端/绑定，语义不同 |
| Agent适配 | 保留现有 TS SDK与原生 app-server 驱动 | 官方 ACP/MCP Rust SDK已存在；仍要覆盖各 Agent差异、现行身份/接续/审批语义 |
| 跨语言契约 | 主要在 proxy↔daemon；计算核另有窄接口 | 全部 React↔daemon业务 API都跨语言；代码生成与运行时校验均需维护 |
| 首阶段工作量 | 限于代理、daemon分发/启动和必要打包修改 | 重新实现知识、账本、编排、driver、FS/Git/恢复等核心路径 |
| 维护成本 | TS + Rust两套工具链，Rust面较小 | 同样两套工具链，Rust覆盖全部核心，协议与UI契约更广 |
| 后期原生扩展 | 可局部引入计算核，未来仍可替换daemon | 更易直接组合 Rust生态；是否值得取决于实际模块需求 |
| 适用形态 | 当前个人工作台、Web复用优先、先验证多Agent价值 | Headless常驻优先、希望Rust知识核心复用、daemon本身是已测得瓶颈 |

现有 knowledge-factory 的实现主体为 TS，但 package.json 已依赖 better-sqlite3；“纯 TS 库”不应理解为“所有传递依赖零原生”。A 的目标是保留独立 npm API和实现边界，计算核不要变成知识工厂无法脱离桌面宿主的硬耦合。[L2]

## 4. A 如何真正摆脱 runAsNode

### A0：只替换 MCP 代理

Rust代理 → Electron.exe（runAsNode）→ TS daemon，桌面仍 Electron + React。

这条路最小化改动并可验证代理收益，**但不能宣称关闭 runAsNode**。不应为实现代理优化而同时承诺尚未实现的安全收益。[L1][E3]

### A1：一起替换 daemon 的运行时分发（若关闭 fuse 是硬目标，优先验证）

Rust代理/launcher → 随应用分发的 Node runtime → 唯一 TS daemon；Electron仅托管桌面。

它不要求用户安装系统 Node，代理也不加载 Node。满足所有启动路径不再依赖 Electron runAsNode后，才可以关闭 fuse。代价是额外管理 Node版本、制品、native addon兼容、更新和路径；不能预先声称安装包变小或总内存必然下降。桌面与代理必须通过同一启动协调器发现/唤醒唯一 daemon，不能各启动一个。[L1][E3][E7]

### A2：Electron utilityProcess

官方推荐 utilityProcess替代许多依赖 child_process.fork的用途；它能运行 Node代码，且不靠 ELECTRON_RUN_AS_NODE开关。[E3][E4]

但 utilityProcess.fork只能在 Electron app ready后调用。它适用于桌面已运行时的 daemon宿主；若用户需要“桌面未开，MCP无窗口唤醒后台”，还需启动 Electron宿主或提供其他独立daemon启动路径。前者可能带回 Electron后台成本，后者需避免两套宿主各产生一个writer。**因此它不是独立 Node分发的无条件替代。**

以上是可选择的实现路线，本次没有实现或比较其性能。若先测代理而尚未决定分发策略，可用 A0；若用户将关闭 fuse列为硬要求，应以 A1为验证对象，而非声称 A0已达到。

## 5. Rust薄代理的合理职责

推荐 daemon拥有 MCP工具定义/业务执行；Rust代理尽量承接 transport与发现/唤醒，不复制知识/审批业务，也不直接写SQLite。

仍要覆盖：

- stdio有效JSON-RPC、换行边界，stdout仅协议、日志去stderr。
- MCP初始化/版本/能力协商与工具请求的往返；可委托daemon/SDK，不必在proxy重复所有逻辑。
- 若使用 Streamable HTTP：JSON与SSE响应、所声明功能的通知/服务器请求、会话头与关闭；是否有状态取决于实际 endpoint。不能把任意 HTTP REST天然视作MCP transport。
- 请求ID、乱序结果、取消、超时、EOF、服务退出；消息和内存缓冲上界。
- daemon.json/token与版本检查、开发/安装目录隔离、无桌面唤醒；并发代理只产生一个daemon。
- explicit_shutdown阻止唤醒；空闲退出与任务活跃判断在唯一daemon，避免每个代理维护一套状态。

范围可以收窄，不必实现未声明的MCP能力；不能以“200行”替代以上已要求的验收。使用 rmcp等SDK可以减少自己维护协议的工作，也会带来依赖、feature和版本管理。若某个Agent支持直接连接本地HTTP MCP，且鉴权、发现和daemon生命周期均满足要求，可以考虑不创建它的stdio代理；不默认所有Agent都支持。[L1][L3][E2][E5][E6]

## 6. B 可行，但官方 SDK不等于项目后台已具备

本次已读取官方仓库：

- ACP rust-sdk明确自称官方 Rust SDK，有clients、agents、proxies等crate；workspace声明Apache-2.0。某些扩展仍是opt-in/unstable，应按Vane实际使用范围验证。[E1]
- MCP rust-sdk的rmcp明确自称官方实现，基于Tokio；支持stdio、generic async read/write、Streamable HTTP等transport。[E2]
- rusqlite提供SQLite访问基础；tokio::process提供子进程I/O基础。[E8][E9]

所以 B 的可行性不应再因“没有官方Rust协议SDK”而否定。但SDK没有替你实现OKF身份/YAML保留、中文和字面检索、锚点/新鲜度、运行账本与FULL/NORMAL持久性、ExecutionIdentity、权限租约、Git/FS快照、重启收敛、窗口关闭/完全退出等Vane契约。rusqlite不是这些逻辑的现成替代品，Tokio异步也不自动保证唯一writer或Windows进程树回收。[L1–L3]

Rust knowledge-factory可成为独立crate，并可另提供TS HTTP客户端或WASM/native binding。这样不等于技术上“不能 npm使用Rust”：区别在于它不再是当前完全独立的纯TS实现与同一运行时内直接import体验。若要保留原有纯TS库同时独立维护Rust实现，就要承担两份语义实现/回归验证，而非把它算作免费复用。

## 7. B 的浏览器与薄壳应分开决策

**B + Electron**：与A相比主要替换daemon，Chromium与Electron自带Node/V8仍在；不能据此宣称应用彻底无Node或整体最轻。

**B + 系统浏览器**：Vane安装包可以不携带Electron/独立Node；整机仍使用浏览器。测试必须计入新增标签页/渲染进程的增量，并说明共享浏览器基线，不能把浏览器全算“外部”后得出虚假的极低占用。还需提供或明确调整托盘、OS通知、文件框/PATH、自动恢复和GPU故障体验等现行桌面需求。[L1][E10]

A的TS daemon同样可以直接托管React到浏览器；这是前端宿主的选择，不能归因于Rust后端。应先在同一宿主比较 A/B，再单独比较Electron与浏览器/其他薄壳。

“无需打包Node”只讨论Vane自己的分发；BYO-Agent或工具CLI本身可能继续使用Node、Python或其他runtime，不由后台语言决定。

## 8. 计算核与后期扩展

当前不预先引入Rust图核、Tree-sitter或CozoDB来证明A更快。先确定CPU样本属于什么工作：文档解析、图布局/遍历、SQLite查询、事件合并还是UI渲染；不同热点的优化方法不同。

- napi-rs/Node-API适合Node宿主中的native模块。Node-API提供稳定ABI基础，但仍需匹配支持版本、目标OS/架构与依赖；不能理解成所有addon无条件跨制品兼容。[E7]
- CPU任务应放到工作线程/AsyncTask或独立worker，不能仅因函数用Rust编写就同步阻塞daemon事件循环。napi-rs提供AsyncTask机制；FFI的数据转换与并发上界也要测。[E11]
- WASM可用于确定性计算并促进浏览器复用；模块线性内存和数据转换仍有成本。它不使Node宿主消失，也不自动适合任意OS/SQLite/数据库集成。
- 若native模块的故障隔离重要，可选择按需worker进程；代价是额外进程与序列化。无证据时不把所有计算常驻成第三个服务。

LOCAL-DEV-ENV.md确有Windows MSVC/rustup说明；这是环境指导，不是已验收的Rust集成。本次正常源文件清单未见Cargo工程，根package.json未声明文档示例中的rust:test:build/test:rust脚本；没有检查系统工具链安装或运行这些命令。[L4]

## 9. 资源验证与切换条件

采用相同Release级功能、数据、事件与前端宿主，至少比较：

1. 现行TS代理 + TS daemon。
2. Rust代理 + 同一个TS daemon（以及实际采用的A0/A1/A2宿主）。
3. Rust代理 + Rust daemon的等价实现（只有B确需验证时再开发）。

分开报告GUI、daemon、Vane代理、预览与外部Agent；Windows使用一致的私有提交量/私有驻留口径，不把共享working set重复算成独占物理内存。代理数测1/3/5，但先记录真实Agent连接如何对应进程。[L5]

粗略归因式（不是性能预测）：

A代理替换收益 = 实际代理数 ×（原代理平均开销 − Rust代理平均开销）
              + daemon宿主变化的净影响

B相对同宿主A的额外收益 ≈ TS daemon总开销 − Rust daemon总开销
                         + 实际数据/调度/IPC实现差异

“<20ms”必须先定义起止：进程创建→代理可收消息、daemon冷启动→健康就绪、MCP初始化完成或首次工具响应是不同指标。分别测冷/热启动、稳定/峰值内存、空闲/请求CPU、p95请求延迟，以及并发唤醒、显式退出、重启/EOF/取消正确性。

**选择B的条件**：在同一前端宿主和同样Rust代理下，唯一TS daemon已被测为主要资源瓶颈；Rust等价原型改善真实目标机压力；接受Rust知识核心/npm包装变化；全部必要行为验收通过。否则先A，不因语言偏好重写后台。

## 10. 参考资料与证据边界

本地与官方仓库均可访问。web.run本次未返回可用内容，使用GitHub插件和Context7交叉读取第一方材料；没有采用论坛性能数字。最初将MCP规范路径请求到错误仓库失败，已在官方modelcontextprotocol/modelcontextprotocol中找到并读取，不把该失败视为规范不可访问。

本地依据：

- [L1] [权威规格§3.1](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md:57)：daemon/代理运行时、single writer、生命周期、持久性、Web组件。
- [L2] [knowledge-factory package](/C:/Users/inthe/IdeaProjects/Vane/packages/knowledge-factory/package.json:1)、[gateway package](/C:/Users/inthe/IdeaProjects/Vane/packages/agent-gateway/package.json:1)、[ACP驱动](/C:/Users/inthe/IdeaProjects/Vane/packages/agent-gateway/src/drivers/acp/index.ts:1)：当前依赖与实现。
- [L3] [P1-10计划](/C:/Users/inthe/IdeaProjects/Vane/docs/plans/phase-1-plan.md:176)：仅作为需求/计划，不声称已经实现daemon/代理。
- [L4] [开发环境指导](/C:/Users/inthe/IdeaProjects/Vane/LOCAL-DEV-ENV.md:9)、[根package](/C:/Users/inthe/IdeaProjects/Vane/package.json:1)：工具链指南与当前scripts。
- [L5] [原报告资源口径](/C:/Users/inthe/IdeaProjects/Vane/docs/research/gpui-kit-migration-assessment-2026-12-25.md:76)。

以下引用为本次读取的默认分支文件，不宣称全部已包含于某个正式发布制品；blob SHA用于标识所读文件内容，**不是repo commit SHA**：

- [E1] ACP官方README / workspace：[acp-readme](https://github.com/agentclientprotocol/rust-sdk/blob/main/README.md)（blob `7b2ee7c55f38f513d6bc47302cf9950f6b2e3513`）；[acp-cargo](https://github.com/agentclientprotocol/rust-sdk/blob/main/Cargo.toml)（blob `875d2cb60a0d2afd5b1cf1f5dc84b9374186cebc`）。
- [E2] MCP官方README / transport features：[mcp-readme](https://github.com/modelcontextprotocol/rust-sdk/blob/main/README.md)（blob `e9aed06ed65afdd2f3829ba07485cbe03b1d2e28`）；[rmcp-crate](https://github.com/modelcontextprotocol/rust-sdk/blob/main/crates/rmcp/README.md)（blob `8f88d97575d8aee51929a332b6eb5f5eed1b1e7c`）。
- [E3] Electron runAsNode fuse：[electron-fuses](https://github.com/electron/electron/blob/main/docs/tutorial/fuses.md)（blob `f131416ab81b92b92b693f2c776de54fa996db5e`）。
- [E4] Electron utilityProcess ready限制：[electron-utility](https://github.com/electron/electron/blob/main/docs/api/utility-process.md)（blob `b649fd9902bfe119a1be6a23cb8403f6bb2728a5`）。
- [E5] MCP 2025-11-25 transports：[mcp-transports-official](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/basic/transports.mdx)（blob `97b9de42c98d5a168243608febcf370a547b2d34`）。
- [E6] MCP 2025-11-25 lifecycle：[mcp-life-official](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/basic/lifecycle.mdx)（blob `027b9eddc1360b34192e12c95fcb7042f66b1afd`）。
- [E7] Node-API ABI范围：[node-api](https://github.com/nodejs/node/blob/main/doc/api/n-api.md)（blob `6a435eb6f0eacfff6c2c2b8e1700415d92f3a314`）。
- [E8] rusqlite官方README：[rusqlite](https://github.com/rusqlite/rusqlite/blob/master/README.md)（blob `be5f5f4cbcc23df01eee819d86a2713be4c912b2`）。
- [E9] Tokio process官方源码：[tokio-process](https://github.com/tokio-rs/tokio/blob/master/tokio/src/process/mod.rs)（blob `83e9df8ebc1dfb53d7d0b748f19bb1b290009845`）。
- [E10] [Electron process model](https://github.com/electron/electron/blob/54b8578b4db6f629df14f2ee884235863ef710c8/docs/tutorial/process-model.md)，沿用原调研固定源码。
- [E11] napi-rs AsyncTask：[napi-async](https://github.com/napi-rs/website/blob/main/content/docs/more/async-concurrency.cn.mdx)（blob `46079eafa593f57805826e6b55ca703e37ba3569`）。

MCP SDK本次读取的[LICENSE](https://github.com/modelcontextprotocol/rust-sdk/blob/main/LICENSE)说明MIT→Apache-2.0的贡献许可迁移（blob `4a93985763241755401a10678395303de4e720ba`）；不将仓库全部代码简单概括为一种许可，也不据此作发行法律判断。

