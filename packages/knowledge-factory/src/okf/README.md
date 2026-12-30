# OKF parsing and read-only project discovery

The public package entry exports `parseOkfDocument`, `parseOkfBundle`,
`resolveOkfReference`, and `discoverProject`, plus their readonly input/output types.
The parser has no indexing, initialization, or write-back. The library has no
reverse dependencies. External indexing/search now has a separate public API,
documented in `../store/README.md` (P1-03).

## Confirmed schema

- `type` is the only required concept field; arbitrary nonempty type names are accepted.
  Missing/null/empty `status` becomes `stable`. Unknown status is preserved, warned,
  and excluded from current knowledge and default inline injection.
- Concept keys are `[packId, bundleRelativePathWithoutMd.normalize('NFC')]` and strictly case-sensitive.
  Original protocol `conceptId` and filesystem `relPath` remain unchanged. The external
  index uses the logical key; canonically equivalent documents in one pack are rejected.
  Reserved `index.md`/`log.md`, dot paths, assets, and documents without `type` have
  `conceptId: null`. Duplicate normalized identities within one pack are errors;
  equal paths in different packs have distinct keys.
- Top-level `superseded_by` and relation targets use OKF URI-reference resolution:
  a leading `/` means bundle root; other paths use the containing document's directory.
  Resolve first, normalize second, and remove `.md` last. Percent-encoded names are
  decoded; fragments/query components do not change the target file. URI schemes,
  network references, and paths outside the bundle are external and are never read.
  Protocol identifiers are independent of Windows filesystem lookup and case collisions.
- `x_vane` is the current extension; `x_console` remains readable. The public
  `document.console` property retains its existing name. Non-overlapping fields are
  combined and equal shared fields are accepted. Conflicting shared fields are omitted
  from normalized metadata, warned, marked `conflicted`, and disable inline eligibility;
  indexed freshness remains `unknown` even when a source anchor matches. Both original
  mappings remain intact. Invalid extension mappings also prevent eligibility.
- `x_vane.relations` is a list of `{type, target}`, with `type` equal to
  `depends_on` or `derived_from`. The original target and fields remain in frontmatter;
  normalized targets are discriminated `concept`, `asset`, `external`, or `invalid` values.
- `x_vane.anchors` accepts `{path, lines, exactLfSha256, trimmedSha256?, headLine?, tailLine?}`.
  Legacy `{path, lines, sha256}` remains readable. The normalized `sha256` compatibility
  property carries the exact LF baseline; original hash/hint fields remain available.
  Conflicting exact/legacy baselines are rejected and prevent inline eligibility.
  `lines` is `[start, end]`,
  positive safe integers, 1-based inclusive, with `end >= start`. SHA-256 is 64 hex
  characters. Paths remain source references; parsing neither reads nor verifies anchors.
- `x_vane.applies_to` accepts a nonempty string or list of nonempty strings and is
  exposed as `console.appliesTo`; `overrides` is retained as an explicit nonempty
  shared-concept reference. Parsing does not activate a shared mount or write permission.
- `x_vane.entry_node` is boolean. Its exact Markdown body must be at most
  **4096 UTF-8 bytes** for default inline injection. Oversized bodies remain intact
  and parseable, emit `entry-node-budget-exceeded`, and have
  `console.defaultInlineEligible: false`. There is no truncation or budget override.
  Nonconcepts, deprecated concepts, and unknown statuses are also ineligible.
- `x_vane.layer` retains the producer value (for example `L2`); this parser adds
  no required layer field or new vocabulary. No `synced_hash` field is required.
- `document.trust` reports producer-declared OKF trust independently of lifecycle.
  Only valid verification events at or after `generated.at` contribute to current
  trust; absent generation permits valid events, and an invalid/unknown generation
  timestamp cannot carry old review forward. A bare verification mapping is supported.
  Historical events remain in original frontmatter. This advisory trust does not prove
  that a Vane command ran or provide write authority. The index additionally binds
  observed producer reviews to the exact source hash: source changes retire old
  events, while new review events may contribute advisory trust. This observation
  survives refresh/reopen and derived metadata rebuilds, and never rewrites source.
  Deleting the cache discards this observation; pure parsing still reports only
  producer declarations, not confirmed execution or a historical change audit.

