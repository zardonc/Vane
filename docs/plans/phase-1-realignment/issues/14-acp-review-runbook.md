## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

用户用 Codex/ACP/Replay 在仓外并行盲写提案，并在有限审校轮次内提前收敛或交人工裁决。

阶段：Phase 1A-0 子2。复用范围：已实现 AcpDriver、独立 Session 与审批提案链。

## Acceptance criteria

- [ ] 开工前引用对应代码/知识/配置版本的 T02 证据及 R09 用户明确继续记录（含出处），回调或证据不明不得进入执行队列，不能仅凭原生 blocker 已关闭开工。复用 AcpDriver 的宽容协议适配，按实测 HTTP/stdio 能力接入同一鉴权 MCP；无瞬时水位按轮数，不扩版本上限。
- [ ] 静态 Step 展开独立 Task/Session/受管产物目录，使用已冻结依赖产物，不持父 Runner 槽等子任务；不建事件/条件流引擎。
- [ ] 2～3 Agent 并行盲写，ReviewLoopStep 用 structured_gate 解析 verdict；首轮全通过提前结束，满两轮未收敛转 arbitration_required/in_review。
- [ ] 内部轮次不逐小步打扰人工；最终人审/CAS/知识落盘复用 R08，不伪造通过或跳过旧版本/产物/目标校验。
- [ ] Librarian 新卡/旧卡替代对在同一个目标包按持久批次逐项落盘；获批前旧卡不退役，批准后 deprecated+superseded_by，新旧更新间中断按 old/new/冲突恢复。保留不同 patch 备选，环/断链有界 unknown，验 S06 全部替代链行为。跨包30文件与主目录批次仍为 Phase 1A。
- [ ] 真实 ACP 冒烟与 Replay 的 T05/T12、C4、S06 验证分开报告；缺本机 Agent 或认证标未验证，不用 Replay 证明真实兼容。
