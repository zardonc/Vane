## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

用户已安装的新版外部 CLI 通过能力握手接入，水位未知时按轮数安全轮换，不因版本上限或累计 Token 被误拦截。

阶段：Phase 1A-0 共用基础。复用范围：#2、#6、#7、#8 的协议样本、Replay、Doctor、驱动与 Session 管理。

## Acceptance criteria

- [ ] 移除 Doctor 的版本上限放行政策；版本仅作为证据，最低必需命令/真实握手决定可用性；模拟高版本、新字段/事件及可选能力缺失均不破坏核心派单。
- [ ] Driver/Replay 控制身份纳入 workspaceId、ownerIncarnation、runId、runEpoch、可选 expectedTurnId 和 requirementRevision；旧身份事件只审计，支持安全点交接降级。
- [ ] 只用可靠 currentContextTokens 判断瞬时水位；不支持者使用 maxSessionTurns，累计输入/输出/估算量不冒充当前窗口；compact 不自动等于超阈值。
- [ ] Session 仍强绑唯一 Task/Runner；tainted、换 Runner、手动重置、会话丢失或真实阈值轮换；Librarian 每次新 Session，同一轮换事件幂等。
- [ ] 能力探测选择 HTTP MCP 或 stdio 薄桥；Replay 无真实 Agent 请求；可见/不可见缓存指标分别记录，缺失 null/unknown，累计事件不重复求和。
- [ ] 通过现有 AgentDriver/Replay/Session 公开契约验 T05、C4 的驱动侧与 S01 的统计边界；保留有用真实录制，标版本和平台范围。
