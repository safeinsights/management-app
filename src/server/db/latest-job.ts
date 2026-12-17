import { sql } from 'kysely'
import type { DBExecutor } from '@/database'

// Outside queries/ so mutations.ts can load it without the queries index, which pulls in Clerk's
// Next.js server module that bin scripts and seeds cannot load. `submitted` skips a job still waiting
// for its first submission, so a round that has only just opened does not mask the code under review.
// A fusion study's source organizations have jobs of their own: without `sourceOrgId`, "the study's job" is
// never one of them.
export type JobSide = { sourceOrgId?: string | null }

export function latestJobQuery(
    executor: DBExecutor,
    studyId: string,
    { submitted = false, sourceOrgId = null }: JobSide & { submitted?: boolean } = {},
) {
    const query = executor
        .selectFrom('studyJob')
        .where('studyJob.studyId', '=', studyId)
        .where('studyJob.sourceOrgId', 'is not distinct from', sourceOrgId)
        .orderBy('studyJob.round', 'desc')
        .orderBy('studyJob.id', 'desc')
        .limit(1)
    return submitted ? query.where('studyJob.currentStatus', '!=', 'INITIATED') : query
}

// The enclave a job belongs to: the source organization for a fusion source job, the study's own
// otherwise. For queries that join study_job and study under those names.
export const jobOrgId = sql<string>`coalesce(study_job.source_org_id, study.org_id)`
