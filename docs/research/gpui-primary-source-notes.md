# GPUI / GPUI Kit 一手来源笔记

研究适用日：**2026-12-25**。实际在线观察时间：**2026-12-26 04:47 UTC**（工具时钟）。此笔记供主代理整合，不是技术栈决策或性能验收报告。每条“已核实”仅表示已读相应一手文档/源码，不表示运行过应用或完成平台验收。全部 K/G/Z 来源固定至 12 月 25 日 23:59:59 UTC 以前的提交；W 来源为观察时默认分支，未用于版本/发行成熟度判断。

## 1. 设计约束与证据口径

已读取 Vane 的 AGENTS.md、GLOSSARY.md、docs/agents/domain.md 与两份 ADR；读取设计 README、产品架构与首版工程规范、多-Agent-协作与控制-首版验收场景、06-讨论演变与未决事项，以及 01/04 的相关历史 UI 需求。本地 Vane 基线 HEAD：`01023b3a3ff95ecd84abaa6b7b0eb9f486247f6637975c0bb2356a08969d3214`；Notes-sur-l-IA HEAD：`1ddda3795dffbd709a66ebb6b95192557231a9b6`。规格有约束效力，历史讨论不等同当前要求，规格也不证明已有实现。

- **已核实·需求基线**：1A-0 为守护进程直出的极简 Web UI；1A 当前约定 Electron、dockview-react、CodeMirror 6 + merge、React Flow 与 Mermaid。1A 使用一套默认布局和另存布局；交互式符号级代码图谱属于 Phase 2，自定义插件/多模板属于条件扩展。来源：[设计规范](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md:65)、[决策台账](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/06-讨论演变与未决事项.md:14)。
- **已核实·安全和产品边界**：HTML/SVG 预览要求无 allow-same-origin 的 sandbox iframe + 严格 CSP；布局损坏回退、编辑器未保存内容保护、托盘与 OS 通知、守护崩溃兜底均是验收目标。第三方 HWND 吞并与自研第三方 Git 合并冲突 GUI 被明确排除。来源：[规范](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md:31)、[C7/C8/T11](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/多-Agent-协作与控制-首版验收场景.md:48)。
- **推断·选型影响**：换 GPUI 不必顺带重写 Task/Runner/Run/Session 和 TS 守护进程；原生前端可消费既有 HTTP/WS 契约，但 Electron 的 run-as-Node 打包路径需要替代。原生预览也必须重新定义与 T11 同等的内容安全验收，不能声称自动满足“iframe 沙箱”。来源：[规范架构](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md:61)、[ADR-0001](/C:/Users/inthe/IdeaProjects/Vane/docs/adr/0001-task-runner-run-session-model.md:22)、K15/K17/K18。
- 主代理提供“首阶段代码可弃用”的当前授权，故这里不把旧 UI 代码迁移量当否决理由；组件生态、维护和验收成本仍须计入。未额外扩展为重聊天或全功能 PTY 终端产品。

## 2. 仓库身份、版本与成熟度

| 声明 | 状态与观察范围 | 可复核来源 |
| --- | --- | --- |
| 用户的 longbridge/gpui-kit 地址存在，是当前 canonical 仓库名 | **已核实**：GitHub fetch 返回 full_name=longbridge/gpui-kit；旧 longbridge/gpui-component 的 get_repo 返回同一仓库 id=814684486、同一 canonical full_name。是同仓库当前身份，非凭名字猜测的另一个组件项目。未核查改名发生的确切日期 | https://github.com/longbridge/gpui-kit 、https://api.github.com/repos/longbridge/gpui-component |
| Kit 的组件仍叫 gpui-component | **已核实**：Kit facade 下含 gpui-base 与 styled gpui-component；gpui-shell 是另加的脚本宿主 | K01/K02/K03 |
| Kit 最新可见 release（适用日内） | **已核实**：v1.1.0 发布于 2026-12-21 03:14:57 UTC；v1.0.0 于 2026-12-14 09:42:34 UTC。workspace 版本 1.1.0 | https://github.com/longbridge/gpui-kit/releases/tag/v1.1.0 、K02 |
| Kit 固定使用的 GPUI 家族 | **已核实**：workspace 固定 gpui/gpui_platform 等 =0.3.0；另有可选 gpui-fast 0.1.24。gpui-pre 是 feature 名，不能据此误判仍只依赖旧 snapshot 版本 | K02/K05 |
| GPUI 当前 framework 成熟度 | **已核实**：独立官方 repo workspace 0.3.0；README 明示 pre-1.0、允许破坏性 API 变化、不给 MSRV 保证。生产应用采用与 API 长期稳定不是同一件事 | G01/G02 |
| Kit 可否当完整稳定插件系统 | **已核实·限定**：styled components 已有实际产品使用的第一方声明；Shell README 仍标 M0 feasibility、非 stable interface，贡献 registry/PluginManager 完整宿主 CLI 尚不完整。不能用 Kit 1.1.0 标签外推每个子系统成熟度 | K01/K20 |
| 纯原生模式是否必须引入 Shell/WebView | **已核实**：Kit 与 Shell 分离。Kit default features 不含 Shell/WebView；Shell default 含 webview，且 webview feature 联动 gpui-fast。因此评估“原生最小开销”应记录实际 features，不能拿默认全功能 Shell 当纯 Rust UI | K05/K21 |

