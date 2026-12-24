'use server'

import { Action, ActionFailure, z } from './action'
import { withStudySubject } from './study-subject'
import {
    exceedsStudyFileCount,
    exceedsStudyTotal,
    fusionSourceFilesId,
    isStudyCodeFileName,
    listStudyFiles,
    studyFileStore,
} from '@/server/workspace-files'
import { sanitizeFileName } from '@/lib/utils'
import { isCodeFileType } from '@/lib/file-type-helpers'
import { latestJobQuery } from '@/server/db/latest-job'
import { fusionSourceOrgs } from '@/server/fusion/code'
import { requireChangeableSourceFiles, requireUploadableSourceFiles } from '@/server/study-code-gate'
import {
    ACCEPTED_FILE_FORMATS_TEXT,
    hasAcceptedExtension,
    MAX_STUDY_FILE_COUNT,
    MAX_STUDY_FILE_COUNT_TEXT,
    MAX_STUDY_FILES_BYTES,
    MAX_STUDY_FILES_TEXT,
    MAX_UPLOAD_FILE_BYTES,
    MAX_UPLOAD_FILE_TEXT,
} from '@/lib/types'

// The same rule as the study's own file list: plain, non-empty files only.
async function listSourceFiles(studyId: string, orgSlug: string) {
    const files = await listStudyFiles(fusionSourceFilesId(studyId, orgSlug))
    return files
        .map(({ name, size, mtime }) => ({ name, size, mtime: mtime.toISOString() }))
        .sort((a, b) => a.name.localeCompare(b.name))
}

// What each source organization of a fusion study will run: the files kept for it now, and what was last submitted for it. Empty for an ordinary study.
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
                files: await listSourceFiles(studyId, org.slug),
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
    .middleware(requireUploadableSourceFiles(({ params }) => params))
    .handler(async ({ db, sourceOrg, params: { studyId, file } }) => {
        const fileName = sanitizeFileName(file.name)
        if (!isStudyCodeFileName(fileName)) throw new ActionFailure(`${fileName} is not a study code file`)

        const store = await studyFileStore()
        const filesId = fusionSourceFilesId(studyId, sourceOrg.slug)
        // The gate above holds the study row, so two uploads cannot both fit under the limits.
        const write = { name: fileName, size: file.size }
        const current = await store.list(filesId)
        if (exceedsStudyTotal(current, [write], [], MAX_STUDY_FILES_BYTES)) {
            throw new ActionFailure(`${fileName} does not fit. ${MAX_STUDY_FILES_TEXT} Delete files to make room.`)
        }
        if (exceedsStudyFileCount(current, [write], [], MAX_STUDY_FILE_COUNT)) {
            throw new ActionFailure(`${fileName} does not fit. ${MAX_STUDY_FILE_COUNT_TEXT} Delete files to make room.`)
        }
        await store.write(filesId, fileName, Buffer.from(await file.arrayBuffer()))
        await db.updateTable('study').set({ labEditedAt: new Date() }).where('id', '=', studyId).execute()

        return { fileName }
    })

export const deleteFusionSourceFileAction = new Action('deleteFusionSourceFileAction', { performsMutations: true })
    .params(z.object({ studyId: z.string(), orgSlug: z.string(), fileName: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .middleware(requireChangeableSourceFiles(({ params }) => params))
    .handler(async ({ db, sourceOrg, params: { studyId, fileName } }) => {
        const sanitized = sanitizeFileName(fileName)
        if (!isStudyCodeFileName(sanitized)) throw new ActionFailure(`${sanitized} is not a study code file`)

        // Idempotent: a file already gone is not an error.
        await (await studyFileStore()).remove(fusionSourceFilesId(studyId, sourceOrg.slug), sanitized)
        await db.updateTable('study').set({ labEditedAt: new Date() }).where('id', '=', studyId).execute()

        return { success: true }
    })
