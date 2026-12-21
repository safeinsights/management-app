import { ActionFailure, throwNotFound } from '@/lib/errors'
import type { UserSession } from '@/lib/types'
import { getInfoForStudyId, getInfoForStudyJobId, getStudyJobInfo } from '@/server/db/queries'
import { participatingOrgIdsOf } from '@/server/db/fusion'
import { mayOpenOutputs } from '@/server/db/fusion-outputs'
import { currentDb } from '@/server/request-context'

type JobIdParams = { jobId: string } | { studyJobId: string }

const jobIdFrom = (params: JobIdParams) => ('jobId' in params ? params.jobId : params.studyJobId)

export const withStudySubject = ({ params: { studyId } }: { params: { studyId: string } }) => getInfoForStudyId(studyId)

export const withStudyAccessSubject = async ({ params: { studyId } }: { params: { studyId: string } }) => {
    const study = await currentDb()
        .selectFrom('study')
        .select(['orgId', 'submittedByOrgId', 'status'])
        .select((eb) => participatingOrgIdsOf(eb.ref('study.id')).as('participatingOrgIds'))
        .where('id', '=', studyId)
        .executeTakeFirstOrThrow(throwNotFound('study'))
    return {
        orgId: study.orgId,
        submittedByOrgId: study.submittedByOrgId,
        status: study.status,
        participatingOrgIds: study.participatingOrgIds,
    }
}

// Ids only: every top-level key is a CASL condition input.
export const withStudyJobSubject = ({ params }: { params: JobIdParams }) => getInfoForStudyJobId(jobIdFrom(params))

// No submittedByOrgId, so 'view StudyJob' does not admit the submitting lab.
export async function withReviewerStudyJobSubject(ctx: { params: JobIdParams }) {
    const { submittedByOrgId: _, ...subject } = await withStudyJobSubject(ctx)
    return subject
}

// For deciding on outputs, which every Data Partner of a fusion study does on the destination's job.
export async function withOutputsReviewSubject(ctx: { params: JobIdParams }) {
    const subject = await withReviewerStudyJobSubject(ctx)
    const job = await currentDb()
        .selectFrom('studyJob')
        .select((eb) => ['sourceOrgId', participatingOrgIdsOf(eb.ref('studyJob.studyId')).as('participatingOrgIds')])
        .where('id', '=', subject.studyJobId)
        .executeTakeFirstOrThrow(throwNotFound('job'))
    if (job.sourceOrgId) throw new ActionFailure({ study: 'has no outputs to review on this job' })
    return { ...subject, participatingOrgIds: job.participatingOrgIds }
}

// For opening a job's outputs. A source of a fusion study reads the destination's as if they were its
// own, but only once the destination has approved sharing them.
export async function withOutputsFilesSubject(ctx: { params: JobIdParams; session?: UserSession | null }) {
    const subject = await withStudyJobSubject(ctx)
    const memberOf = new Set(Object.values(ctx.session?.orgs ?? {}).map((org) => org.id))
    if (memberOf.has(subject.orgId)) return subject
    for (const orgId of memberOf) {
        if (await mayOpenOutputs(currentDb(), { studyJobId: subject.studyJobId, orgId })) return { ...subject, orgId }
    }
    return subject
}

// After requireAbilityTo, so a refused caller never costs the full row read.
export const loadStudyJob = async ({ studyJobId }: { studyJobId: string }) => ({
    studyJob: await getStudyJobInfo(studyJobId),
})
