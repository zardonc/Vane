## Parent

Phase 1 架构调整：跨 Session 复用与安全双副本（Phase 0 + 1A-0） #17.

## What to build

用户通过同一套四面板工作台打开项目、检查环境并检索知识；所有客户端由同一鉴权守护进程服务。

阶段：Phase 1A-0 子1。复用范围：#8 的 WAL+FULL 账本；工作台与 desktop 现为占位。

## Acceptance criteria

- [ ] 按 DataDir 持已验证 OS 文件锁确保唯一数据库写者；账本 WAL+FULL，macOS fullfsync，非空账本升级保持已有记录；缓存与运行账本分开。
- [ ] 公开 HTTP/WS/MCP 仅绑 127.0.0.1，校验 Host/Origin；管理凭证与 projectId + Task/Run/role/accessMode/workspaceId 作用域凭证分开，服务端按已绑定项目身份拒绝跨 Project 访问，Worker/只读凭证不能审批或跨身份访问。
- [ ] 实现标准 Streamable HTTP /mcp 与早期 TS stdio 薄桥，能力探测决定传输；凭证限制落盘权限并从日志/证据脱敏，登录 Shell PATH 有超时兜底。
- [ ] 同一 React workbench-ui 的固定四面板可打开项目、显示预检/Doctor、搜索知识与排除原因；后续桌面复用同套组件，不另建验证 UI。
- [ ] 活跃 UI WS 保活；无托盘/活跃 UI/Run 满 15 分钟退出，explicit_shutdown 阻止自动唤醒；冷启动并发不能重复写者。
- [ ] 通过真实 daemon 与客户端公开面验证 T01/T05/T11 的本阶段断言、鉴权越权、断线重连与迁移；不以内部函数 mock 替代单写者证据。
