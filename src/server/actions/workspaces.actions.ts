'use server'

import { isStudyCodeFileName, listStudyFiles } from '@/server/workspace-files'
import { getMicrovmConfig } from '@/server/microvm/config'
import {
    ensureMicrovm,
    getMicrovmLaunchStatus,
    READY_WAIT_MS,
    type WorkspaceLaunchStatus,
} from '@/server/microvm/workspaces'
import { copyStarterCodeIntoWorkspace } from '@/server/starter-code'
import { Action, ActionFailure, z } from './action'
import { withStudySubject } from './study-subject'
import {
    latestActivityPerWorkspaceFile,
    latestCodeSubmissionAt,
    latestJobQuery,
    latestSubmittedJobForStudy,
} from '@/server/db/queries'
import { ensureRoundJobForLaunch, markStudyOpened } from '@/server/db/mutations'
import type { WorkspaceFileActivitySummary, WorkspaceFileInfo } from '@/hooks/use-workspace-files'
import { canResearcherChangeCodeFiles } from '@/lib/study-screen'
import { isCodeFileType } from '@/lib/file-type-helpers'
import { requireChangeableCodeFiles, studyCodeStateFor } from '@/server/study-code-gate'

async function studyHasWorkspaceFiles(studyId: string): Promise<boolean> {
    return (await listStudyFiles(studyId)).length > 0
}

async function workspaceFileActivityEntries(studyId: string, before?: Date) {
    return (await latestActivityPerWorkspaceFile(studyId, { before })).map(
        (row): [string, WorkspaceFileActivitySummary] => [
            row.fileName,
            { actorName: row.actorName, action: row.action, createdAt: row.createdAt.toISOString() },
        ],
    )
}

