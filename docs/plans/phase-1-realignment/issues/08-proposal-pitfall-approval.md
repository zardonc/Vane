## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

Worker/Librarian 在仓外提出知识或踩坑修改，用户一次审阅批准后安全落盘并在下一次派单可见。

阶段：Phase 1A-0 子1。复用范围：单文件 writer、CAS 思路及 L1/索引；替代工厂批次权限入口。

## Acceptance criteria

- [ ] flag_observation 与驳回速记先入 L1；Worker 可 propose_knowledge_patch，Librarian 每次新 Session；Agent/只读 MCP 不直接审批或写知识包。
- [ ] 正式初始化所有选项默认关闭；用户自选仓内/仓外知识包、手动生成快卡提案和非破坏性 Agent 指令受管区段同步，均走同一 Diff/审批/Target 锁入口。
- [ ] 工作台 Diff 展示正文、适用域、目标/基线摘要与证据；统一审批 CAS 绑定 ExecutionIdentity、artifact/targetDigest/approvalRequestId，掉包/目标变化拒绝，重复批准幂等。
- [ ] 编排器持 Target 锁并在 attention_items 写单项持久 intent、完整原件备份与 old/new/type/mode 进度；knowledge-factory 用临时文件同步后单文件原子替换。旧工厂级批次权威入口退出，未决历史批次先保全，不随缓存删除。
- [ ] 子1只开放单文件批准与写入/索引断点恢复：old/new/其他状态区分未写/已写/冲突，外部编辑保全，索引失败显示未生效并可重建，未决目标门控；不声称覆盖跨文件/跨包 C3。
- [ ] pitfall 按 applies_to 和来源/失效依据召回，同域互斥卡不同时自动注入；同 concept/base 下只有内容摘要相同才去重，不同 patch 保留备选。
- [ ] 本票验证单项 C3/C4/T03/S04 与 S06 的内容去重侧；未批准前旧卡不退役。新旧两文件替代链及其恢复由 R14 完成，完整跨包批次/主目录落盘留 Phase 1A。