固定源码：

- Kit：`3f6890d576e66bb58e0d15294c7213e71d253a61`，committer 2026-12-25 23:48:38 UTC。
- GPUI：`9b5c8f975d1888f4d4c343af726f7a463d027bba`，committer 2026-12-25 08:49:11 UTC。
- Zed：`653d9b9fb1201edc55902db5996e190e260f720c`，committer 2026-12-25 20:23:15 UTC。
- 获取方法：官方 GitHub commits API 使用 `until=2026-12-25T23:59:59Z&per_page=1`。Kit 最新 metadata 的 pushed_at/updated_at 已进入 12 月 26 日，故不能直接用未固定 main 作为适用日快照。

## 3. 许可证与 Zed 源码复用

| 对象 | 已核实事实 | 推断/未知及影响 | 来源 |
| --- | --- | --- | --- |
| GPUI 框架 | Apache-2.0，官方 repo 与 crate 许可证一致 | 可按该许可条件复用；字体、SVG 示例和其他资产保持各自许可。不能把 Zed 整体许可证套到 GPUI | G01/G18 |
| GPUI Kit 软件源码 | Apache-2.0；文档文字另有 CC BY 4.0 追加授权，第三方素材不自动重许可 | 符合用户偏好宽松组件的候选。复制代码与复制文档/资产须按对应来源条件处理 | K01/K04 |
| Zed 应用 | 当前固定 README 主要为 GPL-3.0-or-later、局部 Apache 组件 | 本次不能照旧记忆称整个 Zed 为 Apache，亦不能把旧 AGPL 口径当当前 pin 的结论 | Z01 |
| Zed editor | Cargo 明示 GPL-3.0-or-later，依赖 project/workspace/language/multi_buffer/theme/client/rpc 等众多内部 crate | **推断**：低成本抽成独立 Apache/MIT 编辑器不成立；既有许可边界，也有源码耦合。未完成传递许可全图或实际抽取实验 | Z02 |
| Zed terminal + terminal_view | 两者 GPL-3.0-or-later；terminal 使用 alacritty_terminal/vte；UI 同样与 Zed 内部组件耦合 | **推断**：Zed 有终端不能推出 GPUI/Kit 已有可直接宽松复用的完整终端。可另研究独立 VT/PTY 库与原生渲染器，本次未完成替代库许可审计 | Z03/Z04 |
| Zed markdown | crate 为 GPL-3.0-or-later | Kit 自带原生 TextView，没必要先抽 Zed Markdown 获得基础能力 | Z05/K15 |

这里仅记录源码的许可声明与技术耦合，不对具体发行方式给出法律合规结论。组件选择时应逐 crate 固定许可；“开源”不等于可改以 MIT/Apache 发布该组件。

## 4. 平台、IME、可访问性与软件渲染

