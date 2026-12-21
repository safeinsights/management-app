import { pathForStarterCode } from '@/lib/paths'
import logger from '@/lib/logger'
import { type DBExecutor } from '@/database'
import { fetchCodeEnvForStudyId, fetchCodeEnvForStudyIdOrNull } from '@/server/db/queries'
import { latestStudyJobCreatedAt } from '@/server/db/mutations'
import { fetchFileContents } from '@/server/storage'
import { writeAgentContext } from '@/server/context-writer'
import { currentDb, withTransaction } from '@/server/request-context'
import { lockStudyRow } from '@/server/study-code-gate'
import { isStudyCodeFileName, studyFileStore } from '@/server/workspace-files'

/**
 * Copies the Data Partner's starter code into a study's workspace. Exported so the Submit code page
 * can pre-load the template before anyone launches the IDE (OTTER-693); the launch path calls it
 * too, which is why the "only when empty" guard lives here rather than in either caller.
 *
 * Returns the template's name when it copied, and null when there was nothing to do.
 */
export const copyStarterCodeIntoWorkspace = async (studyId: string, executor: DBExecutor): Promise<string | null> => {
    const logCtx = `[starter-code study=${studyId}]`

    const codeEnv = await fetchCodeEnvForStudyIdOrNull(studyId, executor)
    if (!codeEnv) {
        logger.info(`${logCtx} no code environment, nothing to copy`)
        return null
    }

    const starterFiles = codeEnv.starterCodeFileNames ?? []
    if (starterFiles.length === 0) return null

    const store = await studyFileStore()

    // Backdated against the baseline studyJob, not wall-clock: a launch can outlast a fixed window,
    // leaving files newer than the baseline and flipping Submit on with no user edits.
    const baselineCreatedAt = await latestStudyJobCreatedAt(executor, studyId)
    const pastDate = baselineCreatedAt ? new Date(baselineCreatedAt.getTime() - 1000) : new Date(Date.now() - 60_000)

    // The study row lock that upload and IDE sync take, so neither can write between the check and
    // the copy and then lose its file to the template.
    return withTransaction(executor, async (trx) => {
        await lockStudyRow(trx, studyId)

        // Only copy when empty, so repeated launches do not clobber user edits. Returning null on the
        // skip path is what stops a caller resetting the researcher's main-file choice.
        if ((await store.list(studyId)).some((file) => isStudyCodeFileName(file.name))) {
            logger.info(`${logCtx} workspace already has files, skipping starter-code copy`)
            return null
        }

        logger.info(
            `${logCtx} initializing from codeEnv=${codeEnv.identifier} (id=${codeEnv.id}), ` +
                `${starterFiles.length} starter file(s): [${starterFiles.join(', ')}]`,
        )

        for (const fileName of starterFiles) {
            const filePath = pathForStarterCode({ orgSlug: codeEnv.slug, codeEnvId: codeEnv.id, fileName })
            let fileData
            try {
                fileData = await fetchFileContents(filePath)
            } catch (error) {
                logger.error(`${logCtx} failed fetching starter file from s3://${filePath}:`, error)
                throw error
            }

            try {
                await store.write(studyId, fileName, Buffer.from(await fileData.arrayBuffer()), pastDate)
            } catch (error) {
                logger.error(`${logCtx} failed writing starter file ${fileName}:`, error)
                throw error
            }
            logger.info(`${logCtx} wrote ${fileName}`)
        }

        // OTTER-1106: every file keeps its uploaded name; the first one is the template.
        return starterFiles[0]
    })
}

export const initializeWorkspaceCodeFiles = async (studyId: string): Promise<void> => {
    const logCtx = `[starter-code study=${studyId}]`

    await copyStarterCodeIntoWorkspace(studyId, currentDb())

    const codeEnv = await fetchCodeEnvForStudyId(studyId, currentDb())
    const baselineCreatedAt = await latestStudyJobCreatedAt(currentDb(), studyId)
    const pastDate = baselineCreatedAt ? new Date(baselineCreatedAt.getTime() - 1000) : new Date(Date.now() - 60_000)

    // Refreshed every launch so a relaunch picks up context changes even when starter code is untouched.
    await writeAgentContext({ studyId, language: codeEnv.language, orgId: codeEnv.orgId, pastDate, logCtx })
}
