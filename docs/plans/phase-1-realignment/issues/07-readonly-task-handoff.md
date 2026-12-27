## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

用户发起 Codex 或 Replay 只读任务，处理阻塞、停止或换 Agent 后得到有证据的接续卡和唯一下一步动作。

阶段：Phase 1A-0 子1。复用范围：Runner/Session/Run 账本；不集成旧 P1-08 原地引擎。

## Acceptance criteria

- [ ] 经工作台/daemon 从 createTask 到回执闭环，仅持久化 draft/queued/active/done/canceled 五主态；恢复、重启未发、waiting_human、in_review、停止失败、pending_dispatch 按六级优先顺序派生一个主动作。
- [ ] 只读默认 0s，批量/抢占默认 5s 可撤；只重发确定未派发项，已发/未知先对账；运行准备/资源等待不新增 Task 主态。
- [ ] Task/Run/Session 与 Workspace 三模式/身份绑定落账；本票只放行 read_only 和受管 external_proposal，代码写必须等待后续平台门槛。 createTask 仅保留可空 trigger_meta_json 记录 manual/runbook/cron/hook 来源，不建设自动触发规则引擎。
- [ ] 轮次/墙钟/自动接续额度熔断；停止请求与确认停止分开；回执丢失、副作用结果未知不盲重放，旧 epoch/incarnation/要求版本反馈只审计。
- [ ] 三栏分开已核验基线/产物/命令退出码、Agent 未核验回报、未决问题/新约束；失败经验绑定源码/环境/版本，修复或依据改变允许复跑，frozenPaths 提示与真实保护等级分开。
- [ ] 明确 idle 回合不占 RunnerSlot；进程/服务占用另记，未知停止不复用原资源；通过 daemon/Replay 与真实文件验证 C4/T03/T08/T09/S05，并从实际 Run 提供 R05 的执行观测。 执行观测绑定 cwd/完整参数/成果版本/工具链/安全环境摘要与收集数量或断言，0 测试退出码 0 不算 verified；依赖/环境变化失效，补足 S03 运行侧。
