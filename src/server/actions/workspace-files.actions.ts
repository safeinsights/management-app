'use server'

import type { DBExecutor } from '@/database'
import { Action, ActionFailure, z } from './action'
import { withStudySubject } from './study-subject'
import { exceedsStudyFileCount, exceedsStudyTotal, isStudyCodeFileName, studyFileStore } from '@/server/workspace-files'
import { sanitizeFileName } from '@/lib/utils'
import { ensureRoundJobForUpload, markStudyOpened } from '@/server/db/mutations'
import { requireChangeableCodeFiles, requireUploadableCodeFiles } from '@/server/study-code-gate'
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

// OTTER-617: the researcher's Last updated reads this; the data partner's does not. The editor has
// seen their own edit, so it must not mark the study unread for them (OTTER-838).
const stampLabEdit = async (db: DBExecutor, studyId: string, userId: string) => {
    const editedAt = new Date()
    await db.updateTable('study').set({ labEditedAt: editedAt }).where('id', '=', studyId).execute()
    await markStudyOpened(db, { studyId, userId, audience: 'researcher', seenAt: editedAt })
}

// OTTER-1126: a tab loaded before CLAUDE.md was hidden still shows its row, so the actions refuse it.
const studyCodeFileNameOrFail = (fileName: string) => {
    const sanitized = sanitizeFileName(fileName)
    if (!isStudyCodeFileName(sanitized)) throw new ActionFailure(`${sanitized} is not a study code file`)
    return sanitized
}

export const uploadWorkspaceFileAction = new Action('uploadWorkspaceFileAction', { performsMutations: true })
    // Both are card rules, so they belong where every caller passes rather than only in the
    // dropzone — the action otherwise accepts anything under next.config's 6 MB body cap.
    .params(
        z.object({
            studyId: z.string(),
            file: z
                .instanceof(File)
                .refine((f) => f.size <= MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_FILE_TEXT)
                .refine((f) => hasAcceptedExtension(f.name), ACCEPTED_FILE_FORMATS_TEXT),
        }),
    )
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .middleware(requireUploadableCodeFiles(({ params }) => params.studyId))
    .handler(async ({ db, params: { studyId, file }, session }) => {
        const fileName = sanitizeFileName(file.name)
        const store = await studyFileStore()
        // The gate above holds the study row, so an IDE sync cannot change the total until this commits.
        const write = { name: fileName, size: file.size }
        const current = await store.list(studyId)
        if (exceedsStudyTotal(current, [write], [], MAX_STUDY_FILES_BYTES)) {
            throw new ActionFailure(`${fileName} does not fit. ${MAX_STUDY_FILES_TEXT} Delete files to make room.`)
        }
        if (exceedsStudyFileCount(current, [write], [], MAX_STUDY_FILE_COUNT)) {
            throw new ActionFailure(`${fileName} does not fit. ${MAX_STUDY_FILE_COUNT_TEXT} Delete files to make room.`)
        }

        await ensureRoundJobForUpload(db, studyId)
        await store.write(studyId, fileName, Buffer.from(await file.arrayBuffer()))

        // OTTER-693: feeds the Last activity column. Written after the file lands, so a failed
        // write cannot leave activity claiming an upload that never happened.
        await db
            .insertInto('workspaceFileActivity')
            .values({ studyId, fileName, userId: session.user.id, action: 'UPLOADED' })
            .execute()
        await stampLabEdit(db, studyId, session.user.id)

        return { fileName }
    })

/**
 * OTTER-693: the card defines "Edited in IDE" as the pencil being clicked, not as a detected file
 * change — we cannot see inside the IDE. So this records intent, and is separate from
 * ensureWorkspaceAction because the pencil names a file while Launch IDE does not.
 */
export const recordWorkspaceFileEditAction = new Action('recordWorkspaceFileEditAction', {
    performsMutations: true,
})
    .params(z.object({ studyId: z.string(), fileName: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .middleware(requireChangeableCodeFiles(({ params }) => params.studyId))
    .handler(async ({ db, params: { studyId, fileName }, session }) => {
        await db
            .insertInto('workspaceFileActivity')
            .values({
                studyId,
                fileName: studyCodeFileNameOrFail(fileName),
                userId: session.user.id,
                action: 'EDITED_IN_IDE',
            })
            .execute()
    })

/**
 * OTTER-693: persists the star on click rather than at submit, so the choice survives a reload.
 * The name is not validated against the workspace — a file can be deleted after being chosen, and
 * the page falls back when the saved name is no longer present.
 */
export const setMainCodeFileAction = new Action('setMainCodeFileAction', { performsMutations: true })
    .params(z.object({ studyId: z.string(), fileName: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .middleware(requireChangeableCodeFiles(({ params }) => params.studyId))
    .handler(async ({ db, params: { studyId, fileName }, session }) => {
        const editedAt = new Date()
        await db
            .updateTable('study')
            .set({ mainCodeFileName: studyCodeFileNameOrFail(fileName), labEditedAt: editedAt })
            .where('id', '=', studyId)
            .execute()
        await markStudyOpened(db, { studyId, userId: session.user.id, audience: 'researcher', seenAt: editedAt })
    })

export const getMainCodeFileAction = new Action('getMainCodeFileAction', {})
    .params(z.object({ studyId: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .handler(async ({ db, params: { studyId } }) => {
        const study = await db
            .selectFrom('study')
            .select('mainCodeFileName')
            .where('id', '=', studyId)
            .executeTakeFirst()

        return { mainCodeFileName: study?.mainCodeFileName ?? null }
    })

export const readWorkspaceFileAction = new Action('readWorkspaceFileAction', {})
    .params(z.object({ studyId: z.string(), fileName: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .handler(async ({ params: { studyId, fileName } }) => {
        const sanitized = studyCodeFileNameOrFail(fileName)
        // Raw bytes, not utf-8: workspace files include binary artifacts like png plots (OTTER-516).
        const contents = await (await studyFileStore()).read(studyId, sanitized)
        if (!contents) throw new Error(`File not found: ${sanitized}`)
        return { fileName: sanitized, contents: new Uint8Array(contents).buffer }
    })

export const deleteWorkspaceFileAction = new Action('deleteWorkspaceFileAction', { performsMutations: true })
    .params(z.object({ studyId: z.string(), fileName: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .middleware(requireChangeableCodeFiles(({ params }) => params.studyId))
    .handler(async ({ db, params: { studyId, fileName }, session }) => {
        const sanitized = studyCodeFileNameOrFail(fileName)

        // Server-side so both files tables get the rule: /code disables the button, /resubmit's
        // table does not, and deleting it would leave main_code_file_name naming nothing.
        const study = await db
            .selectFrom('study')
            .select('mainCodeFileName')
            .where('id', '=', studyId)
            .executeTakeFirst()
        if (study?.mainCodeFileName === sanitized) {
            throw new ActionFailure('Main file cannot be deleted. Set another file as main first.')
        }

        await (await studyFileStore()).remove(studyId, sanitized)
        await stampLabEdit(db, studyId, session.user.id)

        return { success: true }
    })
