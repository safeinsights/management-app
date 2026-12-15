import { afterEach, describe, expect, it } from 'vitest'
import { mockClient } from 'aws-sdk-client-mock'
import { HeadObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3'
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

describe('isStudyCodeFileName', () => {
    it.each(['CLAUDE.md', '.claude-context-hash', '.claude', '.claude.json'])('excludes %s', (name) => {
        expect(isStudyCodeFileName(name)).toBe(false)
    })

    it.each(['main.R', 'README.md', 'claude.md', 'CLAUDE.md.R'])('keeps %s', (name) => {
        expect(isStudyCodeFileName(name)).toBe(true)
    })
})
