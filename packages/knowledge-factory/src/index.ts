export const PACKAGE_NAME = '@vane/knowledge-factory' as const;
export * from './discovery/index.js';
export * from './okf/index.js';
export { resolveOkfReference, type OkfReference } from './okf/paths.js';
export type { OkfConsole, OkfRelation, OkfAnchor } from './okf/console.js';

export * from './okf/bundle.js';
export * from './store/index.js';
export { directoryAnchorSource, hashAnchorLines, validateAnchor, directoryKnowledgeWriter,
  type FreshnessState, type FreshnessReport, type AnchorSourcePort, type AnchorValidation,
  type KnowledgeWritePort, type WriteBatch, type WriteBatchDocument, type WriteBatchResult, type WriteBatchPort } from './freshness/index.js';
export { openGraphQueryPort, type GraphQueryPort, type GraphNode, type GraphTraversal } from './graph/index.js';
export { directoryKnowledgeSource, type KnowledgePackDirectory } from './store/sources.js';
export { KNOWLEDGE_TOKENIZER_VERSION, type SearchBudget, type KnowledgeSearchHit, type KnowledgeSearchResult } from './search/index.js';
