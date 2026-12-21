import { z } from 'zod'
import {
    RULESET_RULES_DIR,
    RULESET_TESTS_DIR,
    SUBMISSION_ROOT,
    type TestRequest,
} from '../../../services/semgrep-runner/protocol'
import { SCRATCH_DIR, type RulesetDraftFile } from './schemas'

const scratchFileSchema = z.object({
    name: z
        .string()
        .min(1)
        .max(200)
        .refine((name) => !name.includes('/') && !name.includes('\0') && name !== '.' && name !== '..', 'unsafe name'),
    content: z.string(),
})
export type ScratchFile = z.infer<typeof scratchFileSchema>

// A server action body is limited to 6 MB (next.config.ts), and every run and companion turn sends the
// ruleset files with these, so the test files get a share well below it.
export const MAX_SCRATCH_FILE_BYTES = 1024 * 1024
export const MAX_SCRATCH_TOTAL_BYTES = 3 * 1024 * 1024
export const MAX_SCRATCH_FILES = 20

export const scratchBytes = (files: { content: string }[]) =>
    files.reduce((total, file) => total + new TextEncoder().encode(file.content).length, 0)

export const scratchFilesSchema = z
    .array(scratchFileSchema)
    .max(MAX_SCRATCH_FILES, `at most ${MAX_SCRATCH_FILES} test files`)
    .refine((files) => new Set(files.map((file) => file.name)).size === files.length, 'duplicate test file names')
    .refine((files) => scratchBytes(files) <= MAX_SCRATCH_TOTAL_BYTES, 'test files are larger than 3 MB in total')

const under = (dir: string, path: string) => (path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : null)

// The same layout as a gate: rules/ goes to the runner's rules folder and tests/ to its src folder.
export function buildTestRequest(files: RulesetDraftFile[], scratchFiles: ScratchFile[]): TestRequest {
    const rules: TestRequest['rules'] = []
    const sources: TestRequest['files'] = []
    for (const { path, content } of files) {
        const rule = under(RULESET_RULES_DIR, path)
        if (rule !== null) rules.push({ path: rule, content })
        const test = under(RULESET_TESTS_DIR, path)
        if (test !== null) sources.push({ path: test, content })
    }
    for (const { name, content } of scratchFiles) sources.push({ path: `${SCRATCH_DIR}/${name}`, content })
    return { mode: 'test', rules, files: sources }
}

export type TestRunTarget = { kind: 'ruleset'; path: string } | { kind: 'scratch'; name: string }

// Findings and errors name scanned files relative to src/, while fixture test results keep the src/ and
// rules/ prefixes. Maps any of them back to the ruleset file or scratch file it came from.
export function testRunTarget(runnerPath: string): TestRunTarget {
    if (runnerPath.startsWith(`${RULESET_RULES_DIR}/`)) return { kind: 'ruleset', path: runnerPath }
    const scanned = under(SUBMISSION_ROOT, runnerPath) ?? runnerPath
    const scratch = under(SCRATCH_DIR, scanned)
    if (scratch !== null) return { kind: 'scratch', name: scratch }
    return { kind: 'ruleset', path: `${RULESET_TESTS_DIR}/${scanned}` }
}