| 能力 | 已核实 | 推断或尚未知 | 来源 |
| --- | --- | --- | --- |
| Windows | GPUI 支持 Win32、Direct3D 11、DirectWrite；MSVC + Windows SDK 构建 | 最低可用 Windows 版本不能由 SDK 版本推断。Vane 的托盘、通知、PATH、守护监督仍要集成 | G01/G04 |
| Linux | Wayland/X11；兼容 Vulkan 或 OpenGL adapter；需图形会话/相关系统库 | 各发行版、驱动、compositor 行为须测；GPUI Linux 支持不意味着 WebView Wayland 支持 | G05/K18 |
| macOS | 原生平台与 Metal，字体/工具链相关依赖有官方说明 | shader target=macOS 12 不等于 standalone app 正式 minimum OS；兼容性须由所选版本及应用验收 | G06 |
| Windows IME | 处理 WM_IME_STARTCOMPOSITION/WM_IME_COMPOSITION；原生测试有 IME 字符提交；composition 错误不会作 buffer size 的回归源码存在 | 中文拼音、候选框定位、组合中 steer/热键、不覆盖未保存 buffer、emoji/UTF-16、长行中文排版未实测 | G07/G08/K12 |
| macOS/Linux IME | macOS 原生 IME 测试存在；Wayland text-input-v3、X11 XIM preedit/commit 路径存在；Kit InputBaseState 实现 mark/unmark/replace 的输入契约 | 只证明接入能力与测试源码存在，不能宣称每种输入法/桌面环境已无 Bug | G09/G10/G11/K12 |
| AccessKit | GPUI 官方指南明确 macOS native accessibility、Windows UIA、Linux AT-SPI（Wayland/X11）；角色/名称/状态/动作与 synthetic text children API 可用 | 不能再概括成“GPUI 无可访问性”。但原生自绘控件不自动获得完整语义；Narrator/VoiceOver/Orca 和 Vane 自定义图谱的键盘/语义验收未做 | G03 |
| Linux 软件 adapter | WGPU 可把 DeviceType::Cpu 纳入选择，只有 reject_software=true 才拒绝；窗口 WgpuRenderer 初始化调用将其设 false | **推断**：有软件渲染路径的源码基础，不能把 Linux 的“GPU framework”解释为绝无 CPU fallback。所需 Mesa/adapter、功耗/CPU、实际可用驱动未知 | G12/G13 |
| Windows 软件 GPU / WARP | DirectX 实现枚举 DXGI adapter，并用 D3D_DRIVER_TYPE_UNKNOWN 创建 device；所读代码未见显式 WARP 切换策略 | **未知**：不能承诺与 Electron disableHardwareAcceleration 同等的稳定软件模式；也不能凭未见 WARP 常量就证明一切软件 adapter 绝不可用 | G14/G04 |
| macOS 软件模式 | 文档明确 Metal 运行依赖 | **未知**：本次未找到承诺完全无 GPU 的产品降级路径；不能假定 GPUI 天然解决 RTSS/D3D hook 或所有 GPU 初始化失败 | G06/G14 |

**推断·对 Vane 的验收建议**：即使用户只先发 Windows，至少把中文组合输入、emoji、文本选择/复制、DPI 缩放、可访问输入、关窗托盘/通知、GPU 初始化失败兜底作为最小原生验证门。此处只是待验证清单，未运行应用。来源：上述平台源码与 [C8/T11](/C:/Users/inthe/IdeaProjects/Notes-sur-l-IA/Projects/Agent-console/多-Agent-协作与控制-首版验收场景.md:49)。

## 5. 组件覆盖与复用边界

