import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from '@/tests/unit.helpers'

// Same flags as buildDBCode in iac/cicd/management-app/scripts/funcs.ts, which bundles each seed
// and migration alone for the migrator Lambda. The banner lets CJS dependencies such as the AWS SDK require Node
// builtins from ESM. vitest's own loader hides bundle failures, so this imports from plain ESM.
const MIGRATOR_ESBUILD_FLAGS = [
    '--bundle',
    '--platform=node',
    '--format=esm',
    '--log-level=warning',
    "--banner:js=import { createRequire as __seedCreateRequire } from 'node:module'; const require = __seedCreateRequire(import.meta.url);",
]

// Bundles one entry as the migrator does, imports it from plain Node and prints the type of one export.
function bundledExportType(entry: string, exportName: string) {
    const dir = mkdtempSync(join(tmpdir(), 'migrator-bundle-'))
    const outfile = join(dir, 'bundle.mjs')
    execFileSync('pnpm', ['exec', 'esbuild', ...MIGRATOR_ESBUILD_FLAGS, `--outfile=${outfile}`, entry])
    const runner = join(dir, 'runner.mjs')
    writeFileSync(runner, `import { ${exportName} } from './bundle.mjs'\nconsole.log(typeof ${exportName})\n`)
    return execFileSync('node', [runner]).toString().trim()
}

describe('sample studies seed bundle', () => {
    it('imports cleanly as the ESM bundle the migrator Lambda runs', () => {
        expect(bundledExportType('src/database/seeds/1793200000000_sample_studies.ts', 'seed')).toBe('function')
    })
})

// The migrator imports every migration bundle on every run, so one that fails to load stops every release.
describe('Semgrep seed publish migration bundle', () => {
    it('imports cleanly as the ESM bundle the migrator Lambda runs', () => {
        expect(bundledExportType('src/database/migrations/1796071445862_publish_semgrep_seed.ts', 'up')).toBe(
            'function',
        )
    })
})
