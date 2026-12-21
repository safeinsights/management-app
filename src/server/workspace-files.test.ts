import { afterEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { HeadObjectCommand, ListObjectsV2Command, NotFound, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { isStudyCodeFileName, studyFileStore, studyFilesPrefix } from './workspace-files'

const s3 = mockClient(S3Client)
afterEach(() => s3.reset())

// S3 returns at most 1,000 keys a page; a store that read one page would lose the rest of a big workspace.
it('lists every page of a study folder', async () => {
    const prefix = studyFilesPrefix('study-1')
    s3.on(ListObjectsV2Command, { ContinuationToken: undefined }).resolves({
        Contents: [{ Key: `${prefix}a.R`, Size: 1 }],
        IsTruncated: true,
        NextContinuationToken: 'page-2',
    })
    s3.on(ListObjectsV2Command, { ContinuationToken: 'page-2' }).resolves({
        Contents: [{ Key: `${prefix}b.R`, Size: 2 }],
        IsTruncated: false,
    })
    s3.on(HeadObjectCommand).resolves({ Metadata: { mtime: '1700000000' } })

    const files = await (await studyFileStore()).list('study-1')

    expect(files.map((file) => file.name)).toEqual(['a.R', 'b.R'])
    expect(files[1].mtime).toEqual(new Date(1700000000 * 1000))
})

it('leaves out a file deleted between the listing and its HEAD', async () => {
    const prefix = studyFilesPrefix('study-1')
    s3.on(ListObjectsV2Command).resolves({
        Contents: [
            { Key: `${prefix}a.R`, Size: 1 },
            { Key: `${prefix}gone.R`, Size: 2 },
        ],
    })
    s3.on(HeadObjectCommand).resolves({ Metadata: {} })
    s3.on(HeadObjectCommand, { Key: `${prefix}gone.R` }).rejects(new NotFound({ message: 'gone', $metadata: {} }))

    const files = await (await studyFileStore()).list('study-1')

    expect(files.map((file) => file.name)).toEqual(['a.R'])
})

// The submit gate compares file times with millisecond job timestamps.
it('keeps the milliseconds of a file time', async () => {
    const mtime = new Date('2026-12-17T12:00:00.800Z')
    s3.on(PutObjectCommand).resolves({})

    await (await studyFileStore()).write('study-1', 'main.R', 'x', mtime)

    const stored = s3.commandCalls(PutObjectCommand)[0].args[0].input.Metadata!.mtime
    s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: `${studyFilesPrefix('study-1')}main.R`, Size: 1 }] })
    s3.on(HeadObjectCommand).resolves({ Metadata: { mtime: stored } })
    expect((await (await studyFileStore()).list('study-1'))[0].mtime).toEqual(mtime)
})

it('still fails the listing on any other HEAD error', async () => {
    s3.on(ListObjectsV2Command).resolves({ Contents: [{ Key: `${studyFilesPrefix('study-1')}a.R`, Size: 1 }] })
    s3.on(HeadObjectCommand).rejects(new Error('AccessDenied'))

    await expect((await studyFileStore()).list('study-1')).rejects.toThrow('AccessDenied')
})

describe('isStudyCodeFileName', () => {
    it.each(['CLAUDE.md', '.claude-context-hash', '.claude', '.claude.json'])('excludes %s', (name) => {
        expect(isStudyCodeFileName(name)).toBe(false)
    })

    it.each(['main.R', 'README.md', 'claude.md', 'CLAUDE.md.R'])('keeps %s', (name) => {
        expect(isStudyCodeFileName(name)).toBe(true)
    })
})