| Vane 相关能力 | 一手源码/文档事实（已核实，除明确标注） | 对迁移的推断/未知 | 来源 |
| --- | --- | --- | --- |
| Dock / split / tabs / 布局持久化 | DockArea/Panel，拖拽 tabs、嵌套 split、左右底 dock、运行时增删激活/zoom、DockLayout 序列化及 LayoutChanged 事件 | 是 dockview 行为替代候选；现有 JSON schema 与损坏布局 fallback 需自己适配。并非现成无差异兼容层 | K08/K03 |
| 可变高度虚拟列表 | v_virtual_list/h_virtual_list，按 visible range 构建元素，item_sizes 为 Rc<Vec<Size<Pixels>>> | “可见行绘制”不等于总数据内存恒定。行大小元数据、完整日志、应用索引仍随 N 增长；长会话必须分页/截断/按需加载 | K09/K10 |
| 代码/Markdown 源文本编辑器 | Editor/EditorState；Rope、Tree-sitter 或 syntect、折叠、多选、搜索、undo/redo、装饰与 LSP completion/hover/signature/rename 等 provider 接口 | 非完整 Zed IDE，亦非 CodeMirror API。LSP provider 接口存在不等于语言服务进程管理已替 Vane 实现。README 的 200K 行性能为第一方产品声明，不能换算 Vane 真实预算 | K11/K01/K12 |
| 审批 Diff | 原生 Diff 接收应用提供的 unified/Git patch，readonly、虚拟化、并排/统一视图、源行坐标、注解；有 conflict marker 选择并产出 resolved_text，由应用写盘 | 审批 Diff 可优先复用该组件，不必先自研 patch UI；未证明与 @codemirror/merge 的可编辑 merge 体验完全等价。Vane 排除自研三方冲突 GUI，避免扩大需求 | K13/K14 |
| Markdown 预览与流式输出 | TextView 有原生 Markdown/简单 HTML、选择、code block action、TextViewState；自定义 MarkdownPlugin 可产出原生 GPUI element | 基础知识/接续卡渲染有可复用层；完整 Mermaid、交互 HTML、编辑缓冲保护、源文档往返与大段更新要按实际需求检验 | K15/K16 |
| 原生 HTML | HTML 子集解析，不是浏览器，不支持通用 CSS layout 或脚本执行 | 可以降低“内容预览”对 WebView 的依赖；不能保证任意 HTML/SVG 产物完整视觉还原，也不能称为 iframe 沙箱的直接等价实现。图片/链接/外部资源策略需明确 | K15/K17/K30 |
| 全功能终端 | 当前 Kit/Base 公开模块与固定完整 tree 中未找到可复用 terminal/PTY/VT 模块；终端图标和 dock 示例的名字不构成功能证明 | **未知**：Kit 内完整终端覆盖度没有证据。轻量执行日志可用文本/虚拟列表；若将来需求是 TUI、ANSI、resize、ConPTY 则需要新候选和验收。本任务不把它列为首版必须 | K06/K07；https://api.github.com/repos/longbridge/gpui-kit/git/trees/3f6890d576e66bb58e0d15294c7213e71d253a61?recursive=1 |
| 交互图谱 / React Flow 等价 | GPUI 有自定义 canvas、PathBuilder、事件元素基础；Kit 有 chart/plot 模块，固定 tree 未找到通用 node-edge graph editor 或 Mermaid module | **推断**：能开发图谱，但连接端口、pan/zoom、命中检测、布局、选中、键盘和 a11y、锚点跳转/stale 是应用工程量；行情 chart 不能作 React Flow 替代证明 | G15/K06/K07/K16 |
| 自定义插件 UI | Shell 可用 JS 定义 native views/panels；Base 分離 reusable behavior 与应用 presentation | 原生插件 API 可探索，但完整稳定 registry 仍 M0；不是直接装 npm 的浏览器组件生态 | K03/K20/K21 |
| 多语言 UI | rust-i18n；内置组件部分 en/zh-CN/zh-HK/zh-TW/it；应用可扩展 fr 等 locale，覆盖度按 key 不同 | 国际化文案、CJK/RTL 排版/输入法是不同验证项。支持 JS 脚本也不意味着支持 Node SDK。若“多语言混合”指 Rust/TS/Python，见下一节 | K31/K20 |

## 6. React / CodeMirror / React Flow / xterm 与混合语言

**已核实**：gpui-shell README 明示 no DOM、no HTML/CSS、no Node.js；sandbox 使 window/document 等 DOM 名称保持 undefined。它的 JS 层描述 native GPUI element，而非浏览器页面。来源 K20/K23。

