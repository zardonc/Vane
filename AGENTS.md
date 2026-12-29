## Agent skills

### Issue tracker

Issues and specs live as GitHub Issues in `zardonc/Vane` (managed via `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

### Design alignment

开发、设计及拆分任务前，参考 [LOCAL-DEV-ENV.md](LOCAL-DEV-ENV.md) 中的设计文档指引，使方案与任务验收标准与现行设计对齐；遇到冲突或未明确事项时，提示并确认后再推进。

## Development workflow

Before invoking development dependencies or collecting large tool outputs, consult [LOCAL-DEV-ENV.md](LOCAL-DEV-ENV.md) when present and follow its requirements. In a linked worktree without it, use `git worktree list --porcelain` to locate the primary checkout and read its copy when present.