## API behavior

`parseOkfDocument({packId, relPath, source})` takes UTF-8 text or bytes, with a
bundle-relative POSIX file path. It retains exact `source`, `rawFrontmatter`, and
`body`, plus SHA-256 of the original UTF-8 bytes. Parsed metadata and results are
recursively frozen. Original source is authoritative for lossless preservation,
including formatting/comments and unknown fields at every level; no serialization occurs.
Large integers retain precision as bigint; safe integers are ordinary numbers.

Exact `---` delimiters and YAML 1.2 core mappings are validated with `yaml@2.9.1`.
Duplicate keys, malformed YAML, unsupported tags, invalid UTF-8, and paths escaping
from the bundle are errors. Unknown extension fields are preserved. Invalid known
extension entries are warned and excluded only from normalized relations/anchors.
Unmarked Markdown returns a nonconcept result with its body intact.

`parseOkfBundle({packId, documents})` parses caller-supplied sources and resolves
replacement chains within that pack. `replacements[id]` contains `state`, `chain`,
and a pack-scoped `target` or null. Missing targets, cycles, assets, invalid references,
and external targets have explicit outcomes and warnings. No disk access occurs.

`discoverProject(projectPath, port?)` returns a `ProjectPreflightCard` in
`sidecar-read-only` mode. The default read-only adapter discovers existing top-level
README variants, docs directories, AGENTS.md/CLAUDE.md, and okf-pack.yaml, preserving
actual filename case. It does not follow symlink entries or parse the manifest.
Git uses `--no-optional-locks` and `GIT_OPTIONAL_LOCKS=0` to avoid index refresh writes. It disables repository fsmonitor hooks and untracked caches for these reads.
`git.isRepository` is true/false/null (null means unavailable, accompanied by a warning).
Directory inspection errors reject rather than silently presenting an empty project.
`ProjectDiscoveryPort` permits read-only dependency injection; it exposes no write API.

## Validation and manual demo

P1R-01 implements compatible import, NFC logical identity, explicit link/alias rejection,
read-only dirty/non-Git intake, and declared project facts with source/dependency hashes.
New explicit documents with extension metadata use x_vane; legacy imports remain unchanged.
Windows validation and remaining macOS evidence are recorded in `../../tests/P1R-01-evidence.md`.

Run from the repository root:

```powershell
pnpm install --frozen-lockfile
pnpm --filter @vane/knowledge-factory test
pnpm --filter @vane/knowledge-factory demo:okf
pnpm run typecheck
pnpm run lint
pnpm run build
pnpm test
```

The demo creates and deletes its own temporary Git repository. It requires Git,
accepts no project-path argument, and outputs `gitClean: true`,
`sourceShaUnchanged: true`, a resolved replacement chain, discovered paths, and a
4098-byte entry with inline injection disabled. No external Agent/model is required.
The public discovery test additionally compares every fixture file, including the
Git directory/index, before and after inspection. Another fixture verifies that a configured fsmonitor hook cannot run and write during discovery. User project files are not used.

Red-green evidence is retained locally under `target/p1-02/`: type-only parsing,
unknown-field/YAML-core preservation, URI resolution, entry/anchor schema, pack
replacement chains, syntax rejection, external traversal, discovery unknown state,
and invalid extension eligibility. The initial discovery tracer verifies a clean Git
fixture without target writes. No index/search/freshness initialization is tested here.

Primary schema source: OKF v0.3 `SPEC.md`, commit
`dfef2d1572aba0f9a1b7d305f6cf02836b62cce1`, sections 3, 4, 5.4, 6 and 11.
The console extension shapes and byte-budget behavior are user-confirmed Vane schemas.