- **已核实**：CodeMirror view 是 DOM 组件，EditorView parent 为 Element/DocumentFragment；React Flow README 使用 React component + CSS，来源描述 browser graph editor；xterm.open 接收 DOM 元素，定位 browser terminal。来源 W01/W02/W03/W04。
- **推断**：这三个 UI 实现不能直接 import 到原生 GPUI/gpui-shell 后获得相同 UI。可选择重写呈现层、单独写 custom renderer（属于新工程，不是现成复用），或放在真正 WebView 中。React 本身有多种 renderer，故不把“React 不能用于任何原生框架”作为结论；结论限定现有 React DOM/React Flow 组件与现有 Kit API。
- **推断**：纯算法/协议/状态数据结构可以在 TS daemon 继续复用；Rust GUI 从 daemon 取得数据、引用、图坐标/布局结果也可行。Rust TS Python 混合是进程契约和部署选择，与 UI 必须纯 Rust 不是绑定关系。保留 Node 进程会保留其内存/CPU，GPUI Shell 的 QuickJS-JIT 不能自动充当 Node Agent SDK 宿主。来源 K20/K21 与本地规范 §3.1/§3.2。
- **已核实·当前版本例外提醒**：观察时 Mermaid repository README 已说 v13 rewritten、无需 browser DOM；**不能把 Mermaid 一律认定只能 WebView**。该部分的 12 月 25 日 commit/发行状态由主代理独立核查。本笔记只保留“daemon 产 SVG/中间图 → GPUI 显示”的可行性推断；SVG 支持范围及源码锚点交互仍未知。观察来源：https://github.com/mermaid-js/mermaid/blob/develop/README.md 。此来源未在本笔记固定 SHA，不用于宣称稳定发布。
- **推断**：1A-0 Web UI 可保留为验证入口，1A 原生 UI 另消费同一守护契约；这减少一次性后端重写，但会产生双 UI 的维护/测试量。不是由组件库替应用消除的成本。

## 7. WebView：能保留浏览器组件，但有明确技术代价

**已核实**：gpui-webview 是 Wry 集成，旧发布名 gpui-wry，官方明确 experimental；native TextView HTML 不是它。来源 K18/K19。

| 平台 | 一手文档中的引擎/限制 | 迁移含义（推断） |
| --- | --- | --- |
| Windows | WebView2；native child view 覆盖 GPUI overlay，尚无同等 overlay composition；文档示例须处理 DirectComposition | 重用 React Flow/CodeMirror 会引入 WebView2 环境依赖、输入焦点/叠层/遮挡验收；不能再宣称整个应用无浏览器运行时 |
| macOS | WKWebView；gpui-fast 可让 deferred overlays 绘于页面上，失败退回 plain attachment | 需固定 backend/feature，测菜单、对话框、clip、DPI 和 page lifecycle |
| Linux X11/XWayland | WebKitGTK；gpui-fast composition surface 可支持 overlay | 引入 WebKitGTK 系统依赖及 X11 路径 |
| Linux native Wayland | 不支持；要求 X11/XWayland | GPUI 核心的 Wayland 支持不能掩盖嵌入 WebView 的限制 |

各行来源 K18/K19。官方还说明 plain native attachment 不能正确部分 clip，覆盖 bounds 内的 popover/dialog/menu/tooltip；需要明确在哪些 panel 打开 WebView、何时隐藏/释放与重建。**未知**：仅凭 Wry WebView 存在，未验证 Vane 的无 allow-same-origin iframe/CSP、daemon token 隔离与安全桥接。

**推断·预算边界**：混合方案的资源应计 Rust GUI + retained TS daemon + WebView 的全部相关进程 +外部 Agent（另列），不能只测 Rust main process。原生 shell + 全屏 WebView 未经数据证明并不是“纯 GPUI 内存优势”的证据。

## 8. 性能证据：能证明什么，不能证明什么

### 8.1 发现的第一方基准

- **已核实**：GPUI 官方有 realistic_ui（full refresh/cursor blink/typing/completion/scrolling）、dashboard table 等微基准源码；Kit 有 Markdown TextView scroll、table/command 等测试；Shell 有 script→snapshot、materialization/cached repaint 微基准。它们可复核源码，用于同实现版本回归。来源 G16/G17/K28/K29。
- **已核实**：Kit comparison 官方页明确 capability marks 不是性能排名；跨框架 FPS 没有共同工作负载/硬件/呈现测量，binary estimates 也不是同方法基准。不能把 README 120 FPS 目标视为空闲频率、所有复杂屏的承诺或 Vane CPU 优势。来源 K30。
- **未知**：本次检查上述官方仓库/文档及 Context7 返回来源，未找到以 Vane 等价功能、同 Agent/日志负载、同机器和同资源计数方法，对 GPUI/Kit 与 Electron 给出可采用的公平 memory/CPU 数字。这里的“未找到”限于已检查来源，不是证明网络不存在任何第三方实验。
- **已核实·禁止代替**：Zed 和 VS Code 的应用功能/扩展/后台工作不同；本次没有同功能控制实验。即使有 Zed vs VS Code 数字，也不能移作 Vane framework 因果估计。来源 Z01/G16/K30，方法学限定为本次研究判断。

