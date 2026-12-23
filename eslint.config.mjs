// eslint.config.mjs
import js from '@eslint/js'
import nextPlugin from '@next/eslint-plugin-next'
import reactPlugin from 'eslint-plugin-react'
import reactHooksPlugin from 'eslint-plugin-react-hooks'
import jsxA11y from 'eslint-plugin-jsx-a11y'
import importPlugin from 'eslint-plugin-import'
import antiTrojanSource from 'eslint-plugin-anti-trojan-source'
import typescriptEslint from 'typescript-eslint'

import noSelectAllWithoutArgs from './tests/no-select-all.mjs'
import noBareRouteStrings from './tests/no-bare-route-strings.mjs'
import noInvalidButtonVariant from './tests/no-invalid-button-variant.mjs'
import noRawStyleValues from './tests/no-raw-style-values.mjs'
import noInlineDeployedTimeouts from './tests/no-inline-deployed-timeouts.mjs'
import noJobStatusWrites from './tests/no-job-status-writes.mjs'
import noQueryKeyLiterals from './tests/no-query-key-literals.mjs'
import noDirectInvalidation from './tests/no-direct-invalidation.mjs'

// Shared with the database-handle object below: a later object setting this rule replaces the list.
const restrictedImportPaths = [
    {
        name: '@tanstack/react-query',
        message: 'Please import tanstack from @/common instead.',
    },
    {
        // It cancels the Tab keydown, which traps keyboard focus in the editor and
        // types a literal tab (WCAG 2.1.2). Lexical's own docs discourage it. Twice
        // now it has been copied into a new editor along with the rest of the plugin
        // list, so the ban is the guard. Indent / Outdent live on the toolbar.
        name: '@lexical/react/LexicalTabIndentationPlugin',
        message: 'Tab must move focus out of the editor. Use the toolbar Indent / Outdent buttons instead.',
    },
]

const serverBoundaryZone = {
    target: './src/server',
    from: ['./src/app', './src/components'],
    message: 'Server code must not import from src/app or src/components. Move shared logic to src/lib or src/schema.',
}

const indexOnlyZone = (folder) => ({
    target: ['./src', './tests', './bin'],
    from: `./src/server/${folder}`,
    except: ['./index.ts'],
    message: `Import @/server/${folder} (its index.ts), never an inner module: test mocks target the index.`,
})
const awsIndexZone = indexOnlyZone('aws')
const queriesIndexZone = indexOnlyZone('db/queries')

// tests/flows holds the page flows both e2e tiers share, so nothing in it may reach the database, the
// server, or the helpers only the local tier has (the DB seeds and the fake-auth session helpers).
const flowsZone = {
    target: './tests/flows',
    from: ['./src/server', './src/database', './src/database.ts', './tests/e2e.seed.ts', './tests/e2e.helpers.ts'],
    message: 'tests/flows must stay tier-agnostic: drive the page only, and seed from the spec.',
}

const noProcessEnv = {
    selector: "MemberExpression[object.name='process'][property.name='env']",
    message: 'Read config through `env` from @/server/config, not process.env.',
}

