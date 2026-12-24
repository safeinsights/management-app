import {
    DeleteObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    NoSuchKey,
    NotFound,
    PutObjectCommand,
    type _Object,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { mapLimited } from '@/lib/map-limited'
import { getS3Client, s3BucketName } from '@/server/aws'
import { getMicrovmConfig } from '@/server/microvm/config'
import { sanitizeFileName } from '@/lib/utils'

// Written for the IDE's AI assistant by context-writer.ts; never part of the study's code.
export const AGENT_CONTEXT_FILE_NAME = 'CLAUDE.md'
// The hash of the CLAUDE.md the app last wrote, so a researcher's edit to it can be told apart.
export const AGENT_CONTEXT_HASH_FILE_NAME = '.claude-context-hash'
const APP_WRITTEN_FILE_NAMES = new Set([AGENT_CONTEXT_FILE_NAME, AGENT_CONTEXT_HASH_FILE_NAME])

export const isStudyCodeFileName = (name: string) => !name.startsWith('.') && name !== AGENT_CONTEXT_FILE_NAME

export type StudyFile = { name: string; size: number; mtime: Date }

/** The top-level files of a study's workspace, kept in S3; the MicroVM IDE syncs its edits back. */
export interface StudyFileStore {
    /** Regular files only, dotfiles included; callers decide what counts as a study file. */
    list(studyId: string): Promise<StudyFile[]>
    read(studyId: string, name: string): Promise<Buffer | null>
    write(studyId: string, name: string, data: Buffer | string, mtime?: Date): Promise<void>
    /** Idempotent: removing a missing file is not an error. */
    remove(studyId: string, name: string): Promise<void>
    /** A GET url that needs no credentials until it expires. */
    presign(studyId: string, name: string, expiresInSeconds: number): Promise<string>
}

export const studyFilesPrefix = (studyId: string) => `studies/${studyId}/files/`

// S3 cannot set LastModified, and the submit gate compares file times against the round's baseline,
// so the file's own mtime rides along as object metadata.
const MTIME_METADATA = 'mtime'
const HEAD_CONCURRENCY = 8

const s3Store = (bucket: string): StudyFileStore => ({
    async list(studyId) {
        const prefix = studyFilesPrefix(studyId)
        const objects: _Object[] = []
        let ContinuationToken: string | undefined
        do {
            const page = await getS3Client().send(
                new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, Delimiter: '/', ContinuationToken }),
            )
            objects.push(...(page.Contents ?? []))
            ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
        } while (ContinuationToken)
        // A HEAD for each file, because the listing carries no metadata: capped, as the /code page
        // polls this every 15 s.
        const files = await mapLimited(objects, HEAD_CONCURRENCY, async ({ Key, Size, LastModified }) => {
            let head
            try {
                head = await getS3Client().send(new HeadObjectCommand({ Bucket: bucket, Key: Key! }))
            } catch (e) {
                // Readers do not take the study lock, so a sync or a delete can remove a listed file.
                if (e instanceof NotFound || e instanceof NoSuchKey) return null
                throw e
            }
            const seconds = Number(head.Metadata?.[MTIME_METADATA])
            return {
                name: Key!.slice(prefix.length),
                size: Size ?? 0,
                mtime: Number.isFinite(seconds) ? new Date(seconds * 1000) : (LastModified ?? new Date()),
            }
        })
        return files.filter((file) => file !== null)
    },

    async read(studyId, name) {
        try {
            const object = await getS3Client().send(
                new GetObjectCommand({ Bucket: bucket, Key: studyFilesPrefix(studyId) + name }),
            )
            return Buffer.from(await object.Body!.transformToByteArray())
        } catch (e) {
            if (e instanceof NoSuchKey || e instanceof NotFound) return null
            throw e
        }
    },

    async write(studyId, name, data, mtime = new Date()) {
        await getS3Client().send(
            new PutObjectCommand({
                Bucket: bucket,
                Key: studyFilesPrefix(studyId) + name,
                Body: data,
                // Fractional seconds: the submit gate compares against millisecond job timestamps.
                Metadata: { [MTIME_METADATA]: String(mtime.getTime() / 1000) },
            }),
        )
    },

    async remove(studyId, name) {
        await getS3Client().send(new DeleteObjectCommand({ Bucket: bucket, Key: studyFilesPrefix(studyId) + name }))
    },

    presign(studyId, name, expiresIn) {
        return getSignedUrl(
            getS3Client(),
            new GetObjectCommand({ Bucket: bucket, Key: studyFilesPrefix(studyId) + name }),
            { expiresIn },
        )
    },
})

// Locally and in CI there is no MicroVM stack, so the app's own bucket stands in for the workspaces bucket.
// No fallback reads the Coder EFS folders: before this release serves an environment, the one-time
// migration in safeinsights/iac (management-app/coder-efs-migration, run per DEPLOYMENT.md "Moving
// study files off Coder") copies each study's files into this bucket at these keys, with their mtimes.
export async function studyFileStore(): Promise<StudyFileStore> {
    const microvm = await getMicrovmConfig()
    return s3Store(microvm?.workspacesBucket ?? s3BucketName())
}

type SizedFile = Pick<StudyFile, 'name' | 'size'>

/**
 * Whether replacing or adding `writes` and then removing `deleted` takes the study's stored bytes over
 * `limit`. A change that does not grow the total always fits: starter code can already be over the
 * limit, and such a study must still be able to shrink and to sync.
 */
export function exceedsStudyTotal(current: SizedFile[], writes: SizedFile[], deleted: string[], limit: number) {
    const total = (files: Map<string, number>) => [...files.values()].reduce((sum, size) => sum + size, 0)
    const sizes = new Map(current.map((file) => [file.name, file.size]))
    const before = total(sizes)
    for (const file of writes) sizes.set(file.name, file.size)
    for (const name of deleted) sizes.delete(name)
    const after = total(sizes)
    return after > limit && after > before
}

/** Like exceedsStudyTotal, for the number of files. The files the app writes do not count. */
export function exceedsStudyFileCount(current: SizedFile[], writes: SizedFile[], deleted: string[], limit: number) {
    const counted = (name: string) => !APP_WRITTEN_FILE_NAMES.has(name)
    const names = new Set(current.map((file) => file.name).filter(counted))
    const before = names.size
    for (const file of writes) if (counted(file.name)) names.add(file.name)
    for (const name of deleted) names.delete(name)
    return names.size > limit && names.size > before
}

/** The files the researcher sees in the workspace: no dotfiles, no CLAUDE.md, nothing empty. */
export async function listStudyFiles(studyId: string): Promise<StudyFile[]> {
    const files = await (await studyFileStore()).list(studyId)
    return files.filter((file) => isStudyCodeFileName(file.name) && file.size > 0)
}

export async function readStudyFileStream(studyId: string, name: string): Promise<ReadableStream> {
    const contents = await (await studyFileStore()).read(studyId, name)
    if (!contents) throw new Error(`File not found: ${name}`)
    return new Blob([new Uint8Array(contents)]).stream()
}

// A source Data Partner's code for a fusion study is kept apart from the study's workspace, which the
// IDE syncs: the id below takes the place of the study id in the store, so the two sides never mix.
export const fusionSourceFilesId = (studyId: string, orgSlug: string) =>
    `${studyId}/fusion/${sanitizeFileName(orgSlug)}`
