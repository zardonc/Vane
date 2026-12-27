# Vane 方案 A：以 Python / Go 替换 Rust 计算层

适用日期：2026-12-25。仅评估方案A中的可选计算核，不替换其MCP代理设计、Electron/React前端或唯一TS daemon。本次没有编写worker或做CPU、内存、启动基准。

## 1. 建议

**可以替换，但应按任务选择。通用计算的独立worker优先考虑Go；Python适合复用已有数据分析/科学计算/专用解析库。没有已测热点时，继续TS，不提前建立第三个常驻计算服务。**

这不是Go一定比Python或Rust省内存/更快的基准结论。相对于Rust，Go/Python带来不同的运行时、GC/解释器、部署和跨进程成本；相对于既有A，两者也都意味着增加一种工具链。若MCP代理仍按Rust设计，新增Go/Python不会自动简化项目的语言总数。[L1][S1–S7]

## 2. 对比

| 维度 | Rust计算核 | Go计算worker | Python计算worker |
| --- | --- | --- | --- |
| 适合的工程角色 | 细粒度native热点、需贴近Node的计算模块 | 独立的批量计算、图算法/解析任务、并发工具调用 | 有现成库价值的数据处理、科学计算、离线分析/导入 |
| 推荐接入 | 既定Node-API/WASM路线，或隔离worker | 由TS daemon启动独立exe，经stdio/文件交换 | 由TS daemon启动受控Python环境或打包worker，经stdio/文件交换 |
| 运行时基础 | 可作为native模块，不需Python/Go runtime | Go二进制包含Go runtime、GC等；独立exe不等于零运行时 | 需要Python解释器与依赖；打包exe通常只是将它们一并分发 |
| CPU判断 | 需看算法、绑定与数据转换，不能自动证明收益 | 并行与native编译提供可用条件，但GC/分配/复制仍需测 | 纯Python循环不是单凭换语言就能证明的优化；native库可能承担主要计算 |
| 多核 | 需明确线程预算与取消 | 可用并发执行，仍要限制CPU占用 | 默认GIL限制Python字节码并行；native库/多进程/自由线程构建有不同条件 |
| 内存 | buffer/索引/native分配仍计入 | live heap、额外分配、GC和worker输入均计入 | 解释器、导入库、Python对象与native数组均计入；多进程增加实例 |
| 部署 | native制品与平台/架构匹配 | 可独立分发编译制品；依赖和CGO/native库决定是否还需DLL等 | 锁定解释器与依赖，分发env或打包；开发环境可用uv，但不等于用户已安装Python |
| 主要成本 | native桥与编译维护 | 进程协议、GC预算、数据复制、另一套工具链 | 环境/依赖分发、冷启动/导入、并发和数据复制、另一套工具链 |

表中角色与推荐接入方式是工程判断，不是测试结论。[L1][S1–S7]

## 3. 为什么Go更适合通用worker

Go可把计算任务做成独立程序，用进程边界与TS daemon解耦。Go官方FAQ说明其二进制包含runtime；因此可独立部署不能推出极低RAM或极小制品。[S3]

Go官方GC指南明确存在CPU与内存的交换关系：压缩可用堆预算可能提高GC频率。GOMEMLIMIT是soft limit，而不是整个进程RSS的硬上限，更不能限制Node、外部Agent或native库总内存。[S4]

对Vane，Go worker的价值主要是独立开发、隔离计算和复用适合的Go库；是否比原TS算法更快，取决于真实热点。如果瓶颈是SQLite查询计划、重复索引或React图渲染，换成Go并不直接解决原因。

**若继续采用细粒度N-API调用模式，Rust更贴近既定方案。** Go可通过额外native桥探索集成，但本报告不将其视作napi-rs模块的直接替换，也没有验证相应桥和ABI。将Go作为独立worker是本项目更可控的工程选择。[L1][S3][S7]

## 4. Python何时值得引入

选择Python的主要理由应是**具体库的复用价值**，而不是仅以Python重写同一个通用循环。

- 默认CPython的GIL限制多个线程同时执行Python字节码；多进程可以绕开，但会引入额外进程与数据通信。[S1]
- 自由线程构建已存在，不能说“Python完全不能并行”；需要核对所选解释器和扩展库兼容性，不兼容的扩展可能重新启用GIL。[S2]
- NumPy官方文档说明许多低层操作释放GIL，说明CPU主要在native库时，不能按“纯Python循环”判断整个任务。它也说明不是所有操作都释放GIL。[S5]
- 打包不消除解释器。PyInstaller把解释器与依赖带入制品；one-file模式需要临时展开，官方说明它比one-folder启动更慢。选择真实分发方式后再测冷启动，不能套用空Python进程的数字。[S6]