### 8.2 Shell 基准文档已落后于实现

**已核实**：同一固定 Kit SHA 中出现下列冲突：

1. K24 engine.md 仍叙述 rquickjs/无 JIT，并给 M3 MacBook Pro 的旧延迟、binary/RSS 示例（包括 hello_world 67 MiB 与 shell todo 81 MiB）。这不是 Electron 对照，两个程序也不等功能。
2. K21 Cargo 已固定 quickjs-jit、quickjs-jit-runtime =0.15.0；K22 实际用 JitRuntime::builder().config(...).build()、has_jit 与 resume/suspend。
3. K25 hosting.md:158–159 明示其调优数据 predates rquickjs→quickjs-jit switch。

**结论·推断**：旧文档数字至多是历史观测，不可用于当前 Shell 开销，更不能用于“GPUI 比 Electron 少多少 MB/CPU”。本次没有重跑。也不能只看到 crate 名就断言所有平台所有执行都在 JIT；源码具有 has_jit 条件与暂停路径。来源 K21/K22/K24/K25。

### 8.3 指标口径必须一致

**已核实**：Kit FPS HUD 的 MEM 不是统一 RSS：macOS 为 ri_phys_footprint，Windows 为 GetProcessMemoryInfo.PrivateUsage（private commit），Linux 为 RssAnon；CPU/GPU 同为该进程相关采样，不能直接代表所有 daemon/browser/Agent。Windows 实现取 PrivateUsage，源码可复核。来源 K26/K27。

**推断·后续公平实验应固定的条件**（仅方案，本次不执行）：

- 同功能屏：默认 dock、同内容/长度 Markdown 编辑与 Diff、同数量列表行和 visible range、同图谱结构；等价 CJK 字体/DPI/窗口大小、动画和 GPU 策略。
- 同负载：0/2/3 个相同 Driver 或 ReplayDriver，等事件数/字节率；前台、后台/遮挡、托盘、空闲和持续流式输入分别测。
- 同构建：release、固定 SHA/features、关闭 devtools/HUD 或把其影响独立记录；预热与冷启动分开。
- 同计数：Windows 分别报告 private commit、private working set/working set、CPU time 与平均/峰值 CPU、GPU memory；按全部应用进程求和，外部 Agent 单列，避免把 shared RSS 求和当独占内存。
- 同体验：输入响应/流式展示 p95、掉帧、idle/后台 CPU、关闭 panel 后资源回收。不能为了更低占用删掉本该对齐的功能。

**推断·资源模型**：

```text
Vane 自身资源 = GUI + daemon + CLI/MCP proxies + optional Shell/WebView + caches
同机总资源 = Vane 自身 + 外部 Agents + Agents 启动的工具/构建等
```

更换 GUI 只影响其中一部分。GPUI 去掉浏览器 UI runtime 有降低 GUI 基线的架构可能性；是否抵过 TS daemon、图谱/编辑器 buffers、字体/纹理、JIT 或 WebView，仍是未知。本次不提供未实测的净节省数值。来源 K20/K21/K26/G12 与 Vane [GLOSSARY](/C:/Users/inthe/IdeaProjects/Vane/GLOSSARY.md:9)。

## 9. 供主代理采用的最小结论集合

- **已核实**：GPUI/Kit 已具备比“绘制库”更完整的原生组件覆盖；dock、列表、Editor、Diff、Markdown 可复用，明确缺口集中于 browser UI 等价、交互图谱、应用平台集成与验收。
- **推断**：首版 Rust GUI +保留 TS daemon 是可以评估的混合路径，先选需求中的组件替代而非先抽 Zed。
- **已核实**：Kit Shell 默认可能把不需要的 WebView/fast 一并引入；它不等于 Node/DOM，而且接口仍 M0。原生最小方案不必选择 Shell。
- **未知**：净内存/CPU收益，Windows 软件模式，完整中文输入和可访问性、任意产物 HTML/SVG保真、所有目标平台 WebView 与安全模型。任何采用建议应保留这些实证门槛。
- **已核实**：旧 engine.md 数据与当前 JIT 实现冲突；不可引用为当前 benchmark。不得把 Zed/VS Code 各自应用占用当同功能公平实验。

