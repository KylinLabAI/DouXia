import js from '@eslint/js'
import tsParser from '@typescript-eslint/parser'
import tsPlugin from '@typescript-eslint/eslint-plugin'
import vuePlugin from 'eslint-plugin-vue'
import globals from 'globals'

// Flat config for the repo-wide `npm run lint` gate (ESLint 9). Scope mirrors
// the historical script (.ts/.vue app code + node tooling scripts); generated
// output and the hand-written .cjs test runners are out of scope.
export default [
  {
    ignores: [
      'out/**',
      'dist/**',
      'build/**',
      'node_modules/**',
      'vendor/**',
      'test-results/**',
      'playwright-report/**',
      '**/*.cjs'
    ]
  },

  js.configs.recommended,

  // TypeScript — main / preload / renderer / tests / build configs.
  {
    files: ['**/*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
      globals: { ...globals.node, ...globals.browser }
    },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      // The TypeScript compiler owns undefined/unused analysis; the JS rules
      // false-positive on type-only imports, enums and declaration merging.
      'no-undef': 'off',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }
      ],
      // Existing code predates these; keep them visible without failing the gate.
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-require-imports': 'warn'
    }
  },

  // Vue SFC — the plugin's flat/recommended wires vue-eslint-parser; the TS
  // parser handles <script lang="ts"> bodies.
  ...vuePlugin.configs['flat/recommended'].map((config) => ({
    ...config,
    files: ['**/*.vue']
  })),
  {
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: { parser: tsParser, ecmaVersion: 'latest', sourceType: 'module' },
      globals: { ...globals.node, ...globals.browser }
    },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      // <script setup> exposes top-level bindings to the template, which the
      // unused-vars rule cannot see.
      'no-unused-vars': 'off',
      'no-undef': 'off',
      'vue/multi-word-component-names': 'off',
      'vue/no-v-html': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn'
    }
  },

  // Node tooling scripts (launchers, icon builders, dev helpers).
  {
    files: ['scripts/**/*.js', 'scripts/**/*.mjs'],
    languageOptions: { globals: { ...globals.node } }
  }
]
