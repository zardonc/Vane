## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

用户派单前能看到选入知识、事实、预算与排除理由；相同有效快照生成稳定的可控输入。

阶段：Phase 1A-0 子1。复用范围：既有 FTS5/公开知识入口与 TaskBrief 概念。

## Acceptance criteria

- [ ] 通过 daemon 的上下文预览入口与 Context Pill 展示 Tier 层级、命中/排除理由、Pin/Mute、字节及可获得的 Token；未复检内容不默认注入。
- [ ] 复用 Phase 0 已有 declared project_facts 索引，在预览里展示显式脚本/配置路径和锚点反向索引；打开项目不执行脚本，不扩成 Repo-Map。
- [ ] 配置声明只能标 declared，不能凭文件名或孤立退出码生成 observed/verified；来源/依赖变化即失效，定义 Run 证据所需的目标/收集数/版本/环境字段，实际运行分级由 R06 补入。
- [ ] Tier 0 固定同权限工具档；Tier 1 按稳定 ID 排序/统一 LF；Tier 2 独立预算；Tier 3 放目标、实际 cwd/基线、动态约束/接续；知识改变优先更新，不能为缓存沿用旧规则。
- [ ] 相同知识/工具档/实际源码核验结果的 Tier 0～1 字节一致；Vane 段摘要与驱动/厂商可见输入分别记录，未知缓存不记 0、不承诺最终模型前缀。
- [ ] C1/S01/S02/S03 的声明与组装侧通过；未来执行观测经 R06 的实际 Run 证据进入同一可重建事实索引，本票不等待尚未实现的派单链。
