'use server'

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { DBExecutor } from '@/database'
import { Action, ActionFailure, z } from './action'
import { withStudySubject } from './study-subject'
import { getStudyFilesPath, isStudyCodeFileName } from '@/server/workspace-files'
import { sanitizeFileName } from '@/lib/utils'
import { ensureRoundJobForUpload, markStudyOpened } from '@/server/db/mutations'
import { requireChangeableCodeFiles, requireUploadableCodeFiles } from '@/server/study-code-gate'
import {
    ACCEPTED_FILE_FORMATS_TEXT,
    hasAcceptedExtension,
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
        await ensureRoundJobForUpload(db, studyId)

        const coderFilesPath = await getStudyFilesPath(studyId)
        await fs.mkdir(coderFilesPath, { recursive: true })

        const fileName = sanitizeFileName(file.name)
        const filePath = path.join(coderFilesPath, fileName)
        const buffer = Buffer.from(await file.arrayBuffer())
        await fs.writeFile(filePath, buffer)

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
        const coderFilesPath = await getStudyFilesPath(studyId)
        const sanitized = studyCodeFileNameOrFail(fileName)
        const filePath = path.join(coderFilesPath, sanitized)
        // Raw bytes, not utf-8: workspace files include binary artifacts like png plots (OTTER-516).
        const contents = await fs.readFile(filePath)
        return { fileName: sanitized, contents: new Uint8Array(contents).buffer }
    })

export const deleteWorkspaceFileAction = new Action('deleteWorkspaceFileAction', { performsMutations: true })
    .params(z.object({ studyId: z.string(), fileName: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .middleware(requireChangeableCodeFiles(({ params }) => params.studyId))
    .handler(async ({ db, params: { studyId, fileName }, session }) => {
        const coderFilesPath = await getStudyFilesPath(studyId)
        const sanitized = studyCodeFileNameOrFail(fileName)
        const filePath = path.join(coderFilesPath, sanitized)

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

        try {
            await fs.unlink(filePath)
        } catch (e) {
            if (e instanceof Error && 'code' in e && e.code === 'ENOENT') {
                // already gone; deleting is idempotent
            } else {
                throw e
            }
        }
        await stampLabEdit(db, studyId, session.user.id)

        return { success: true }
    })
