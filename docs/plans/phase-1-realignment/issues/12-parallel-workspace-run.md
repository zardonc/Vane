## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

两个独立副本能并行执行代码任务，同副本的新写方在旧写方未确认停止时被拒绝；等待原因可解释。

阶段：Phase 1A-0 子2。复用范围：Runner/Session 及新只读状态机，不使用原地路径锁执行器。

## Acceptance criteria

- [ ] 首次代码写确认实际目录/基线/写边界，经预约和 finalize 双 CAS 后受控启动；Run 与 owner epoch/incarnation、实际 Workspace 全程绑定。
- [ ] 只协调 RunnerSlot/GitCommonLock/VerifySemaphore/TargetRWLock；请求有 ownerToken/deadline/abort，写者优先、取消移队、release 幂等，旧 owner 不释放新许可。
- [ ] 禁止升锁、嵌套互等、持 Git/目标锁等模型/Verify/子任务；idle 回合不占 Runner，常驻进程/服务仍计 Workspace/预算。
- [ ] 动态端口仅支持适配器真实 bind 0 回报端口/实例/readiness；不支持或旧服务活/unknown 时明确失败，测试 DB/依赖独立。
- [ ] 同副本未决恢复/外部 HEAD/目录漂移保全并拒绝接管，其他独立副本可继续；不以副本隔离宣称业务无冲突或任意 Agent 真沙箱。
- [ ] 经工作台/daemon+Replay 和受管进程验证 C2/C4/T08/T09/W01/W02/W03/W08；同时报告真实执行重叠、等待/停止日志及主文件/index 摘要。