/** @type {import('eslint').Linter.Config[]} */
const eslintConfig = [
    // Global ignores
    {
        ignores: [
            'node_modules/**',
            '.next/**',
            'out/**',
            'build/**',
            'next-env.d.ts',
            '.*',
            // Lint the .ladle/ source (shims, provider, config) but not its build output.
            '!.ladle',
            '!.ladle/**',
            '.ladle/dist/**',
            '.ladle/dist-standalone/**',
            'CHANGELOG.md',
            'test-results/**',
            'tests/coverage/**',
        ],
    },
    // Base JavaScript recommended rules
    js.configs.recommended,
    // TypeScript recommended rules
    ...typescriptEslint.configs.recommended,
    {
        plugins: { 'anti-trojan-source': antiTrojanSource },
        rules: { 'anti-trojan-source/no-bidi': 'error' },
    },
    // React plugin configuration
    {
        files: ['**/*.{js,jsx,ts,tsx}'],
        plugins: {
            react: reactPlugin,
            'react-hooks': reactHooksPlugin,
        },
        rules: {
            ...reactPlugin.configs.recommended.rules,
            ...reactPlugin.configs['jsx-runtime'].rules,
            ...reactHooksPlugin.configs.recommended.rules,
            // Disable prop-types for TypeScript projects
            'react/prop-types': 'off',
        },
        settings: {
            react: {
                version: 'detect',
            },
        },
    },
    // A click handler on a plain element has no keyboard path and no role (OTTER-852). The rules only
    // see DOM elements, so the Mantine wrappers that render one are mapped to it.
    {
        files: ['src/**/*.tsx'],
        ignores: ['**/*.test.tsx'],
        plugins: { 'jsx-a11y': jsxA11y },
        rules: {
            'jsx-a11y/click-events-have-key-events': 'error',
            'jsx-a11y/no-static-element-interactions':
                jsxA11y.flatConfigs.recommended.rules['jsx-a11y/no-static-element-interactions'],
        },
        settings: {
            'jsx-a11y': {
                polymorphicPropName: 'component',
                components: {
                    Badge: 'div',
                    Box: 'div',
                    Card: 'div',
                    Center: 'div',
                    Flex: 'div',
                    Group: 'div',
                    Paper: 'div',
                    Stack: 'div',
                    // Not 'td' / 'tr': the plugin counts those as interactive grid parts and skips them.
                    'Table.Td': 'div',
                    'Table.Tr': 'div',
                    Text: 'p',
                },
            },
        },
    },
    // CommonJS files configuration
    {
        files: ['**/*.cjs'],
        languageOptions: {
            sourceType: 'commonjs',
            globals: {
                module: 'readonly',
                require: 'readonly',
                __dirname: 'readonly',
                __filename: 'readonly',
                exports: 'writable',
                process: 'readonly',
            },
        },
    },
    // Next.js plugin configuration
    {
        plugins: {
            '@next/next': nextPlugin,
        },
        rules: {
            ...nextPlugin.configs.recommended.rules,
            ...nextPlugin.configs['core-web-vitals'].rules,
        },
    },
    // Import plugin configuration
    {
        plugins: {
            import: importPlugin,
        },
        rules: {
            ...importPlugin.configs.recommended.rules,
            ...importPlugin.configs.typescript.rules,
        },
        settings: {
            'import/resolver': {
                typescript: {
                    alwaysTryTypes: true,
                },
                node: {
                    extensions: ['.js', '.jsx', '.ts', '.tsx'],
                },
            },
        },
    },
    // A later object that sets this rule replaces the earlier zones for its files, so each object
    // lists every zone that applies there. Inside each folder, siblings may import each other.
    {
        files: ['**/*.{ts,tsx,mjs}'],
        rules: {
            'import/no-restricted-paths': [
                'error',
                { zones: [serverBoundaryZone, awsIndexZone, queriesIndexZone, flowsZone] },
            ],
        },
    },
    {
        files: ['src/server/aws/**'],
        rules: { 'import/no-restricted-paths': ['error', { zones: [serverBoundaryZone, queriesIndexZone] }] },
    },
    {
        files: ['src/server/db/queries/**'],
        rules: { 'import/no-restricted-paths': ['error', { zones: [serverBoundaryZone, awsIndexZone] }] },
    },
    // The deployed tier runs against a real environment: no database seeds, no fake-auth helpers,
    // and every wait is a named constant (tests/deployed/config.ts).
    {
        files: ['tests/deployed/**/*.ts', 'playwright.deployed.config.ts'],
        rules: {
            'custom/noInlineDeployedTimeouts': 'error',
            'import/no-restricted-paths': [
                'error',
                {
                    zones: [
                        serverBoundaryZone,
                        awsIndexZone,
                        queriesIndexZone,
                        flowsZone,
                        {
                            target: './tests/deployed',
                            from: [
                                './src/server',
                                './src/database',
                                './src/database.ts',
                                './tests/e2e.seed.ts',
                                './tests/e2e.helpers.ts',
                            ],
                            message:
                                'tests/deployed runs against a real environment: no seeds and no fake-auth helpers.',
                        },
                    ],
                },
            ],
        },
    },
    // Custom rules and project-specific configuration
    {
        plugins: {
            custom: {
                rules: {
                    noSelectAllWithoutArgs,
                    noBareRouteStrings,
                    noInvalidButtonVariant,
                    noRawStyleValues,
                    noInlineDeployedTimeouts,
                    noJobStatusWrites,
                    noQueryKeyLiterals,
                    noDirectInvalidation,
                },
            },
        },
        rules: {
            'custom/noSelectAllWithoutArgs': 'error',
            'custom/noBareRouteStrings': 'error',
            'custom/noInvalidButtonVariant': 'error',
            'no-restricted-imports': ['error', ...restrictedImportPaths],
            'no-console': ['error', { allow: ['warn', 'error'] }],
            '@typescript-eslint/no-unused-vars': [
                'error',
                { ignoreRestSiblings: true, varsIgnorePattern: '^_+$', argsIgnorePattern: '^_' },
            ],
            semi: ['error', 'never'],
            'import/no-duplicates': 'error',
        },
    },
    // After the block above, whose no-restricted-imports would otherwise replace this one.
    // A flow takes its inputs as arguments: the deployed tier runs the same file against a real
    // environment, where there is no shell and the environment is resolved by its own config.
    {
        files: ['tests/flows/**/*.ts'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: [
                        ...restrictedImportPaths,
                        { name: 'child_process', message: 'Flows drive the page; call services from tests/api.' },
                        { name: 'node:child_process', message: 'Flows drive the page; call services from tests/api.' },
                    ],
                },
            ],
            'no-restricted-syntax': [
                'error',
                {
                    selector: "MemberExpression[object.name='process'][property.name='env']",
                    message: 'Flows take their inputs as arguments; read the environment in the spec or the config.',
                },
            ],
        },
    },
    // One way to get a database handle: currentDb() or a required executor. Only the two files
    // that bind the root connection may import the global db, and only withTransaction() may call
    // .transaction().
    {
        files: ['src/**/*.{ts,tsx}'],
        ignores: ['src/**/*.test.{ts,tsx}', 'src/server/request-context.ts', 'src/server/actions/action.ts'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: restrictedImportPaths,
                    patterns: [
                        {
                            // The alias and any relative path to src/database.ts.
                            regex: '^(@|\\.\\.?)(/.*)?/database$',
                            importNames: ['db'],
                            message: 'Use currentDb() from @/server/request-context, or take a required executor.',
                        },
                    ],
                },
            ],
        },
    },
    // One block for both selectors: a later object setting no-restricted-syntax would replace this one.
    // Config is read through the env schema (OTTER-848); the exceptions are the schema itself, the
    // Semgrep runner's own config module, the client-inlined NEXT_PUBLIC reads in src/lib/config.ts,
    // the instrumentation hooks and the seeds' fail-closed checks, which the migrator bundle runs
    // without @/server/config.
    {
        files: ['src/**/*.{ts,tsx}', 'services/**/*.ts'],
        ignores: [
            '**/*.test.{ts,tsx}',
            'src/server/request-context.ts',
            'src/server/config.ts',
            'services/semgrep-runner/config.ts',
            'src/lib/config.ts',
            'src/instrumentation.ts',
            'src/instrumentation-client.ts',
            'src/database/seeds/1743608138837_test_users.ts',
            'src/database/seeds/1793200000000_sample_studies.ts',
        ],
        rules: {
            'no-restricted-syntax': [
                'error',
                {
                    selector:
                        'CallExpression[callee.property.name=/^(transaction|startTransaction)$/], ' +
                        'CallExpression[callee.property.value=/^(transaction|startTransaction)$/]',
                    message: 'Open transactions with withTransaction() from @/server/request-context.',
                },
                noProcessEnv,
            ],
        },
    },
    // The status writer must stay loadable by the migrator bundle, which cannot load request-context,
    // so it skips the transaction rule only.
    {
        files: ['src/database/job-status-writer.ts'],
        rules: { 'no-restricted-syntax': ['error', noProcessEnv] },
    },
    // Semgrep cannot parse `importOriginal<typeof import('…')>()` and skips the rest of the file.
    // No other block sets no-restricted-syntax for these files, so this one does not replace another.
    {
        files: ['**/*.test.{ts,tsx}', 'tests/vitest.setup.ts'],
        rules: {
            'no-restricted-syntax': [
                'error',
                {
                    selector: 'TSImportType',
                    message:
                        "Semgrep cannot parse `typeof import('…')`. Use vi.mock(import('…'), async (importOriginal) => …) or `import type * as X`.",
                },
            ],
        },
    },
    // Job statuses change only through the transition table (OTTER-973).
    {
        files: ['src/**/*.{ts,tsx}', 'tests/**/*.{ts,tsx}', 'bin/**/*.ts'],
        ignores: ['src/database/job-status-writer.ts', 'src/database/migrations/**'],
        rules: {
            'custom/noJobStatusWrites': 'error',
        },
    },
    // Query keys come only from the factories (OTTER-974).
    {
        files: ['src/**/*.{ts,tsx}'],
        ignores: ['src/lib/query-keys.ts'],
        rules: {
            'custom/noQueryKeyLiterals': 'error',
        },
    },
    // Writes refresh through useMutation({ invalidates }) (OTTER-974). The study events listener and the
    // Clerk org reload after sign-in refresh without an action result.
    {
        files: ['src/**/*.{ts,tsx}'],
        ignores: [
            'src/**/*.test.{ts,tsx}',
            'src/hooks/query-wrappers.ts',
            'src/hooks/use-study-events.tsx',
            'src/hooks/session.ts',
        ],
        rules: {
            'custom/noDirectInvalidation': 'error',
        },
    },
    // Theme tokens over ad-hoc styling.
    {
        // `.ts` too: the status pills and app-shell backgrounds are plain colour constants, and a
        // .tsx-only glob never sees them.
        files: ['src/**/*.{ts,tsx}'],
        ignores: ['src/**/*.stories.tsx', 'src/**/*.test.{ts,tsx}'],
        rules: {
            'custom/noRawStyleValues': 'error',
        },
    },
    // The theme is where raw values are supposed to live: it is what the tokens resolve to.
    {
        files: ['src/theme.ts', 'src/theme/**/*.ts'],
        rules: {
            'custom/noRawStyleValues': 'off',
        },
    },
    // Brand artwork is not themeable: the logo hexes are the mark itself.
    {
        files: ['src/components/layout/svg/**'],
        rules: {
            'custom/noRawStyleValues': 'off',
        },
    },
]

export default eslintConfig