// Read by the post-submission table, which lists the job's files from S3 rather than the
// workspace. Bounded by the job's submission so it describes the files the table shows.
export const listWorkspaceFileActivityAction = new Action('listWorkspaceFileActivityAction', {})
    .params(z.object({ studyId: z.string(), jobId: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .handler(async ({ params: { studyId, jobId } }) => {
        const submittedAt = await latestCodeSubmissionAt(studyId, jobId)
        if (!submittedAt) return {}
        return Object.fromEntries(await workspaceFileActivityEntries(studyId, submittedAt))
    })

export const listWorkspaceFilesAction = new Action('listWorkspaceFilesAction', {})
    .params(z.object({ studyId: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .handler(async ({ params: { studyId } }) => {
        const activityByFile = new Map(await workspaceFileActivityEntries(studyId))

        const studyFiles = await listStudyFiles(studyId)
        const files: WorkspaceFileInfo[] = studyFiles.map((file) => ({
            name: file.name,
            size: file.size,
            mtime: file.mtime.toISOString(),
            lastActivity: activityByFile.get(file.name) ?? null,
        }))
        const lastModified = studyFiles.reduce<Date | null>(
            (latest, file) => (!latest || file.mtime > latest ? file.mtime : latest),
            null,
        )

        return {
            files,
            lastModified: lastModified?.toISOString() ?? null,
        }
    })

const IDE_NOT_DEPLOYED = 'The IDE runs only in deployed environments. Upload your code files instead.'

// Kept out of the polled status action: the baseline reset and build POST must run once per
// launch, not on every refetch.
export const ensureWorkspaceAction = new Action('ensureWorkspaceAction', { performsMutations: true })
    .params(
        z.object({
            studyId: z.string().nonempty(),
        }),
    )
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    // A middleware, not an in-handler check: a launch opens a round job, so a closed round has to be
    // refused before anything is written.
    .middleware(requireChangeableCodeFiles(({ params }) => params.studyId))
    .handler(async ({ db, params: { studyId }, session }) => {
        if (!session) throw new Error('Unauthorized')
        if (!(await getMicrovmConfig())) throw new ActionFailure(IDE_NOT_DEPLOYED)

        // Every researcher with IDE access shares the study's one MicroVM and edits in it together.
        const hasWorkspaceFiles = await studyHasWorkspaceFiles(studyId)
        const roundJob = await ensureRoundJobForLaunch(db, studyId, { hasWorkspaceFiles })
        // Only opening a round moves the badges; a relaunch from the table pencil must not clear what others changed.
        if (roundJob.created) await markStudyOpened(db, { studyId, userId: session.user.id, audience: 'researcher' })
        const { microvmId } = await ensureMicrovm(studyId)
        return { success: true, workspace: { id: microvmId } }
    })

/**
 * OTTER-693: copies the Data Partner's template into an empty workspace and stars it, so /code
 * opens on it. Empty-only, so a replaced template never comes back. Opens no round job: a job
 * reads as "Code draft", which only a launch or upload may start (OTTER-698).
 */
export const ensureStarterCodePreloadAction = new Action('ensureStarterCodePreloadAction', {
    performsMutations: true,
})
    .params(z.object({ studyId: z.string().nonempty() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .handler(async ({ db, params: { studyId } }) => {
        // Skipped, not refused: the page calls this on every load, view-only visits included.
        const state = await studyCodeStateFor(db, studyId)
        if (!state || !canResearcherChangeCodeFiles(state)) return { preloaded: false }

        const templateName = await copyStarterCodeIntoWorkspace(studyId, db)
        if (!templateName) return { preloaded: false }

        // Starring it here rather than in the client: the card wants the main file marked on the
        // BE, and the page's existing saved-main-file branch then picks it up unchanged. Only when
        // nothing is starred yet, so this can never overwrite the researcher's own choice.
        await db
            .updateTable('study')
            .set({ mainCodeFileName: templateName })
            .where('id', '=', studyId)
            .where('mainCodeFileName', 'is', null)
            .execute()

        return { preloaded: true }
    })

export const getWorkspaceLaunchStatusAction = new Action('getWorkspaceLaunchStatusAction', {})
    .params(
        z.object({
            studyId: z.string().nonempty(),
            // How long to wait for a starting MicroVM; the /ide route passes what is left of its deadline.
            waitMs: z.number().int().min(0).max(READY_WAIT_MS).optional(),
        }),
    )
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    // This hands out the IDE url, and the IDE syncs its edits into the workspace: a closed round must
    // get neither, even from a MicroVM launched before Submit that is still live.
    .middleware(requireChangeableCodeFiles(({ params }) => params.studyId))
    .handler(async ({ db, params: { studyId, waitMs }, session }): Promise<WorkspaceLaunchStatus> => {
        if (!session) throw new Error('Unauthorized')
        if (!(await getMicrovmConfig())) throw new ActionFailure(IDE_NOT_DEPLOYED)

        // Shared by everyone with IDE access; see ensureWorkspaceAction.
        const { fullName } = await db
            .selectFrom('user')
            .select('fullName')
            .where('id', '=', session.user.id)
            .executeTakeFirstOrThrow()
        return await getMicrovmLaunchStatus(studyId, { id: session.user.id, name: fullName }, waitMs)
    })

export const getStarterCodeInfoAction = new Action('getStarterCodeInfoAction', {})
    .params(z.object({ studyId: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .handler(async ({ params: { studyId }, db }) => {
        const { fetchCodeEnvForStudyIdOrNull } = await import('@/server/db/queries')
        // The code page still works with no code env: the starter-code copy skips it the same way.
        const codeEnv = await fetchCodeEnvForStudyIdOrNull(studyId, db)
        const fileNames = codeEnv?.starterCodeFileNames ?? []
        if (!codeEnv || fileNames.length === 0) return { starterFiles: [], templateFileName: null }

        const { signedUrlForFile } = await import('@/server/aws')
        const { pathForStarterCode } = await import('@/lib/paths')
        // starterCodeFileNames holds bare names, not S3 keys.
        const starterFiles = await Promise.all(
            fileNames.map(async (fileName: string) => ({
                name: fileName,
                url: await signedUrlForFile(
                    pathForStarterCode({ orgSlug: codeEnv.slug, codeEnvId: codeEnv.id, fileName }),
                    { ResponseContentDisposition: 'inline' },
                ),
            })),
        )
        return { starterFiles, templateFileName: fileNames[0] }
    })

export const getLastSubmissionInfoAction = new Action('getLastSubmissionInfoAction', {})
    .params(z.object({ studyId: z.string() }))
    .middleware(withStudySubject)
    .requireAbilityTo('load', 'IDE')
    .handler(async ({ db, params: { studyId } }) => {
        // Anchored on the last submission, not the round job's createdAt: a reused job's createdAt
        // no longer advances on relaunch, so Submit would re-enable with no edits (OTTER-601).
        const submittedJob = await latestSubmittedJobForStudy(studyId)

        if (submittedJob) {
            const submittedAt = submittedJob.statusChanges.find((s) => s.status === 'CODE-SUBMITTED')?.createdAt
            const codeFiles = submittedJob.files.filter(
                (f) => isCodeFileType(f.fileType) && isStudyCodeFileName(f.name),
            )
            return {
                createdAt: new Date(submittedAt ?? submittedJob.createdAt).toISOString(),
                mainFileName: codeFiles.find((f) => f.fileType === 'MAIN-CODE')?.name ?? null,
                fileNames: codeFiles.map((f) => f.name),
            }
        }

        const studyJob = await latestJobQuery(db, studyId).select('studyJob.createdAt').executeTakeFirst()

        if (!studyJob) return null

        return {
            createdAt: studyJob.createdAt.toISOString(),
            mainFileName: null,
            fileNames: [],
        }
    })
