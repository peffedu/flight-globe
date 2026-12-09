// ESLint flat config. Next 16 removed `next lint`, so `pnpm lint` runs `eslint .` directly.
import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/** D22: no HTML-string injection anywhere in src (globe.gl tooltips build DOM nodes or text). */
const noHtmlInjection = [
  {
    selector: "AssignmentExpression[left.property.name='innerHTML']",
    message: 'Do not assign innerHTML; build DOM nodes or set textContent (D22).',
  },
  {
    selector: "AssignmentExpression[left.property.name='outerHTML']",
    message: 'Do not assign outerHTML; build DOM nodes (D22).',
  },
  {
    selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
    message: 'Do not use insertAdjacentHTML; build DOM nodes (D22).',
  },
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: 'dangerouslySetInnerHTML is banned (D22).',
  },
  {
    selector: "Property[key.name='dangerouslySetInnerHTML']",
    message: 'dangerouslySetInnerHTML is banned (D22).',
  },
];

export default tseslint.config(
  {
    ignores: [
      '.next/**',
      'out/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      'drizzle/**',
      'next-env.d.ts',
      'docs/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { '@next/next': nextPlugin, 'react-hooks': reactHooks },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
      ...reactHooks.configs.flat.recommended.rules,
      'no-restricted-syntax': ['error', ...noHtmlInjection],
    },
  },
  // Only src/env.ts reads process.env (scripts/, tests and root config files may too).
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/env.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'process',
          property: 'env',
          message: "Import { env } from '@/env' instead of reading process.env (D15).",
        },
      ],
    },
  },
  // src/domain is pure TS: no IO, no React/Next, no server code.
  {
    files: ['src/domain/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/server', '@/server/*', '**/server/**'],
              message: 'src/domain must stay pure: no server imports.',
            },
            {
              group: ['@/components/*', '@/app/*', '**/components/**', '**/app/**'],
              message: 'domain cannot import UI/routes.',
            },
            {
              group: ['react', 'react-dom', 'react/*', 'next', 'next/*'],
              message: 'domain cannot import React/Next.',
            },
            {
              group: [
                'node:*',
                'fs',
                'path',
                'crypto',
                'http',
                'https',
                '@neondatabase/*',
                'drizzle-orm',
                'drizzle-orm/*',
                'inngest',
                '@anthropic-ai/*',
                'openai',
                '@/env',
              ],
              message: 'domain is IO-free.',
            },
          ],
        },
      ],
      'no-restricted-globals': ['error', 'fetch', 'process', 'window', 'document', 'localStorage'],
    },
  },
  // UI never touches DB/crypto directly.
  {
    files: ['src/components/**', 'src/app/**/page.tsx', 'src/app/**/layout.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/server/db/*', '@/server/crypto/*', '@/server/db', '@/server/crypto'],
              message:
                'UI may not touch DB/crypto directly; go through server actions/route handlers.',
            },
          ],
        },
      ],
    },
  },
  prettier,
);
