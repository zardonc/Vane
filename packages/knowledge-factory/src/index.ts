export const PACKAGE_NAME = '@vane/knowledge-factory' as const;
export * from './discovery/index.js';
export * from './okf/index.js';
export { resolveOkfReference, type OkfReference } from './okf/paths.js';
export type { OkfConsole, OkfRelation, OkfAnchor } from './okf/console.js';

export * from './okf/bundle.js';
