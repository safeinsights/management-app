import { describe, expect, it } from '@/tests/unit.helpers'
import { MAX_STUDY_FILES_TEXT, MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_FILE_TEXT } from '@/lib/types'
import { createOrgCodeEnvSchema, dockerImageRefSchema, editOrgCodeEnvSchema } from './code-env'

const fileOf = (name: string, bytes: number) => new File([new Uint8Array(bytes)], name)
const starterErrors = (schema: typeof createOrgCodeEnvSchema | typeof editOrgCodeEnvSchema, files: File[]) =>
    (schema.shape.starterCodes.safeParse(files).error?.issues ?? []).map((issue) => issue.message)

// Starter code is copied into each new study, so it must fit the study's file limits.
describe.each([
    ['create', createOrgCodeEnvSchema],
    ['edit', editOrgCodeEnvSchema],
] as const)('starter code limits on %s', (_name, schema) => {
    it('accepts files that fit the study', () => {
        expect(starterErrors(schema, [fileOf('main.R', MAX_UPLOAD_FILE_BYTES)])).toEqual([])
    })

    it('refuses a file over the per-file limit', () => {
        expect(starterErrors(schema, [fileOf('main.R', MAX_UPLOAD_FILE_BYTES + 1)]).join(' ')).toContain(
            MAX_UPLOAD_FILE_TEXT,
        )
    })

    it('refuses files that together are over the study total', () => {
        const files = [1, 2, 3, 4].map((n) => fileOf(`f${n}.R`, MAX_UPLOAD_FILE_BYTES))
        expect(starterErrors(schema, files)).toContain(MAX_STUDY_FILES_TEXT)
    })
})

const SCHEME_ERROR = 'Remove the http:// or https:// prefix'

describe('dockerImageRefSchema', () => {
    it.each(['https://harbor.safeinsights.org/org/image:1.0', 'http://harbor.safeinsights.org/org/image:1.0'])(
        'rejects %s with a message naming the scheme',
        (value) => {
            const result = dockerImageRefSchema.safeParse(value)
            expect(result.success).toBe(false)
            expect(result.error?.issues).toHaveLength(1)
            expect(result.error?.issues[0].message).toContain(SCHEME_ERROR)
        },
    )

    it('trims surrounding whitespace', () => {
        expect(dockerImageRefSchema.parse('  harbor.safeinsights.org/org/image:1.0 ')).toBe(
            'harbor.safeinsights.org/org/image:1.0',
        )
    })

    it.each(['harbor.safeinsights.org/org/image:1.0', `org/image@sha256:${'a'.repeat(64)}`, 'localhost:5000/image'])(
        'accepts %s',
        (value) => {
            expect(dockerImageRefSchema.safeParse(value).success).toBe(true)
        },
    )
})
