import { DB } from '@/database/types'
import { pathForStudyJobCode, pathForStudyJobCodeFile } from '@/lib/paths'
import { sleep } from '@/lib/utils'
import { deleteFolderContents } from '@/server/aws'
import { SIMULATE_CODE_BUILD } from '@/server/config'
import { lockJobState } from '@/database/job-status-writer'
import { findTransition, type JobStatus } from '@/lib/job-status-rules'
import { getOrCreateCurrentRoundJob, type RoundJob } from '@/server/db/mutations'
import { deferred, onSemgrepScanRequested } from '@/server/events'
import { purgeProposalYjsDocsBeforeAt } from '@/server/db/yjs-cleanup'
import { deleteDiscardedScanLogObjects, discardStaleScanLogRows } from '@/server/storage'
import { Kysely } from 'kysely'
import { currentDb, withTransaction } from '@/server/request-context'
import { transitionJob } from '@/server/job-transitions'

const simulateJobScan = deferred(async (studyJobId: string, round: number) => {
    await sleep({ 1: 'seconds' })
    // Mirrors the webhook's own rule, so a resubmit during the simulated scan behaves in dev and QA
    // as it does in production (OTTER-779). One transaction, so the job lock holds until the write.
    await withTransaction(currentDb(), async () => {
        if ((await lockJobState(currentDb(), studyJobId)).round !== round) return
        await transitionJob(currentDb(), studyJobId, 'CODE-SCANNED', { actor: 'system' })
    })
})

// A Hocuspocus persist can commit after the in-tx delete; re-delete rows
// older than the captured submit timestamp.
export const purgeProposalYjsDocsAfterFinalize = deferred(async (args: { studyId: string; beforeAt: Date }) => {
    await sleep({ 5: 'seconds' })
    await purgeProposalYjsDocsBeforeAt(currentDb(), args)
})

// Runs after the response, so the rows these objects belonged to are committed as deleted. Doing it
// in the transaction would let a rollback restore a row over a missing object (OTTER-775 review).
export const sweepDiscardedScanLogs = deferred(async (paths: ReadonlyArray<string>) => {
    await deleteDiscardedScanLogObjects(paths)
})

export async function triggerCodeScan(studyJobId: string, round: number) {
    if (SIMULATE_CODE_BUILD) {
        simulateJobScan(studyJobId, round)
    } else {
        await onSemgrepScanRequested({ studyJobId, round })
    }
}

// Reuses the job opened at IDE launch rather than minting a new one (OTTER-601).
export async function attachCodeToRoundJob(
    db: Kysely<DB>,
    studyId: string,
    orgSlug: string,
    mainCodeFileName: string,
    codeFileNames: string[],
) {
    const job = await getOrCreateCurrentRoundJob(db, studyId)
    return attachCodeToJob(db, job, { studyId, orgSlug, mainCodeFileName, codeFileNames })
}

// `orgSlug` is the enclave the job belongs to, which for a fusion source job is not the study's own.
export async function attachCodeToJob(
    db: Kysely<DB>,
    job: Pick<RoundJob, 'id' | 'created'>,
    {
        studyId,
        orgSlug,
        mainCodeFileName,
        codeFileNames,
    }: { studyId: string; orgSlug: string; mainCodeFileName: string; codeFileNames: string[] },
) {
    const studyJobId = job.id
    // Objects whose rows this function deleted. The caller sweeps them once the transaction has
    // committed, so a rollback can never restore a row over a deleted object (OTTER-775 review).
    let discardedScanLogPaths: string[] = []

    if (!job.created) {
        await db
            .deleteFrom('studyJobFile')
            .where('studyJobId', '=', studyJobId)
            .where('fileType', 'in', ['MAIN-CODE', 'SUPPLEMENTAL-CODE'])
            .execute()
        await deleteFolderContents(pathForStudyJobCode({ orgSlug, studyId, studyJobId }))
        // Earlier rounds keep their summaries, which is what the round column is for. This round's
        // goes, because a replacement the reviewer has not yet decided on opens no new round: its
        // summary would otherwise describe deleted code and short-circuit the regeneration that
        // follows (SHRMP-263, OTTER-779).
        const state = await lockJobState(db, studyJobId)
        if (!awaitsSubmission(state.status)) {
            await db
                .deleteFrom('studyReview')
                .where('studyJobId', '=', studyJobId)
                .where('round', '=', state.round)
                .execute()
        }
        discardedScanLogPaths = await discardStaleScanLogRows(studyJobId, db)
    }

    const codeFiles = [
        { name: mainCodeFileName, fileType: 'MAIN-CODE' as const },
        ...codeFileNames.map((name) => ({ name, fileType: 'SUPPLEMENTAL-CODE' as const })),
    ]
    await db
        .insertInto('studyJobFile')
        .values(
            codeFiles.map(({ name, fileType }) => ({
                name,
                fileType,
                studyJobId,
                path: pathForStudyJobCodeFile({ orgSlug, studyId, studyJobId }, name),
            })),
        )
        .execute()

    return { studyJobId, discardedScanLogPaths }
}

// Once per submission round, not per job: a change-requested resubmit stays on the same job. A further
// upload while the round is submitted replaces the round's code without opening a new round.
const awaitsSubmission = (status: JobStatus) =>
    findTransition(status, 'CODE-SUBMITTED')?.actors.includes('researcher') ?? false

export async function markCodeSubmitted(
    db: Kysely<DB>,
    { studyJobId, userId }: { studyJobId: string; userId: string },
) {
    if (!awaitsSubmission((await lockJobState(db, studyJobId)).status)) return
    // Every caller is a submit action, which publishes its own code-submitted event.
    await transitionJob(db, studyJobId, 'CODE-SUBMITTED', { actor: 'researcher', userId, publish: false })
}
