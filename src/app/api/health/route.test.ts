import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3'
import { mockClient } from 'aws-sdk-client-mock'
import { afterEach, beforeEach, describe, expect, it, vi } from '@/tests/unit.helpers'
import { GET } from './route'

const s3Mock = mockClient(S3Client)

describe('GET /api/health', () => {
    beforeEach(() => {
        s3Mock.reset()
        vi.stubEnv('BUCKET_NAME', 'uploads-test')
        vi.stubEnv('RELEASE_TAG', 'v1.8.0')
        vi.stubEnv('RELEASE_SHA', 'abc1234')
    })

    afterEach(() => {
        vi.unstubAllEnvs()
    })

    it('returns 200 with the release when the database and bucket respond', async () => {
        s3Mock.on(HeadBucketCommand).resolves({})

        const resp = await GET()

        expect(resp.status).toBe(200)
        expect(resp.headers.get('Cache-Control')).toBe('no-store')
        expect(await resp.json()).toEqual({
            status: 'ok',
            release: { tag: 'v1.8.0', sha: 'abc1234' },
            failing: [],
        })
        expect(s3Mock.commandCalls(HeadBucketCommand)[0].args[0].input).toEqual({ Bucket: 'uploads-test' })
    })

    it('returns 503 naming s3 when the bucket check fails', async () => {
        s3Mock.on(HeadBucketCommand).rejects(new Error('AccessDenied'))

        const resp = await GET()

        expect(resp.status).toBe(503)
        expect(await resp.json()).toEqual({
            status: 'error',
            release: { tag: 'v1.8.0', sha: 'abc1234' },
            failing: ['s3'],
        })
    })

    it('returns 503 naming s3 when no bucket is configured', async () => {
        vi.stubEnv('BUCKET_NAME', undefined)

        const resp = await GET()

        expect(resp.status).toBe(503)
        expect((await resp.json()).failing).toEqual(['s3'])
        expect(s3Mock.commandCalls(HeadBucketCommand)).toHaveLength(0)
    })

    it('reports a null release when the app is not deployed', async () => {
        vi.stubEnv('RELEASE_TAG', undefined)
        vi.stubEnv('RELEASE_SHA', undefined)
        s3Mock.on(HeadBucketCommand).resolves({})

        const resp = await GET()

        expect((await resp.json()).release).toEqual({ tag: null, sha: null })
    })
})
