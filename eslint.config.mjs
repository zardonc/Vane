import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/out/**', '**/build/**', '**/node_modules/**', '**/target/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['packages/knowledge-factory/src/**/*.ts'],
    rules: {
      // Enforce Monorepo Iron Rule #1: knowledge-factory must never reverse-depend on upper layers
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@vane/agent-gateway',
                '@vane/agent-gateway/*',
                '@vane/orchestrator',
                '@vane/orchestrator/*',
                '@vane/workbench-ui',
                '@vane/workbench-ui/*',
                '@vane/desktop',
                '@vane/desktop/*',
                'electron',
              ],
              message:
                'packages/knowledge-factory must remain 100% standalone with zero reverse dependencies on upper packages or Electron.',
            },
          ],
        },
      ],
    },
  },
);
