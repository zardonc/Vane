## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

用户检索到带来源与排除原因的知识；过期、未知、歧义或未批准的内容不会默认进入下一次任务。

阶段：Phase 0。复用范围：#4、#5 的 FTS5、分词、精确 LF 哈希与图遍历。

## Acceptance criteria

- [ ] 复用现有公开检索/复检入口；L2 和显式挂载 L3 的默认结果统一要求 stable+fresh，L1/draft/deprecated/stale/unknown/updating 默认排除，显式查看保留风险标记。
- [ ] exactLfSha256 保留缩进与空行；CRLF/LF 等价，缩进变化 stale，重定位多解 unknown，超过 5 跳受影响节点 unknown，stale_after/上游失效不被锚点相同覆盖。 无锚点规则卡须显式确认内容/挂载快照基准并复检已声明来源/环境依赖；缺基准/依赖不明 unknown，不由 stable 或人审生成执行 verified，pitfall 绑定适用源码/环境证据。
- [ ] 旧 sha256 可作为已验证的精确 LF 基准兼容读取；缺少可确认基准不猜 fresh，不批量改写用户 Markdown。
- [ ] L3 挂载快照变更先预览确认，pack_id 隔离同名条目，显式 overrides 生效；实际 Workspace/源码版本不同分别复检。
- [ ] FTS5 unicode61、既有 TS 分词和受限字面回退验证中文短词、C++、a_b；分词/ICU 元信息变化可重建派生索引，报告 C6 Recall@K/p95，未测不填数字。
- [ ] 在派生索引增加声明级 project_facts，公开 lookup_facts 返回来源/依赖与 declared 等级，依赖变化失效；运行观测仍由后续 L0 Run 证据补入，缓存可重建。
- [ ] C1/C6/S02 通过；检索缓存可删重建，运行事实与审批记录不能混入可丢缓存。
