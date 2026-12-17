import { z } from 'zod'
import { NextResponse } from 'next/server'
import { wrapApiOrgAction } from '@/server/api-wrappers'
import { JobTransitionRefusedError, transitionJob } from '@/server/job-transitions'
import logger from '@/lib/logger'
import { jobOrgId } from '@/server/db/latest-job'
import { syncFusionRuns } from '@/server/fusion/runs'
import { apiRequestingOrg, currentDb, withTransaction } from '@/server/request-context'

const schema = z.object({
    message: z.string().optional(),
    status: z.enum(['JOB-PROVISIONING', 'JOB-RUNNING', 'JOB-ERRORED', 'RUN-COMPLETE']),
})

const handler = async (req: Request, { params }: { params: Promise<{ jobId: string }> }) => {
    const org = apiRequestingOrg()
    const { jobId } = await params
    if (!jobId || !org) {
        return new NextResponse('Unauthorized', { status: 401 })
    }

    const alreadyCompleted = await currentDb()
        .selectFrom('jobStatusChange')
        .where('jobStatusChange.studyJobId', '=', jobId)
        .where('jobStatusChange.status', 'in', ['RUN-COMPLETE'])
        .executeTakeFirst()
    if (alreadyCompleted) return new NextResponse('job is already complete', { status: 422 })

    const job = await currentDb()
        .selectFrom('studyJob')
        .innerJoin('study', 'study.id', 'studyJob.studyId')
        .where('studyJob.id', '=', jobId)
        .where(jobOrgId, '=', org.id)
        .select(['studyJob.id', 'studyJob.studyId', 'study.isFusion'])
        .executeTakeFirst()

    if (!job) {
        return new NextResponse('Not found', { status: 404 })
    }

    const json = await req.json()
    const change = schema.parse(json)

    // First, so a side that launches after the window has closed finds its run already stopped.
    if (job.isFusion) await syncFusionRuns(currentDb(), job.studyId)

    try {
        await withTransaction(currentDb(), async (trx) => {
            await transitionJob(trx, job.id, change.status, { actor: 'enclave', message: change.message })
            if (job.isFusion) await syncFusionRuns(trx, job.studyId)
        })
    } catch (error) {
        if (!(error instanceof JobTransitionRefusedError)) throw error
        // A late failure report after the outputs decision: a retry would only be refused again.
        if (error.reason === 'round-closed' && change.status === 'JOB-ERRORED') {
            logger.warn(`not recording JOB-ERRORED for job ${job.id}: the round is already decided`)
            return new NextResponse('ok', { status: 200 })
        }
        return NextResponse.json({ error: 'transition-refused', from: error.from, to: error.to }, { status: 409 })
    }

    return new NextResponse('ok', { status: 200 })
}

export const PUT = wrapApiOrgAction(handler)
