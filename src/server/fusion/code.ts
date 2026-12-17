import type { Kysely } from 'kysely'
import type { DB } from '@/database/types'
import type { DBExecutor } from '@/database'
import { openStudyJob } from '@/database/job-status-writer'
import { ActionFailure } from '@/lib/errors'
import { isRoundClosing } from '@/lib/job-status-rules'
import { fusionParticipants } from '@/server/db/fusion'
import { isResearcherFacingJob, latestJobQuery, researcherFacingRank } from '@/server/db/latest-job'
import { getOrCreateCurrentRoundJob, type RoundJob } from '@/server/db/mutations'

export const fusionSourceOrgs = async (db: DBExecutor, studyId: string) =>
    (await fusionParticipants(db, studyId)).filter((org) => org.role === 'source')

// Refuses a slug that is not one of the study's sources, so no caller can name a folder of its own.
export async function fusionSourceOrg(db: DBExecutor, studyId: string, orgSlug: string) {
    const org = (await fusionSourceOrgs(db, studyId)).find((source) => source.slug === orgSlug)
    if (!org) throw new ActionFailure({ organization: 'is not a source of this study' })
    return org
}

const sourceJobs = (db: DBExecutor, studyId: string) =>
    db
        .selectFrom('studyJob')
        .innerJoin('org', 'org.id', 'studyJob.sourceOrgId')
        .select(['org.id as orgId', 'org.slug', 'org.name', 'studyJob.id as jobId'])
        .where('studyJob.studyId', '=', studyId)

// The sources whose reviewers asked for changes. The same job carries the resubmission, so a job with
// this status is always the source's current one.
export const sourcesAwaitingChanges = (db: DBExecutor, studyId: string) =>
    sourceJobs(db, studyId)
        .where('studyJob.currentStatus', '=', 'CODE-CHANGES-REQUESTED')
        .orderBy('org.name')
        .orderBy('org.slug')
        .execute()

// The source a researcher's pages show in place of the study's own code, or null to show the study's own.
export const researcherFacingSource = async (db: DBExecutor, studyId: string) =>
    (await sourceJobs(db, studyId)
        .where(isResearcherFacingJob)
        .orderBy(researcherFacingRank, 'desc')
        .orderBy('studyJob.round', 'desc')
        .orderBy('studyJob.id', 'desc')
        .limit(1)
        .executeTakeFirst()) ?? null

export type ResearcherFacingSource = Awaited<ReturnType<typeof researcherFacingSource>>

type SideJob = Pick<RoundJob, 'id' | 'created'>

// One job per side per code round: the study's own job is the destination's, and each source gets a
// job that carries its organization. A source job is reused until its round closes, like the study's.
export async function ensureFusionRoundJobs(db: Kysely<DB>, studyId: string) {
    // Takes the study lock that every job open takes, so two submits cannot both open a side.
    const primary: SideJob = await getOrCreateCurrentRoundJob(db, studyId)
    const sources: Array<{ orgId: string; slug: string; name: string; job: SideJob }> = []
    for (const org of await fusionSourceOrgs(db, studyId)) {
        const latest = await latestJobQuery(db, studyId, { sourceOrgId: org.orgId })
            .select(['studyJob.id', 'studyJob.currentStatus'])
            .executeTakeFirst()
        const job =
            latest && !isRoundClosing(latest.currentStatus)
                ? { id: latest.id, created: false }
                : {
                      id: (await openStudyJob(db, studyId, { actor: 'system', sourceOrgId: org.orgId })).id,
                      created: true,
                  }
        sources.push({ orgId: org.orgId, slug: org.slug, name: org.name, job })
    }
    return { primary, sources }
}
