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

// A failed fusion run that was run again leaves its job undecided behind the newer one.
export const isSupersededJob = async (executor: DBExecutor, studyJobId: string) =>
    Boolean(
        await executor
            .selectFrom('studyJob')
            .innerJoin('studyJob as newer', (join) =>
                join
                    .onRef('newer.studyId', '=', 'studyJob.studyId')
                    .onRef('newer.sourceOrgId', 'is not distinct from', 'studyJob.sourceOrgId')
                    .on(sql<boolean>`(newer.round, newer.id) > (study_job.round, study_job.id)`),
            )
            .select('newer.id')
            .where('studyJob.id', '=', studyJobId)
            .limit(1)
            .executeTakeFirst(),
    )

// The enclave a job belongs to: the source organization for a fusion source job, the study's own
// otherwise. For queries that join study_job and study under those names.
export const jobOrgId = sql<string>`coalesce(study_job.source_org_id, study.org_id)`

const SOURCE_NEEDS_CHANGES = sql<boolean>`(study_job.source_org_id is not null and study_job.current_status = 'CODE-CHANGES-REQUESTED')`

// The jobs a researcher's pages may follow: the study's own, unless a source of a fusion study holds it
// up, by asking for changes or by still reviewing once the study's own code is approved.
export const isResearcherFacingJob = sql<boolean>`(
    study_job.source_org_id is null
    or ${SOURCE_NEEDS_CHANGES}
    or (
        study_job.current_status in ('CODE-SUBMITTED', 'CODE-SCANNED')
        and exists (
            select 1 from study_job own_job
            where own_job.study_id = study_job.study_id
              and own_job.source_org_id is null
              and own_job.current_status = 'CODE-APPROVED'
        )
    )
)`

// Sorted descending, the side to follow comes first. The same for every job of an ordinary study.
export const researcherFacingRank = sql<number>`(
    (study_job.source_org_id is not null)::int + ${SOURCE_NEEDS_CHANGES}::int
)`

// The jobs the dashboards of these Data Partners follow: a source's own, unless the viewer also belongs
// to the destination, whose job is the study's own.
export const isReviewerFacingJob = (orgIds: string[]) => {
    const isOwnStudyJob = sql<boolean>`study_job.source_org_id is null`
    if (orgIds.length === 0) return isOwnStudyJob
    const ids = sql.join(orgIds.map((id) => sql`${id}::uuid`))
    return sql<boolean>`(
        ${isOwnStudyJob}
        or (
            study_job.source_org_id in (${ids})
            and not exists (select 1 from study own_study where own_study.id = study_job.study_id and own_study.org_id in (${ids}))
        )
    )`
}
