## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

守护进程和人工知识落盘在同用户跨实例下获得可靠 DataDir/Target 锁；只读价值验证只等待这组最小系统能力。

阶段：Phase 1A-0 最小系统前置。复用范围：新建同一个最终 vane-mcp 的必要子命令，不引第二个 helper。

## Acceptance criteria

- [ ] 唯一 vane-mcp 二进制的结构化子命令提供 Windows LockFileEx 与 macOS flock；DataDir/Target 的规范化逻辑键与物理身份/别名核验明确。
- [ ] 同 DataDir 跨桌面会话只能一个 daemon；不同 DataDir 对同目标协作读写互斥，非 busy 权限/I/O/不支持错误暴露，不降级进程内 mutex 或 wx 锁文件。
- [ ] 锁文件持久存在，不因年龄删除；句柄有明确 owner/释放协议且不无序继承给 Agent；helper 死亡不等同旧写方已停止。
- [ ] CLI 协议带 operationId、deadline、取消和结构化错误，凭证不进参数日志；不引 N-API、第二原生程序、Rust 调度器。
- [ ] Windows/macOS 真实多进程夹具验证并发、权限错误、别名碰撞、owner 死亡与受控释放；本票不宣称 Job/进程组或代码写已通过。
- [ ] 该最小锁前置已获本轮设计批准，按此顺序实施；完整桥/冷唤醒/portable 分发仍为 Phase 1A，当前二进制保持相同名称和职责边界。
