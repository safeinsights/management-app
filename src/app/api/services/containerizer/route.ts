import { throwNotFound } from '@/lib/errors'
import { isKnownFailureReason, JOB_FAILURE_REASONS, type JobFailureReason } from '@/lib/job-error-details'
import { storeStudyLogFile } from '@/server/storage'
import { z } from 'zod'
import { createWebhookHandler } from '../webhook-handler'
import { encryptAndStoreLog } from '@/server/encrypt-and-store-log'
import { transitionJob } from '@/server/job-transitions'
import { reclassifyJobFailure } from '@/database/job-status-writer'
import { jobOrgId } from '@/server/db/latest-job'
import { syncFusionRuns } from '@/server/fusion/runs'
import { currentDb, withTransaction } from '@/server/request-context'

const schema = z.object({
    jobId: z.string(),
    status: z.enum(['JOB-PACKAGING', 'JOB-READY', 'JOB-ERRORED']),
    plaintextLog: z.string().optional(),
    // OTTER-524. Deliberately loose: the containerizer deploys independently, so rejecting an
    // unrecognized code would stop the job ever being marked errored.
    failureReason: z.string().optional(),
})

// Only classified codes are kept, so unvetted text a build script sent never reaches the database.
const classifiedFailureReason = (body: z.infer<typeof schema>): JobFailureReason | null =>
    body.status === 'JOB-ERRORED' && isKnownFailureReason(body.failureReason) ? body.failureReason : null

export const POST = createWebhookHandler({
    route: '/api/services/containerizer',
    schema,
    entityNotFoundMessage: 'job-not-found',
    handler: async (body) => {
        const job = await currentDb()
            .selectFrom('studyJob')
            .innerJoin('study', 'study.id', 'studyJob.studyId')
            .innerJoin('org', (join) => join.on('org.id', '=', jobOrgId))
            .where('studyJob.id', '=', body.jobId)
            .select([
                'studyJob.id as jobId',
                'study.researcherId',
                'study.id as studyId',
                'org.id as orgId',
                'org.slug as orgSlug',
                'study.isFusion',
            ])
            .executeTakeFirstOrThrow(throwNotFound('job'))

        if (body.status === 'JOB-ERRORED' && body.plaintextLog) {
            const encrypted = await encryptAndStoreLog({
                route: '/api/services/containerizer',
                plaintextLog: body.plaintextLog,
                fileType: 'ENCRYPTED-PACKAGING-ERROR-LOG',
                job,
            })

            // Both halves move together: see the same guard in recordJobScan.
            if (!encrypted || encrypted.stored) {
                const file = new File([body.plaintextLog], 'packaging-error-log.txt', { type: 'text/plain' })
                await storeStudyLogFile(
                    { orgSlug: job.orgSlug, studyId: job.studyId, studyJobId: job.jobId },
                    file,
                    'PACKAGING-ERROR-LOG',
                )
            }
        }

        const failureReason = classifiedFailureReason(body)

        const result = await withTransaction(currentDb(), async (trx) => {
            const written = await transitionJob(trx, job.jobId, body.status, {
                actor: 'service',
                userId: job.researcherId,
                message: failureReason,
            })
            if (job.isFusion) await syncFusionRuns(trx, job.studyId)
            return written
        })

        // Two deliveries report one failure and only one carries the code, so the second must still
        // record it rather than lose it to the repeat check. Unclassified text, never displayed, is replaced.
        if (result.outcome === 'repeat' && failureReason && result.existing) {
            await reclassifyJobFailure(currentDb(), result.existing.id, failureReason, JOB_FAILURE_REASONS)
        }
    },
})
