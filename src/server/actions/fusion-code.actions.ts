'use server'

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { Action, ActionFailure, z } from './action'
import { withStudySubject } from './study-subject'
import { getFusionSourceFilesPath, isStudyCodeFileName } from '@/server/workspace-files'
import { sanitizeFileName } from '@/lib/utils'
import { isCodeFileType } from '@/lib/file-type-helpers'
import { latestJobQuery } from '@/server/db/latest-job'
import { fusionSourceOrg, fusionSourceOrgs } from '@/server/fusion/code'
import { requireChangeableCodeFiles, requireUploadableCodeFiles } from '@/server/study-code-gate'
import {
    ACCEPTED_FILE_FORMATS_TEXT,
    hasAcceptedExtension,
    MAX_UPLOAD_FILE_BYTES,
    MAX_UPLOAD_FILE_TEXT,
} from '@/lib/types'

const isMissing = (e: unknown) => e instanceof Error && 'code' in e && e.code === 'ENOENT'

// The same rule as the study's own file list: plain, non-empty files only.
async function listSourceFiles(dir: string) {
    let entries: string[]
    try {
        entries = await fs.readdir(dir)
    } catch (e) {
        if (isMissing(e)) return []
        throw e
    }
    const files: Array<{ name: string; size: number; mtime: string }> = []
    for (const entry of entries.filter(isStudyCodeFileName).sort()) {
        const stats = await fs.lstat(path.join(dir, entry)).catch(() => null)
        if (!stats || stats.isSymbolicLink() || !stats.isFile() || stats.size === 0) continue
        files.push({ name: entry, size: stats.size, mtime: stats.mtime.toISOString() })
    }
    return files
}

// What each source organization of a fusion study will run: the files in its folder of the workspace
// now, and what was last submitted for it. Empty for an ordinary study.
export const listFusionSourceFilesAction = new Action('listFusionSourceFilesAction', {})
    .params(z.object({ studyId: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .handler(async ({ db, params: { studyId } }) => {
        const sources = []
        for (const org of await fusionSourceOrgs(db, studyId)) {
            const job = await latestJobQuery(db, studyId, { sourceOrgId: org.orgId })
                .select('studyJob.id')
                .executeTakeFirst()
            const submitted = job
                ? await db
                      .selectFrom('studyJobFile')
                      .select(['name', 'fileType'])
                      .where('studyJobId', '=', job.id)
                      .orderBy('name')
                      .execute()
                : []
            const codeFiles = submitted.filter((file) => isCodeFileType(file.fileType))
            sources.push({
                slug: org.slug,
                name: org.name,
                files: await listSourceFiles(await getFusionSourceFilesPath(studyId, org.slug)),
                submittedMainFileName: codeFiles.find((file) => file.fileType === 'MAIN-CODE')?.name ?? null,
                submittedFileNames: codeFiles.map((file) => file.name),
            })
        }
        return { sources }
    })

export const uploadFusionSourceFileAction = new Action('uploadFusionSourceFileAction', { performsMutations: true })
    .params(
        z.object({
            studyId: z.string(),
            orgSlug: z.string(),
            file: z
                .instanceof(File)
                .refine((f) => f.size <= MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_FILE_TEXT)
                .refine((f) => hasAcceptedExtension(f.name), ACCEPTED_FILE_FORMATS_TEXT),
        }),
    )
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .middleware(requireUploadableCodeFiles(({ params }) => params.studyId))
    .handler(async ({ db, params: { studyId, orgSlug, file } }) => {
        const org = await fusionSourceOrg(db, studyId, orgSlug)
        const fileName = sanitizeFileName(file.name)
        if (!isStudyCodeFileName(fileName)) throw new ActionFailure(`${fileName} is not a study code file`)

        const dir = await getFusionSourceFilesPath(studyId, org.slug)
        await fs.mkdir(dir, { recursive: true })
        await fs.writeFile(path.join(dir, fileName), Buffer.from(await file.arrayBuffer()))
        await db.updateTable('study').set({ labEditedAt: new Date() }).where('id', '=', studyId).execute()

        return { fileName }
    })

export const deleteFusionSourceFileAction = new Action('deleteFusionSourceFileAction', { performsMutations: true })
    .params(z.object({ studyId: z.string(), orgSlug: z.string(), fileName: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .middleware(requireChangeableCodeFiles(({ params }) => params.studyId))
    .handler(async ({ db, params: { studyId, orgSlug, fileName } }) => {
        const org = await fusionSourceOrg(db, studyId, orgSlug)
        const sanitized = sanitizeFileName(fileName)
        if (!isStudyCodeFileName(sanitized)) throw new ActionFailure(`${sanitized} is not a study code file`)

        try {
            await fs.unlink(path.join(await getFusionSourceFilesPath(studyId, org.slug), sanitized))
        } catch (e) {
            // Already gone; deleting is idempotent.
            if (!isMissing(e)) throw e
        }
        await db.updateTable('study').set({ labEditedAt: new Date() }).where('id', '=', studyId).execute()

        return { success: true }
    })
