## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

代码任务停止后得到完整可审成果和绑定版本的干净分支/补丁；失败、未知归属或新增未冻结内容保留现场。

阶段：Phase 1A-0 子2。复用范围：字节哈希、单文件安全 IO 与统一审批；弃用原地 snapshot 恢复。

## Acceptance criteria

- [ ] 旧写方确认停止且仍持 Workspace 锁后，在底座外构造完整 baseline→result 私有 index/树/commit，包含未提交/未跟踪、二进制、删除/重命名、模式；排除受控配置/控制/ignored，失败或外部续写保全。
- [ ] artifact manifest 绑定 baseline/result、实际目标、需求/身份与文件摘要；审批掉包/旧版本反馈不能改变验收状态，三栏接续引用核验成果和命令退出码。
- [ ] 干净交付在候选环境重放并验证实际目标结果，再短锁 CAS 创建唯一分支；不覆盖 checkout ref，不把文本 apply 成功当运行验证通过。
- [ ] 结果不能独立重放则保留成果/带基线 patch，按显式交付契约待审，不误报 done；当前不实现 WIP 采集或主目录快捷 apply。
- [ ] 7 天仅标 cleanup_pending；只有显式授权、身份/backlink/sidecar/成果可达/当前磁盘和进程全部核验才受控注销回收；外部副本/未知/新改动/共享基线及用户分支保留，不执行全仓 prune。
- [ ] 验证 C4/T03/W01/W10/W11 的干净仓阶段断言与分支碰撞、冻结中断/失败；W04/W05/W07/W09 完整 WIP/主目录链移到 Phase 1A。
