## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

用户选定本地干净提交后获得独立 detach 副本，任何准备断点重启都能对账，未物化完成不派发。

阶段：Phase 1A-0 子2。复用范围：既有 RuntimeStore 与 Git 工具经验；重建 WorkspacePort。

## Acceptance criteria

- [ ] 开工前引用对应代码/知识/配置版本的 T02 证据及 R09 用户明确继续记录（含出处），回调或证据不明不得进入执行队列，不能仅凭原生 blocker 已关闭开工。新增单张 workspaces 基线表，Task 可多 Workspace/尝试、Run 绑定唯一 Workspace；单行 lastOpId/phase/ownerEpoch/payload CAS，未收敛旧操作不被覆盖，不另建 operations 数据库。
- [ ] 仓外短根与 .meta sidecar 明确登记/可发现，路径预约锁稳定；叶子创建前不写 marker，未知/替换/离线目录不接管。
- [ ] 意图→稳定实体占用→短 GitCommonLock add --detach --no-checkout 注册→锁外物化/白名单且已授权 Setup→CAS ready；执行 Setup 前必须引用对应平台和实现版本的 R10 受控启动/所有权/物理停止证据，缺证据只可先完成纯注册/物化并暂停所需 Setup，不标 ready、不派发、不报告完整准备验收通过；Setup 结果 unknown 时保全对账，仅确定未执行或有已核验幂等契约才续跑；DB 短事务内不扫描/Git/IPC/等待锁。
- [ ] 受管 Git 命令关闭自动 gc/maintenance，基线/运行挂 refs/vane/*，运行期不建 heads 分支；确认已有本地提交，不暗切远端。
- [ ] 当前只支持选定干净普通仓；WIP、unborn、submodule/LFS/filter/sparse/冲突和不明链接明确只读/提案降级；独立可变依赖和 DB，不链接主仓可写 node_modules。
- [ ] 工作台显示实际 cwd/基线/准备阶段，IDE 打开实际副本；W01/W02/W06 与 W12 的当前阶段准备侧断点可复现，包含授权 Setup 派生后代后的取消/停止，引用 R10 对应平台证据，失败保留现场。
