import fs from 'fs'
import path from 'path'
import { db } from '@/database'
import { pathForStudyJobCodeFile } from '@/lib/paths'
import { storeS3File } from '@/server/aws'
import { studyFileStore } from '@/server/workspace-files'

export const readTestSupportFile = (file: string) => {
    return fs.promises.readFile(path.join(__dirname, '..', 'support', file), 'utf8')
}

// The bytes are arbitrary: the ingest routes and `storeJobFile` never read them.
export const testUploadFile = (name: string, type = 'application/zip') =>
    new File([new TextEncoder().encode('boom')], name, { type })

// Study files live in the local S3 the unit-test stack runs, keyed by study, so every test's files
// are its own. `root` is only a handle the cleanup takes back; the store needs no directory.
const written = new Map<string, { studyId: string; name: string }[]>()

export const createWorkspaceDir = async (prefix: string) => {
    const root = `${prefix}-${crypto.randomUUID()}`
    written.set(root, [])
    return root
}

export const writeWorkspaceFiles = async (
    root: string,
    studyId: string,
    files: Record<string, string | Uint8Array>,
    mtime?: Date,
) => {
    const store = await studyFileStore()
    await Promise.all(
        Object.entries(files).map(([name, content]) => {
            written.get(root)?.push({ studyId, name })
            return store.write(studyId, name, Buffer.from(content), mtime)
        }),
    )
}

export const cleanupWorkspaceDirs = async (roots: string[]) => {
    const store = await studyFileStore()
    const files = roots.splice(0).flatMap((root) => {
        const entries = written.get(root) ?? []
        written.delete(root)
        return entries
    })
    await Promise.all(files.map(({ studyId, name }) => store.remove(studyId, name)))
}

// Stored in the local S3 the unit-test stack runs, so the actions that read code files get real bytes.
export const storeTestCodeFile = async (
    studyJobId: string,
    {
        name,
        contents,
        fileType = 'MAIN-CODE',
    }: { name: string; contents: string; fileType?: 'MAIN-CODE' | 'SUPPLEMENTAL-CODE' },
) => {
    const { orgSlug, studyId } = await db
        .selectFrom('studyJob')
        .innerJoin('study', 'study.id', 'studyJob.studyId')
        .innerJoin('org', 'org.id', 'study.orgId')
        .select(['org.slug as orgSlug', 'study.id as studyId'])
        .where('studyJob.id', '=', studyJobId)
        .executeTakeFirstOrThrow()
    const info = { orgSlug, studyId, studyJobId }
    const filePath = pathForStudyJobCodeFile(info, name)
    await storeS3File(info, new Blob([contents]).stream(), filePath)
    return db
        .insertInto('studyJobFile')
        .values({ studyJobId, name, path: filePath, fileType })
        .returningAll()
        .executeTakeFirstOrThrow()
}
