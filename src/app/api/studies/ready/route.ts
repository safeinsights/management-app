import { sql } from '@/database'
import { wrapApiOrgAction } from '@/server/api-wrappers'
import { NextResponse } from 'next/server'
import { fusionReadyJobs } from '@/server/fusion/ready'
import { apiRequestingOrg, currentDb } from '@/server/request-context'

// Asked for by the Setup App, because one that cannot run a tunnel would launch each side on its own.
const asksForFusion = (req?: Request) => !!req && new URL(req.url).searchParams.get('fusion') === '1'

export const GET = wrapApiOrgAction(async (req?: Request) => {
    const org = apiRequestingOrg()
    if (!org) {
        return new NextResponse('Unauthorized', { status: 401 })
    }

    const jobs = await currentDb()
        .selectFrom('studyJob')
        .innerJoin('study', (join) => join.on('orgId', '=', org.id).onRef('study.id', '=', 'studyJob.studyId'))
        .innerJoin(
            // A late scan webhook can insert CODE-SCANNED after JOB-READY, so check for the
            // presence of a ready/running status rather than requiring it to be the latest.
            (eb) =>
                eb
                    .selectFrom('jobStatusChange')
                    .where('status', 'in', ['JOB-READY', 'JOB-RUNNING'])
                    .orderBy('studyJobId', 'desc')
                    .orderBy('id', 'desc')
                    .distinctOn('studyJobId')
                    .select(['jobStatusChange.studyJobId', 'status'])
                    .as('readyStatusChange'),
            (join) => join.onRef('readyStatusChange.studyJobId', '=', 'studyJob.id'),
        )
        .where('study.status', '=', 'APPROVED')
        // A fusion job is never handed out as an ordinary one; see fusionReadyJobs.
        .where('study.isFusion', '=', false)
        .where(({ not, exists, selectFrom }) =>
            not(
                exists(
                    selectFrom('jobStatusChange')
                        .whereRef('jobStatusChange.studyJobId', '=', 'studyJob.id')
                        .where('status', 'in', ['JOB-ERRORED', 'RUN-COMPLETE', 'FILES-APPROVED', 'FILES-REJECTED']),
                ),
            ),
        )
        .select([
            'studyJob.id as jobId',
            'studyId',
            'studyJob.createdAt as requestedAt',
            'readyStatusChange.status',
            'study.title',
            'study.dataSources',
            'study.outputMimeType',
            'study.researcherId',
            sql<string>`concat(study.container_location, ':', study_job.id )`.as('containerLocation'),
        ])
        .execute()

    const fusionJobs = asksForFusion(req) ? await fusionReadyJobs(currentDb(), org.id) : []

    return Response.json({ jobs: [...jobs, ...fusionJobs] })
})
