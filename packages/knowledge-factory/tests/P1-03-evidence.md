# P1-03 / zardonc/Vane #4 implementation receipt

Date: 2026-12-25. Prepared branch: `t3/knowledge-index-search`.
Verified clean starting HEAD and latest local `feat/phase-1-foundation`:
`4d39cf12125932bac352255928026e997f10d3be3f976dc99c6d3cfb9d65b653`.

Applied `C:/Users/inthe/.agents/skills/tdd/SKILL.md`, `tests.md`, and `mocking.md`.
The user had already approved the public knowledge-index/search seam with real
temporary SQLite and the deliberate external metadata fixture boundary. Tests
call package-entry APIs; there are no private-method or graph-propagation tests.

## Observed vertical red-green cycles

Every cycle used `pnpm --filter @vane/knowledge-factory test`.

| Slice | Observed red | Green after minimal slice |
| --- | --- | --- |
| External persistence and case-sensitive key | `openKnowledgeIndex is not a function` | 12/12 package tests |
| C6 Chinese/English/code/path recall | `index.search is not a function` | 13/13 |
| ICU mismatch from external real SQLite fixture | Expected `icu`, updated 1; received null, unchanged 1 | 14/14 |
| Duplicate normalized input / atomic old recall | Expected refresh to throw; no error | 15/15 |
| Read-only directory source and external-cache guard | `directoryKnowledgeSource is not a function` | 16/16 |

The initial C6 red was masked by Windows EPERM during cleanup of an open DB;
cleanup was moved into a reliable finally-close boundary and rerun to capture
the actual missing-search failure. No implementation was added before that red.

Regression extensions on the same approved seam verify tokenizer metadata mismatch,
incremental skip/change/delete, cross-pack and case-sensitive keys, nonconcept
transitions, unresolved relations, deterministic deduplication, FTS-only word
recall, literal punctuation precision, bounded scans and failed-source rollback.
The final package suite contains 20 tests (11 inherited + 9 index/search cases).
The inherited root suite contains 43 tests; these 9 cases bring it to 52.

Required verification completed successfully: package tests **20/20**, root tests
**52/52** across 7 files, `pnpm run typecheck`, `pnpm run lint`, `pnpm run build`,
`git diff --check`, and the safe `demo:search` command, all exit 0.
The root suite retained the existing gateway/probe and scaffold tests.

## Demo evidence

`pnpm --filter @vane/knowledge-factory demo:search` completed successfully using
only its own temporary Markdown corpus/cache. Observed ICU `78.3`, tokenizer
`zh-CN-word-unicode61-v1`, initial updated 2, unchanged refresh `0/2/0`, and ICU
rebuild `2/0/0` with reason `icu`. Every query below returned `[demo, sample]`:

- `知识`, `工厂`, `据库`, `implementation`, `C++`, `a_b`
- `C:\src\知识库\a_b.cpp`, `/usr/local/知识库/a_b.cpp`

`sourceShaUnchanged: true`; corpus digest:
`6eaed6eec6207e5e86a50f5975aa28c6766400fc2feeca3600747bd34a1641f4`.
The demo asserts these expectations and removes its disposable corpus/cache.
User acceptance of the merged implementation remains the parent's next gate.

## Scope and handoff

Public API/docs: `src/index.ts`, `src/store/index.ts`, `src/store/README.md`,
`src/store/sources.ts`; search implementation/demo: `src/search/`.
Five logical cache tables, actual source hashing and transactional metadata rebuild,
no source writeback or reverse dependencies. Package changes add only the
`demo:search` script; all dependencies were already present and the lockfile is
unchanged. No orchestrator/gateway/root configuration changes or #5 APIs.

Known limits: explicit row/query/result budgets constrain recall; no time/byte
budget or P1-04 performance claim. Unknown/corrupt schema migration, filesystem
race hardening and source watchers are not implemented. Custom disk source ports
must report protected project roots and complete snapshots; omission is deletion.
Windows sandbox helper was missing; authorized command escalation was required.
No new unresolved product direction or blocker question remains.
