## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

代码写任务在启动前已有可发现 owner 与进程身份，停止后能确认实际受管写方及服务退出。

阶段：Phase 1A-0 子2 写能力前。复用范围：驱动 supervisor/控制契约的可用协议部分。

## Acceptance criteria

- [ ] 在同一个 vane-mcp 扩展 RuntimePlatformPort 子命令；Windows 挂起启动、先 Job 绑定后放行，KILL_ON_JOB_CLOSE/禁 breakaway 并验证嵌套 Job/后代；macOS 受管进程组/出生身份与逃逸服务核验。
- [ ] starting intent 与 PID/出生时间/bootId/incarnation/owner 可发现记录先于写指令放行；记录失败终止未放行进程。
- [ ] fence 派发/旧回执→优雅中断→有界升级→确认后代/服务实际退出；裸 PID、taskkill 返回、代理断线或租约超时不能替代物理停止。
- [ ] 旧 Agent 幸存、PID 复用、绑定失败、权限错误和 unknown 都拒绝同实体接管/清理，不误杀无关进程；可保全并转其他独立副本。
- [ ] 报告 os_sandbox/cooperative/host_proxy_check 的真实能力，Git metadata 只读与 CLI 暂存依赖预检；不支持沙箱不伪装成功，停止原语未验证则不开代码写。
- [ ] 以真实多进程/驱动公开契约验证 W08 和 W12 平台侧/C2 的保证边界；子1可并行推进，完整写放行仍受 R09 决策约束。