若实际功能需要专用Python库，可按需启动、成批处理并返回结果。不要为每个Agent会话各启动一个完整Python分析服务，也不要未经测量加载大套数据依赖常驻后台。

## 5. 适合方案A的融合形态

Electron/React → 唯一TS daemon → 按需Go或Python worker
Rust MCP proxy → 同一TS daemon

计算worker只接收版本化输入/快照并返回结果；知识、任务账本与SQLite写入继续由唯一daemon负责。native计算层的语言不应改变已收敛的单写者与执行身份语义。[L2]

建议先用**一种**计算worker：Go用于确有必要的通用任务，或者Python用于具体库；只有两个不同的真实需求分别证明价值后，再考虑两者并存。

- 使用异步子进程与stdio协议；不要同步阻塞daemon事件循环。Node官方提供异步spawn，Windows可配置windowsHide。[S7]
- 任务成批处理：避免逐token、逐节点跨进程调用。图对象、序列化字节与worker解码对象可能同时存在，需要计入峰值；大输入可考虑受控快照文件/二进制格式。
- 多Agent共用受控worker预算，不把worker数直接绑定Agent数。短批次复用进程降低重复导入/启动，空闲释放避免额外常驻。
- 明确队列、请求ID、超时、取消、退出与进程归属；限制计算线程/进程数量，为外部Agent、构建和UI留出CPU预算。
- worker返回的结果绑定输入版本，过时结果丢弃；不要让旧计算覆盖新的任务/文档状态。

这些是建议，未作为已有实现或已通过验收报告。

## 6. 决策与测试

先定位热点，再选语言。若已有Rust MCP工具链，而计算核没有不可替代的Go/Python库需求，不建议单纯为“多语言融合”替换Rust计算路线。

若决定用替代语言：

1. 同一输入/算法/结果正确性下，比较原TS、Go worker、Python worker；只有需要时再加入Rust基线。
2. 同时测总任务时间、CPU秒、daemon响应延迟、全部Vane进程的私有提交量/驻留峰值、冷启动和IPC复制。
3. 以最终依赖和Release分发制品测试；在2～3个Agent并用下确认线程/队列没有抢占或堆积。
4. 只有真实压力改善或组件复用节省了明确工作，才引入新worker。

**最终判断：Go是较合适的通用计算worker候选；Python是有具体库需求时的专用工具层；低开销细粒度Node-API计算仍优先维持Rust路线。三者均不能仅靠语言选择保证降低总RAM/CPU。**

## 7. 来源与访问范围

本地文档与以下官方源码可访问。web.run本次未提供可用资料，直接打开Python文档时报工具内部错误；已通过GitHub插件与Context7读取官方源码。没有将搜索/打开失败当作库能力缺失。本次仅增加本报告，没有实现worker、迁移代码或运行性能测试。

- [L1] [方案A计算核评估](/C:/Users/inthe/IdeaProjects/Vane/docs/research/hybrid-a-b-assessment-2026-12-25.md:106)与其Node-API/AsyncTask来源。
- [L2] [权威规格§3.1](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md:57)及[知识工厂依赖](/C:/Users/inthe/IdeaProjects/Vane/packages/knowledge-factory/package.json:1)。

以下为本次所读默认分支文件；blob SHA标识文件内容，不是repo commit，不声称对应某个已发布制品：

- [S1] [CPython threading/GIL](https://github.com/python/cpython/blob/main/Doc/library/threading.rst)；blob `7a53ed34c003eb9f276bed2c11371fcf3537a398`。
- [S2] [CPython free threading与兼容性](https://github.com/python/cpython/blob/main/Doc/howto/free-threading-python.rst)；blob `676fffac9d33ee9a205d93d0c875e999dd123f93`。
- [S3] [Go FAQ：二进制与runtime](https://github.com/golang/website/blob/master/_content/doc/faq.md)；blob `d151eae16be9b03b0be025422bd3dc178f91ef08`。
- [S4] [Go GC：CPU/内存与soft limit](https://github.com/golang/website/blob/master/_content/doc/gc-guide.html)；blob `e8ad7ad59fe641e8f854d04f3cb72ffa21806d2f`。
- [S5] [NumPy低层操作释放GIL](https://github.com/numpy/numpy/blob/main/doc/source/reference/thread_safety.rst)；blob `14b51d01b6b0ffa09944e87c64ac94a3b8ba24be`。
- [S6] [PyInstaller解释器与one-file启动](https://github.com/pyinstaller/pyinstaller/blob/develop/doc/operating-mode.rst)；blob `0ed44da55dea87208be8344acddabeeff0996ea3`。
- [S7] [Node异步child_process与Windows选项](https://github.com/nodejs/node/blob/main/doc/api/child_process.md)；blob `c38a9a7ec8e7c7f79645a36e91a74c00f119f02f`。