各项来源见对应章节；未进行代码实现、启动应用、性能测试、创建 issue/PR 或启动子代理。

## 10. 访问缺口与证据质量

- web.run 按任务要求尝试 search_query 与 open（官方 GitHub 地址），均空返回；无法取得网页搜索结果/可渲染 web 引文。
- GitHub 插件可用，主要证据是其读取的官方仓库 metadata、截止时间 commits、固定文件及完整 recursive tree；Context7 可用，但 snippets 只用于定位，已回到固定源码确认关键结论。
- 无法从当前 default main 的文档自动推出 12 月 25 日发布制品包含的全部内容。本笔记固定的是截至当日源码快照；Kit v1.1.0 release 时间有 API 证据，未下载/构建该 release。
- 个别猜测路径（旧 crates/ui、错误 D3D context 文件名）404，已通过完整 tree 改为真实路径；不是能力缺失证据。
- W 浏览器组件默认分支来源未固定日期，因此不以它们声称适用日“最新版本”。Mermaid v13 特例和稳定发行状态由主代理处理。
- GPUI 官方 GitHub releases 的本次前五结果是 shader 制品，未把 shader tag 当 framework version；0.3.0 结论来自 workspace/Kit pinned dependency，不声称已独立验证它是 crates.io 全局最新版本。

## 一手来源索引

K/G/Z 均已实际读取对应固定文件，W 为已读取的 default branch。每项源码 SHA 和 URL 为可复核证据；上文缩写均指这里的直接 URL。

