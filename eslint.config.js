// @ts-check
import eslint from '@eslint/js';
import importX from 'eslint-plugin-import-x';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['node_modules/', 'web/dist/'] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    // Tests may wire several modules together; the boundaries apply to the production code.
    ignores: ['**/*.test.{ts,tsx}', 'test/**'],
    plugins: { 'import-x': importX },
    rules: {
      // Module boundaries of the modular monolith:
      //   core ← families (evm, later svm), indexer, storage ← server; the web app uses the core model only.
      // The indexer and the storage only know the core's interfaces, never a chain family or each other.
      'import-x/no-restricted-paths': [
        'error',
        {
          zones: [
            { target: './src/core', from: ['./src/families', './src/indexer', './src/storage', './src/server'] },
            { target: './src/families', from: ['./src/indexer', './src/storage', './src/server'] },
            { target: './src/indexer', from: ['./src/families', './src/storage', './src/server'] },
            { target: './src/storage', from: ['./src/families', './src/indexer', './src/server'] },
            // The web app talks to the server over HTTP only.
            { target: './web/src', from: ['./src/families', './src/indexer', './src/storage', './src/server'] }
          ]
        }
      ],
      'import-x/no-cycle': 'error'
    }
  },
  // Rules that know the types, for the production code: e.g. a promise nobody waits for, or an assertion that changes nothing.
  ...tseslint.configs.recommendedTypeChecked.map((config) => ({ ...config, files: ['src/**/*.ts', 'web/src/**/*.{ts,tsx}'], ignores: ['**/*.test.{ts,tsx}'] })),
  {
    files: ['src/**/*.ts', 'web/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      // Storage and adapters fulfil async interfaces; not every implementation needs to wait for something.
      '@typescript-eslint/require-await': 'off'
    }
  }
);
