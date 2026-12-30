# P1-02 implementation evidence

Base: `4c14aed158f5ae52ec9aa677b10104ccad78e338e95c0d7d94845b81a677cf93`
(`feat/phase-1-foundation`, M0 plus integrated gateway contracts). Worktree started clean.
Branch: `t3/okf-parser-discovery`. Scope: issue #3 only; no downstream initialization,
index/search, gateway, orchestrator, root package/config edits, push, PR, or issue closure.

The approved TDD seams are public OKF parsing and read-only ProjectPreflightCard discovery.
The TDD skill plus tests/mocking guidance was read; fixtures use real temporary Git repositories.
Local full logs are retained under `target/p1-02/` (ignored; no credentials or model calls).

| Slice | Observed red | Green behavior |
| --- | --- | --- |
| 01 discovery | Public API absent | Existing project discoveries, every file including Git index unchanged, clean status |
| 02 type-only | Public parse API absent | Arbitrary type, default stable, pack-scoped key, literal original SHA |
| 03 lossless/core | YAML value/immutability mismatch | Unknown nested fields, YAML 1.2 numeric/date/boolean semantics, exact large integer, frozen data |
| 04 paths | Replacement absent | Relative/root URI targets, case preserved, non-deprecated warning |
| 05 console | Budget/anchors absent | Inclusive anchors, 4096 bytes eligible, 4098 bytes warning and ineligible, no truncation |
| 06 bundle | Public bundle API absent | Per-pack replacement chains and distinct equal paths across packs |
| 07 syntax | Unsupported YAML tag accepted | Exact delimiters, mapping validation, duplicate/tag rejection, nonconcept classification |
| 08 external | Encoded escape classified as asset | External references/escapes, cycle and missing outcomes |
| 09 unknown Git | Failure incorrectly reported as false | Unknown/null plus warning, no symlink-entry following |
| 10 invalid extensions | Nonconcept entry incorrectly eligible | Raw invalid entries preserved, normalized warnings, inline ineligible |
| 11 fsmonitor | Configured hook wrote a marker | Repository fsmonitor disabled for inspection; no hook writes |

The original slice 08 test used an unquoted percent-prefixed YAML value; that invalid
fixture was corrected to a quoted URI, then a real `asset` versus `external` assertion
failure was reproduced before the fix. Slice 09 was already present when reproducing
slice 08; the final combined green log proves both fixes. No claim that invalid-fixture
failure alone proves encoded traversal behavior.

Dependency: directly declared `yaml@^2.9.1`, verified installed version 2.9.1. The
parent authorized the necessary update. Lockfile diff adds exactly ten lines: only
knowledge-factory's importer plus yaml package/snapshot. Opportunistic unrelated
optional-peer rewrites were discarded, and frozen installation succeeds.
Gray-matter and all prior dependencies remain; there are no broad upgrades.

Current primary contract: pinned OKF v0.3 SPEC commit
`dfef2d1572aba0f9a1b7d305f6cf02836b62cce1`, read via GitHub API.
Context7 provided YAML/gray-matter docs; the YAML 2 API/options were cross-checked with
current official YAML documentation and installed 2.9.1 declarations. Unknown source
fields/comments/bytes are retained without serialization. User-confirmed console
schema appears in the glossary, P1-02 plan, API README, and GitHub issue #3 body.

Verification commands and safe temporary-repo demo are documented in
`packages/knowledge-factory/src/okf/README.md`. The demo outputs clean Git status,
unchanged original SHA, resolved replacement, and disabled oversized entry injection.
Filesystem case collisions and anchor verification remain separate from protocol
parsing; no host file lookup of replacement/relations is performed by this API.

Final validation on 2026-12-25: frozen installation, package tests **11/11**, root tests
**43/43** across 6 files (including existing gateway suites), root typecheck, lint,
build, safe demo, and git diff check all exited 0. Root tests took 18.92 seconds.
All implementation files are below 500 lines and functions below 50 lines; readonly
ports expose no writes, and lint enforces zero reverse imports. The fsmonitor regression
was added during final review and the complete checks rerun after its fix.