- **K01** Kit 总览、许可证声明：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/README.md
- **K02** Kit workspace、版本和 GPUI 依赖固定：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/Cargo.toml
- **K03** Base 与 Component 依赖边界：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/docs/ARCHITECTURE.md
- **K04** Kit Apache-2.0 许可证：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/LICENSE-APACHE
- **K05** Kit facade features：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/kit/Cargo.toml
- **K06** Component 实际公开模块：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/component/src/lib.rs
- **K07** Base 实际公开模块：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/base/src/lib.rs
- **K08** Dock 文档与序列化接口：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/component/dock.md
- **K09** VirtualList 实现与 item_sizes 存储：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/base/src/virtual_list.rs
- **K10** VirtualList 使用文档：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/component/virtual-list.md
- **K11** Editor 功能与 provider 接口：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/component/editor.md
- **K12** InputBaseState IME/文本输入实现：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/base/src/input/base/state.rs
- **K13** Diff 文档、冲突选择与应用持久化边界：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/component/diff.md
- **K14** Diff 原生模块：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/component/src/diff/mod.rs
- **K15** TextView 原生 Markdown/HTML：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/component/text-view.md
- **K16** MarkdownPlugin 扩展接口：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/base/src/text/markdown_ext.rs
- **K17** 原生 HTML 子集解析：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/base/src/text/format/html.rs
- **K18** WebView 平台与叠层限制：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/docs/webview.md
- **K19** WebView README：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/webview/README.md
- **K20** Shell README、M0 状态及 DOM/Node 边界：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/shell/README.md
- **K21** Shell features 与 quickjs-jit 固定依赖：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/shell/Cargo.toml
- **K22** Shell 实际 JIT runtime 实现：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/shell/src/engine/quickjs/mod.rs
- **K23** Shell sandbox 与 DOM globals 缺省：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/shell/src/engine/quickjs/sandbox.rs
- **K24** Shell engine 文档中的旧基准：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/shell/engine.md
- **K25** Shell hosting 对历史数据的声明：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/shell/hosting.md
- **K26** FPS HUD 平台资源指标定义：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/fps/README.md
- **K27** Windows HUD PrivateUsage 实现：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/fps/src/memory/windows.rs
- **K28** Markdown 滚动微基准源码：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/base/benches/text_view_scroll.rs
- **K29** Shell 微基准源码：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/crates/shell/src/tests/benchmark.rs
- **K30** Kit 官方比较页的公平性限定：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/docs/comparison.md
- **K31** Kit I18n 和应用 locale 责任：https://github.com/longbridge/gpui-kit/blob/3f6890d576e66bb58e0d15294c7213e71d253a61/website/docs/i18n.md
- **G01** GPUI 总览、pre-1.0/MSRV/平台声明：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/README.md
- **G02** GPUI workspace 0.3.0：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/Cargo.toml
- **G03** GPUI AccessKit 官方指南：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/docs/src/app/accessibility.md
- **G04** GPUI Windows 平台指南：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/docs/src/platforms/windows.md
- **G05** GPUI Linux/FreeBSD 平台指南：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/docs/src/platforms/linux.md
- **G06** GPUI macOS 平台指南：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/docs/src/platforms/macos.md
- **G07** Windows IME 事件与错误处理：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_platform_windows/src/window/events.rs
- **G08** Windows IME 原生测试源码：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_platform_windows/src/window/tests/input.rs
- **G09** macOS 原生 IME 测试源码：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_platform_macos/tests/native/input/ime.rs
- **G10** Wayland text-input-v3 接入：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_platform_linux/src/linux/wayland/client.rs
- **G11** X11 XIM preedit/commit 接入：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_platform_linux/src/linux/x11/xim_handler.rs
- **G12** WGPU 软件 adapter 与筛选实现：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_renderer_wgpu/src/wgpu_context.rs
- **G13** 窗口 WGPU 初始化允许软件 adapter：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_renderer_wgpu/src/wgpu_renderer.rs
- **G14** Windows DirectX adapter/device 枚举：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_renderer_d3d11/src/directx_devices.rs
- **G15** GPUI 自定义 canvas/path 绘制示例：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui/examples/painting.rs
- **G16** GPUI realistic UI 微基准：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_platform/benches/realistic_ui.rs
- **G17** GPUI dashboard 微基准：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui_platform/benches/dashboard_table.rs
- **G18** GPUI Apache-2.0 原文：https://github.com/zed-industries/gpui/blob/9b5c8f975d1888f4d4c343af726f7a463d027bba/crates/gpui/LICENSE-APACHE
- **Z01** Zed 总览与主要许可证：https://github.com/zed-industries/zed/blob/653d9b9fb1201edc55902db5996e190e260f720c/README.md
- **Z02** Zed editor 许可证与依赖：https://github.com/zed-industries/zed/blob/653d9b9fb1201edc55902db5996e190e260f720c/crates/editor/Cargo.toml
- **Z03** Zed terminal 许可证与依赖：https://github.com/zed-industries/zed/blob/653d9b9fb1201edc55902db5996e190e260f720c/crates/terminal/Cargo.toml
- **Z04** Zed terminal_view 许可证与依赖：https://github.com/zed-industries/zed/blob/653d9b9fb1201edc55902db5996e190e260f720c/crates/terminal_view/Cargo.toml
- **Z05** Zed markdown 许可证：https://github.com/zed-industries/zed/blob/653d9b9fb1201edc55902db5996e190e260f720c/crates/markdown/Cargo.toml
- **W01** CodeMirror DOM view README：https://github.com/codemirror/view/blob/main/README.md
- **W02** CodeMirror EditorView DOM surface：https://github.com/codemirror/view/blob/main/src/editorview.ts
- **W03** React Flow React/CSS/browser README：https://github.com/xyflow/xyflow/blob/main/packages/react/README.md
- **W04** xterm.js browser/DOM README：https://github.com/xtermjs/xterm.js/blob/master/README.md

Metadata/快照查询：

- https://api.github.com/repos/longbridge/gpui-kit/commits?until=2026-12-25T23:59:59Z&per_page=1
- https://api.github.com/repos/zed-industries/gpui/commits?until=2026-12-25T23:59:59Z&per_page=1
- https://api.github.com/repos/zed-industries/zed/commits?until=2026-12-25T23:59:59Z&per_page=1
- https://api.github.com/repos/longbridge/gpui-kit/releases?per_page=5
- https://api.github.com/repos/longbridge/gpui-kit/git/trees/3f6890d576e66bb58e0d15294c7213e71d253a61?recursive=1

