import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import type { DBExecutor } from '@/database'
import { repeatApprovedJob } from '@/database/job-status-writer'
import type { StudyJobStatus } from '@/database/types'
import { ActionFailure } from '@/lib/errors'
import { CODE_FILE_TYPES } from '@/lib/file-type-helpers'
import logger from '@/lib/logger'
import { pathForStudyJobCodeFile } from '@/lib/paths'
import { fetchS3File, storeS3File } from '@/server/aws'
import { isOutputsReviewStarted } from '@/server/db/fusion-outputs'
import { assertFusionStillEnabled } from './review'
import { currentSides, formFusionRuns, lockStudy, unsettledRuns, type Side } from './runs'

// Where a failed attempt leaves a side. One can have finished, or been approved again, before the rest failed.
const REPEATABLE_STATUSES: StudyJobStatus[] = ['JOB-ERRORED', 'RUN-COMPLETE', 'CODE-APPROVED']

type RanSide = Side & { job: NonNullable<Side['job']> }

const hasRepeatableJob = (side: Side): side is RanSide =>
    !!side.job && REPEATABLE_STATUSES.includes(side.job.currentStatus)

// The sides of a study whose last attempt failed and whose outputs nobody has decided on, or null when
// there is nothing to run again. A run exists only once every side approved its code, so a settled run
// for the current jobs is the proof that the code in them is approved. Every leg can be COMPLETE: the
// destination can finish the exchange and then fail its analysis.
async function failedSides(db: DBExecutor, studyId: string): Promise<RanSide[] | null> {
    const sides = await currentSides(db, studyId)
    if (sides.length === 0 || !sides.every(hasRepeatableJob)) return null
    const destination = sides.find((side) => side.role === 'destination')
    if (destination?.job.currentStatus !== 'JOB-ERRORED') return null
    if ((await unsettledRuns(db, studyId)).length > 0) return null
    if (await isOutputsReviewStarted(db, destination.job.id)) return null

    // One leg can complete before another fails, and the whole attempt is then run again.
    const settledRuns = await db
        .selectFrom('fusionLegRun')
        .select(['sourceJobId', 'status'])
        .where('destinationJobId', '=', destination.job.id)
        .where('status', 'in', ['FAILED', 'COMPLETE'])
        .execute()
    if (settledRuns.length === 0) return null
    const ranJobIds = new Set(settledRuns.map((run) => run.sourceJobId))
    const isEverySourceInIt = sides.every((side) => side.role === 'destination' || ranJobIds.has(side.job.id))
    return isEverySourceInIt ? sides : null
}

export const canRunFusionAgain = async (db: DBExecutor, studyId: string) => (await failedSides(db, studyId)) !== null

// The build reads a job's code from that job's own folder, so the files are copied there.
async function copyApprovedCode(trx: DBExecutor, studyId: string, side: RanSide, newJobId: string) {
    const files = await trx
        .selectFrom('studyJobFile')
        .select(['name', 'path', 'fileType', 'semgrepRulesetVersion'])
        .where('studyJobId', '=', side.job.id)
        // Not the logs and results of the failed attempt, which stay with the job that produced them.
        // Nor the encrypted scan log: its archive names the job it was written for, so it would fail
        // the new job's integrity check.
        .where('fileType', 'in', [...CODE_FILE_TYPES, 'SECURITY-SCAN-LOG'])
        .execute()

    const copies: typeof files = []
    for (const file of files) {
        if (!CODE_FILE_TYPES.includes(file.fileType)) {
            copies.push(file)
            continue
        }
        const path = pathForStudyJobCodeFile({ orgSlug: side.slug, studyId, studyJobId: newJobId }, file.name)
        const body = Readable.toWeb(await fetchS3File(file.path)) as ReadableStream
        await storeS3File({ orgSlug: side.slug, studyId }, body as globalThis.ReadableStream, path)
        copies.push({ ...file, path })
    }
    if (copies.length > 0) {
        await trx
            .insertInto('studyJobFile')
            .values(copies.map((file) => ({ ...file, studyJobId: newJobId })))
            .execute()
    }
}

async function copyCodeSummary(trx: DBExecutor, { job, newJobId }: { job: RanSide['job']; newJobId: string }) {
    const summary = await trx
        .selectFrom('studyReview')
        .innerJoin('studyJob', 'studyJob.id', 'studyReview.studyJobId')
        .select(['studyReview.round', 'studyReview.createdAt', 'summaryFailedAt', 'summaryStartedAt'])
        .select((eb) => eb.cast<string | null>('studyReview.report', 'text').as('report'))
        .where('studyReview.studyJobId', '=', job.id)
        .whereRef('studyReview.round', '=', 'studyJob.round')
        .executeTakeFirst()
    if (summary)
        await trx
            .insertInto('studyReview')
            .values({ ...summary, studyJobId: newJobId })
            .execute()
}

// Starts a new attempt with the code every side already approved. Each side gets a new job: a job keeps
// its failure for good, and a late report from the failed attempt must not reach the new one.
// Returns the study's own new job. The caller owns the transaction.
export async function runFusionAgain(trx: DBExecutor, studyId: string, failedJobId: string): Promise<string> {
    await lockStudy(trx, studyId)
    const sides = await failedSides(trx, studyId)
    const destination = sides?.find((side) => side.role === 'destination')
    if (!sides || destination?.job.id !== failedJobId) {
        throw new ActionFailure({ study: 'cannot be run again. Refresh to see the updated status.' })
    }
    await assertFusionStillEnabled(trx, studyId, 'run again')

    const newJobIds = new Map<string, string>()
    for (const side of sides) {
        const { id: newJobId } = await repeatApprovedJob(trx, side.job.id)
        await copyApprovedCode(trx, studyId, side, newJobId)
        await copyCodeSummary(trx, { job: side.job, newJobId })
        newJobIds.set(side.job.id, newJobId)
    }
    await formFusionRuns(trx, studyId)
    logger.info('fusion.run_again', { studyId, failedJobId })
    return newJobIds.get(failedJobId)!
}
