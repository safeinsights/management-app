import { onRunCompleted } from '@/server/events'
import { lockJobForTransition } from '@/database/job-status-writer'
import { JobTransitionRefusedError, transitionJob } from '@/server/job-transitions'

import { NextResponse } from 'next/server'
import { wrapApiOrgAction } from '@/server/api-wrappers'
import { roundIsClosed, storeStudyEncryptedLogFile, storeStudyEncryptedResultsFile } from '@/server/storage'
import logger from '@/lib/logger'
import { jobOrgId } from '@/server/db/latest-job'
import { isOutputsReviewStarted } from '@/server/db/fusion-outputs'
import { DESTINATION_COMPLETE_MESSAGE, syncFusionRuns } from '@/server/fusion/runs'
import { apiRequestingOrg, withTransaction, currentDb } from '@/server/request-context'

const isFusionDestinationJob = async (jobId: string) => {
    const job = await currentDb()
        .selectFrom('studyJob')
        .innerJoin('study', 'study.id', 'studyJob.studyId')
        .select(['study.isFusion', 'studyJob.sourceOrgId'])
        .where('studyJob.id', '=', jobId)
        .executeTakeFirst()
    return Boolean(job?.isFusion && !job.sourceOrgId)
}

export const POST = wrapApiOrgAction(async (req: Request, { params }: { params: Promise<{ jobId: string }> }) => {
    const org = apiRequestingOrg()
    const { jobId } = await params
    if (!jobId || !org) {
        return new NextResponse('Unauthorized', { status: 401 })
    }

    const formData = await req.formData()
    const logs = formData.get('log')
    let results = formData.get('result')
    const file = formData.get('file')

    // TODO: remove this once TOA no longer sends 'file' property
    //  reference PR: https://github.com/safeinsights/trusted-output-app/pull/35/files
    if (!results && file) {
        results = file
    }

    const completions = await currentDb()
        .selectFrom('jobStatusChange')
        .select('message')
        .where('jobStatusChange.studyJobId', '=', jobId)
        .where('jobStatusChange.status', 'in', ['RUN-COMPLETE'])
        .execute()

    // A fusion source is completed by the app when its destination finishes, which can be before the
    // source's own enclave has delivered its log. That delivery is stored without a new outcome.
    const isCompletedForIt =
        completions.length > 0 && completions.every(({ message }) => message === DESTINATION_COMPLETE_MESSAGE)
    const isLateSourceDelivery = isCompletedForIt && !(await roundIsClosed(jobId, currentDb()))

    // A fusion destination's research code delivers its results before it exits, so its enclave can
    // only send the complete log afterwards. Stored without a new outcome, like a late source's.
    const isLogAlone = logs instanceof File && !results
    const isLateDestinationLog =
        completions.length > 0 &&
        !isCompletedForIt &&
        isLogAlone &&
        (await isFusionDestinationJob(jobId)) &&
        !(await roundIsClosed(jobId, currentDb()))
    const isLateDelivery = isLateSourceDelivery || isLateDestinationLog

    if (completions.length > 0 && !isLateDelivery) {
        return new NextResponse('job is already complete', { status: 422 })
    }

    // A Data Partner is already deciding on what this job delivered, and the last approval shares
    // every artifact the job holds, so one that arrives now would be shared without being reviewed.
    if (await isOutputsReviewStarted(currentDb(), jobId)) {
        return new NextResponse('the outputs of this job are already in review', { status: 422 })
    }

    // The join is a security check: the job must be owned by the requesting org.
    const job = await currentDb()
        .selectFrom('studyJob')
        .innerJoin('study', 'study.id', 'studyJob.studyId')
        .innerJoin('org', (join) => join.on('org.id', '=', jobOrgId))
        .where('org.id', '=', org.id)
        .select([
            'studyJob.id as studyJobId',
            'studyId',
            'org.slug as orgSlug',
            'study.isFusion',
            'studyJob.sourceOrgId',
        ])
        .where('studyJob.id', '=', jobId)
        .executeTakeFirst()

    if (!job) {
        return NextResponse.json({ status: 'fail', error: 'job not found' }, { status: 404 })
    }

    // Only these: storage writes every field it is given as a tag on the object.
    const info = { studyJobId: job.studyJobId, studyId: job.studyId, orgSlug: job.orgSlug }

    const deliveries: { stored: boolean; createdAt: Date }[] = []

    if (logs instanceof File) {
        deliveries.push(await storeStudyEncryptedLogFile(info, logs, 'ENCRYPTED-CODE-RUN-LOG'))
    }

    if (results instanceof File) {
        deliveries.push(await storeStudyEncryptedResultsFile(info, results))
    }

    if (isLateDelivery) {
        return NextResponse.json({ status: 'success', detail: 'artifacts stored, the run is already complete' })
    }

    // A fusion source has no results of its own, so its log alone is no failure: its enclave reports
    // one through the job status, and the destination's outcome is the run's.
    if (job.sourceOrgId && logs instanceof File && !(results instanceof File)) {
        return NextResponse.json({ status: 'success', detail: 'log stored, the run is still going' })
    }

    const outcome = logs && !results ? 'JOB-ERRORED' : 'RUN-COMPLETE'

    // The earliest moment our own outcome could have been recorded, since the status insert always
    // follows the artifact writes. Epoch when the delivery carried nothing.
    const artifactsHeldSince = deliveries.reduce(
        (newest, artifact) => (artifact.createdAt > newest ? artifact.createdAt : newest),
        new Date(0),
    )

    // OTTER-642: a re-delivered error used to append a second JOB-ERRORED and re-send the reviewer
    // email. Serialized on the job row; the lock is taken after the uploads and released before the
    // email, so no S3 or SMTP call runs inside the transaction.
    const announcement = await withTransaction(currentDb(), async (trx) => {
        await lockJobForTransition(trx, info.studyJobId)

        // JOB-ERRORED is shared with the scanner, the containerizer and PUT /api/job/[jobId], so a
        // bare lookup would read one of theirs as proof this callback finished. Ordering is a
        // heuristic: jobStatusChange records no producer.
        const alreadyAnnounced = await trx
            .selectFrom('jobStatusChange')
            .select('id')
            .where('studyJobId', '=', info.studyJobId)
            .where('status', '=', outcome)
            .where('createdAt', '>=', artifactsHeldSince)
            .executeTakeFirst()

        if (alreadyAnnounced) return 'already-announced' as const

        // storeJobFile keeps a never-seen slot, so a late delivery reaches here looking like a
        // first one. Recording the outcome would append RUN-COMPLETE after FILES-APPROVED.
        if (await roundIsClosed(info.studyJobId, trx)) return 'round-decided' as const

        // Outputs of a job that errored at any point are reviewed as errored, and that error already
        // emailed the Data Partner, so its results ask for no second review email.
        const erroredEarlier =
            outcome === 'RUN-COMPLETE' &&
            (await trx
                .selectFrom('jobStatusChange')
                .select('id')
                .where('studyJobId', '=', info.studyJobId)
                .where('status', '=', 'JOB-ERRORED')
                .executeTakeFirst())

        // setup-app always sends PUT /api/job/[jobId] before an error log, so an errored delivery is
        // usually a repeat, and transitionJob emailed the Data Partner for the first one.
        const result = await transitionJob(trx, info.studyJobId, outcome, { actor: 'enclave' })
        if (job.isFusion) await syncFusionRuns(trx, info.studyId)
        return result.outcome === 'moved' && !erroredEarlier ? ('announced' as const) : ('announced-earlier' as const)
    }).catch((error: unknown) => {
        if (error instanceof JobTransitionRefusedError) return 'refused' as const
        throw error
    })

    if (announcement === 'refused') {
        return NextResponse.json({ status: 'fail', error: 'transition-refused' }, { status: 409 })
    }

    if (announcement === 'round-decided') {
        logger.warn(
            `not recording ${outcome} for job ${info.studyJobId}: the round is already decided, so this delivery's outcome is stale`,
        )

        return NextResponse.json({ status: 'success', detail: 'round already decided' }, { status: 200 })
    }

    if (announcement === 'already-announced') {
        // Dropped artifacts were not refreshed, so "already received" would promise what we did
        // not do.
        const wasDropped = deliveries.some((artifact) => !artifact.stored)
        const detail = wasDropped ? 'artifacts dropped, this round is already decided' : 'artifacts already received'

        return NextResponse.json({ status: 'success', detail }, { status: 200 })
    }

    // The outputs of a fusion study are the destination's, so a source that finishes has none to review.
    if (announcement === 'announced' && outcome === 'RUN-COMPLETE' && !job.sourceOrgId) {
        await onRunCompleted({ studyId: info.studyId })
    }

    return NextResponse.json({ status: 'success' }, { status: 200 })
})
