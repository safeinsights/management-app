import { sql, type Expression } from 'kysely'
import type { DBExecutor } from '@/database'
import type { OutputsReviewTurn } from '@/lib/study-screen/state.types'

// Where the outputs review of a fusion study stands for one Data Partner: the study's own (`sourceOrgId`
// null) or a source. Null for an ordinary study. The destination decides first, then the sources.
export const outputsReviewTurnOf = (studyId: Expression<string>, sourceOrgId: Expression<string | null>) =>
    sql<OutputsReviewTurn | null>`(
        select case
            when own.id is not null then 'decided'
            when ${sourceOrgId} is null or lead.id is not null then 'open'
            when outputs_job.current_status in ('RUN-COMPLETE', 'JOB-ERRORED', 'FILES-APPROVED', 'FILES-REJECTED')
                then 'waiting'
            else 'not-ready'
        end
        from study fusion_study
        join lateral (
            select sj.id, sj.current_status from study_job sj
            where sj.study_id = fusion_study.id and sj.source_org_id is null
            order by sj.round desc, sj.id desc limit 1
        ) outputs_job on true
        left join fusion_review_decision lead
            on lead.study_job_id = outputs_job.id and lead.stage = 'OUTPUTS' and lead.org_id = fusion_study.org_id
        left join fusion_review_decision own
            on own.study_job_id = outputs_job.id and own.stage = 'OUTPUTS'
            and own.org_id = coalesce(${sourceOrgId}, fusion_study.org_id)
        where fusion_study.id = ${studyId} and fusion_study.is_fusion
    )`

// Every Data Partner with its decision on the outputs of this job, the destination first.
export const fusionOutputsDecisions = (db: DBExecutor, studyJobId: string) =>
    db
        .selectFrom('studyJob')
        .innerJoin('fusionStudyOrg', 'fusionStudyOrg.studyId', 'studyJob.studyId')
        .innerJoin('org', 'org.id', 'fusionStudyOrg.orgId')
        .leftJoin('fusionReviewDecision', (join) =>
            join
                .onRef('fusionReviewDecision.studyJobId', '=', 'studyJob.id')
                .onRef('fusionReviewDecision.orgId', '=', 'fusionStudyOrg.orgId')
                .on('fusionReviewDecision.stage', '=', 'OUTPUTS'),
        )
        .select(['org.id as orgId', 'org.slug', 'org.name', 'fusionStudyOrg.role'])
        .select(['fusionReviewDecision.decision', 'fusionReviewDecision.body'])
        .where('studyJob.id', '=', studyJobId)
        .orderBy('fusionStudyOrg.role')
        .orderBy('org.name')
        .orderBy('org.slug')
        .execute()

export type FusionOutputsDecision = Awaited<ReturnType<typeof fusionOutputsDecisions>>[number]

// A Data Partner has begun to decide, so the outputs must no longer change.
export const isOutputsReviewStarted = async (db: DBExecutor, studyJobId: string) =>
    Boolean(
        await db
            .selectFrom('fusionReviewDecision')
            .select('id')
            .where('studyJobId', '=', studyJobId)
            .where('stage', '=', 'OUTPUTS')
            .limit(1)
            .executeTakeFirst(),
    )

// True for someone who belongs to a source and not to the destination, until the destination approves.
// Being in the submitting lab as well must not get them the outputs sooner: they are encrypted to
// every Data Partner's reviewers, so a source reviewer can read them the moment they are served.
export async function isHeldBackFromOutputs(
    db: DBExecutor,
    { studyJobId, memberOrgIds }: { studyJobId: string; memberOrgIds: string[] },
) {
    const job = await db.selectFrom('studyJob').select('sourceOrgId').where('id', '=', studyJobId).executeTakeFirst()
    // A source's own job holds only that source's files, which were never the destination's to share.
    if (!job || job.sourceOrgId) return false
    const partners = await fusionOutputsDecisions(db, studyJobId)
    const destination = partners.find((partner) => partner.role === 'destination')
    if (!destination || memberOrgIds.includes(destination.orgId)) return false
    const isSourceMember = partners.some((partner) => memberOrgIds.includes(partner.orgId))
    return isSourceMember && destination.decision !== 'APPROVE'
}

// A source may open the outputs only once the destination has approved sharing them.
export async function mayOpenOutputs(db: DBExecutor, { studyJobId, orgId }: { studyJobId: string; orgId: string }) {
    const job = await db.selectFrom('studyJob').select('sourceOrgId').where('id', '=', studyJobId).executeTakeFirst()
    // A source's own job holds that source's files, which no other Data Partner reviews.
    if (!job || job.sourceOrgId) return false
    const partners = await fusionOutputsDecisions(db, studyJobId)
    const destination = partners.find((partner) => partner.role === 'destination')
    const isPartner = partners.some((partner) => partner.orgId === orgId)
    return isPartner && (destination?.orgId === orgId || destination?.decision === 'APPROVE')
}
