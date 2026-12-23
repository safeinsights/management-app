import { describe, expect, it } from '@/tests/unit.helpers'
import { buildTestRequest, MAX_SCRATCH_FILE_BYTES, scratchFilesSchema, testRunTarget } from './test-run'

describe('scratchFilesSchema', () => {
    const file = (name: string, bytes = 1) => ({ name, content: 'x'.repeat(bytes) })

    it('refuses more test files than one server action can carry', () => {
        const fourMegabytes = [1, 2, 3, 4].map((n) => file(`${n}.R`, MAX_SCRATCH_FILE_BYTES))
        const tooMany = Array.from({ length: 21 }, (_, n) => file(`${n}.R`))

        expect(scratchFilesSchema.safeParse(fourMegabytes.slice(0, 3)).success).toBe(true)
        expect(scratchFilesSchema.safeParse(fourMegabytes).success).toBe(false)
        expect(scratchFilesSchema.safeParse(tooMany).success).toBe(false)
    })

    it('refuses names the runner cannot use', () => {
        for (const name of ['.', '..', 'a/b.R', 'x'.repeat(201)]) {
            expect(scratchFilesSchema.safeParse([file(name)]).success).toBe(false)
        }
    })
})

describe('buildTestRequest', () => {
    it('lays out rules, fixtures and scratch files as a gate does', () => {
        const request = buildTestRequest(
            [
                { path: 'rules/r/secrets.yaml', content: 'rules: []' },
                { path: 'tests/r/secrets.r', content: '# ruleid: x' },
                { path: 'tests/corpus/notebook.ipynb', content: '{}' },
            ],
            [{ name: 'secrets.r', content: 'token <- "x"' }],
        )

        expect(request).toEqual({
            mode: 'test',
            rules: [{ path: 'r/secrets.yaml', content: 'rules: []' }],
            files: [
                { path: 'r/secrets.r', content: '# ruleid: x' },
                { path: 'corpus/notebook.ipynb', content: '{}' },
                { path: '_scratch/secrets.r', content: 'token <- "x"' },
            ],
        })
    })
})

describe('testRunTarget', () => {
    it('maps runner paths back to ruleset files and scratch files', () => {
        expect(testRunTarget('src/r/secrets.r')).toEqual({ kind: 'ruleset', path: 'tests/r/secrets.r' })
        expect(testRunTarget('rules/r/secrets.yaml')).toEqual({ kind: 'ruleset', path: 'rules/r/secrets.yaml' })
        expect(testRunTarget('src/_scratch/mine.py')).toEqual({ kind: 'scratch', name: 'mine.py' })
    })

    it('keeps fixtures in folders named rules or src as fixtures', () => {
        expect(testRunTarget('src/rules/x.py')).toEqual({ kind: 'ruleset', path: 'tests/rules/x.py' })
        expect(testRunTarget('src/src/x.py')).toEqual({ kind: 'ruleset', path: 'tests/src/x.py' })
    })
})
