# Phase 1 重规划发布后校验

日期：2026-12-27。状态：本地修正已同步，远端最终复验通过；原工作树未提交现场仍未确认。

## 校验结论

16 票粒度和 18 条原生阻塞边可以保留，无需合并或拆分。本次发现的是执行门控、验收追踪和现场证据缺口，均可在既有票的验收标准中补强。规划批准不代表 T02/H4b 或平台安全验收通过。

## 发现与修正

| 级别 | 问题 | 修正 |
| --- | --- | --- |
| P1 | R11 只原生依赖 R09，所需 Setup 可能先于 R10 安全验证执行 | R11 纯注册/物化可先准备；执行白名单 Setup 前必须引用对应平台和实现版本的 R10 受控启动/所有权/物理停止证据及明确授权。缺证据暂停所需 Setup，不标 ready、不派发。W12 包含 Setup 派生后代后的取消/停止。unknown 不盲目重跑。 |
| P2 | 原生 blocker 关闭可能被当作人工正向继续 | R09/R16 仅在用户依据对应版本证据明确继续后以 completed 关闭；回调/证据不足保持 OPEN/ready-for-human。R11/R14 开工引用对应代码/知识/配置版本的 T02 证据和用户决策出处，回调或结论不明不得进入执行队列。R16 后续放行同理。 |
| P2 | R04 运行期凭证的 Project 隔离未明确写入验收 | 凭证明确绑定 projectId 与 Task/Run/role/accessMode/workspaceId，服务端拒绝跨 Project；同步 Spec。 |
| P2 | 当前验收映射漏列部分已有承接的场景，延期项不够明确 | 总计划补 C2、T11 当前阶段部分、T07 最小降级；S03 补 R01/R02 声明索引；明确 C5、T11 后续票据/HTML 沙箱、S07/S08 等延期。LOCAL-DEV-ENV 补第五份权威设计文档入口。 |
| P2 | “历史工作树仍保留”超过当前证据 | 更正为旧提交与两个分支保留、原工作树 dirty/ignored 现场未确认。当前 Git 仅登记主树，已知 .t3 工作树根为空。本次未执行删除操作，不推断删除经过。 |

Setup 门槛采用操作前检查，保持已批准的原生图：R11 可先完成无 Setup 的注册/物化准备，不能据此报告完整准备验收通过；R12 仍同时依赖 R10/R11。人工阶段决策必须消费正向记录，单凭 GitHub CLOSED 状态不够。

依据为设计提交 `152314aabb92f7ed04c4dfe1a9cda703c7575131` 的五份权威文档，尤其是[主规范](../../../../Notes-sur-l-IA/Projects/Agent-console/产品架构与首版工程规范.md)的阶段决策和预先固定标准、[安全规范](../../../../Notes-sur-l-IA/Projects/Agent-console/并发隔离与工作区安全规范.md)的授权 Setup 与现场保全，以及[验收矩阵](../../../../Notes-sur-l-IA/Projects/Agent-console/多-Agent-协作与控制-首版验收场景.md)的 W12。具体变化同步到[总计划](../phase-1-realignment-plan.md)、[Spec](./spec.md)、逐票正文与[ADR-0003](../../adr/0003-workspace-isolation-and-trust-model.md)。

## 发布核验范围

通过 `gh` 实时读取旧父 #1、旧子 #2～#15、新 Spec #17 与 16 票 #18～#33，共 32 个 Issue；新 Spec 与每张票均核对完整正文、标签、状态、父子与阻塞关系。旧子核对正文、替代评论、状态原因和无关标签，旧父核对正文/评论/状态/标签/原生子关系。

修正前机械复验通过：17 个新 Issue 无重复，16 条父子、18 条依赖，无缺失/环/冗余边；14 张旧子各有唯一且精确的替代映射；31 个新建/替代 Issue 已关联当前线程。R09/#26、R16/#33 为 ready-for-human，其余新 Issue 为 ready-for-agent；当前可开始的工程票为 R01/#18、R03/#20、R07/#21。

本轮只同步 #17、#22、#26、#28、#31、#33 的正文，保留票数、标题、状态、标签及原生关系。同步前检查实时正文，遇到未知并发改动停止保护；最终从远端重新取数核对，不以编辑命令成功代替正文复验。

最终从远端重新读取全部 32 个 Issue，复验通过：六份更新正文与本地逐字一致，仍为 16 张票、16 条父子关系、18 条原生依赖、97 条验收标准和 38 条 User Stories，无重复/缺失/环/冗余边，标签及 frontier 不变。旧父 #1 的正文/状态/标签/评论/原生子关系和旧子历史正文保留，替代映射精确。旧规划原样归档与源码 HEAD 保持一致，本地 Markdown 链接及 git diff --check 通过。六个更新 Issue 均再次关联当前线程。

## 历史现场与边界

旧提交 `7093a1c3e889926f5025c1737e389c2231b53f52f9e28eafd71e92838c4def05` 可读取，`t3/task-engine` 和 `t3/verify-p1-08-tests` 均仍指向该提交。当前 `git worktree list --porcelain` 只列 `C:\Users\inthe\IdeaProjects\Vane`；`C:\Users\inthe\.t3\worktrees\Vane` 目录为空，`.git/worktrees` 登记目录不存在。原工作树绝对路径及其中未提交/忽略文件未确认，提交保留不证明这些文件仍存在。

Vane 源码 HEAD 保持 `01023b3a3ff95ecd84abaa6b7b0eb9f486247f6637975c0bb2356a08969d3214`。保留用户已有 AGENTS.md、docs/agents/domain.md 修改、历史研究与旧规划原样归档；本次未实施功能、提交/推送、改 PR #16 或执行现场删除。

本次验证的是现行设计、文档、静态源码与发布映射；未运行新架构、Windows/macOS 受管进程、真实 Agent、干净 VM、T02/H4b 验收。历史测试的 cleanup_failed/cleanup_inspection_failed 及旧 T07 时间问题未在本轮重验，不报告为已修复。

本地复验快照与纯校验脚本位于 `target/architecture-realignment/recheck/`；最终摘要为 `mechanical-verification.json`，现场证据为 `historical-worktree-evidence.json`，发布写入回执位于 `target/architecture-realignment/publication-journal.json`。可复跑 `node target/architecture-realignment/recheck/verify-publication.mjs` 核对保存快照与本地正文，刷新远端快照须另行使用 gh。
