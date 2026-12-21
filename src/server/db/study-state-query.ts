import { jsonArrayFrom, sql, type DBExecutor } from '@/database'
import type { RawStudyState } from '@/lib/study-screen'
import { outputsReviewTurnOf } from '@/server/db/fusion-outputs'
import type { JobSide } from '@/server/db/latest-job'
import { hasStep2CollabDocSql } from '@/server/db/step2-collab-doc'

// With `sourceOrgId`, the study as that source of a fusion study sees it: the same study, its own jobs.
export async function rawStudyStateForStudy(
    studyId: string,
    executor: DBExecutor,
    { sourceOrgId = null }: JobSide = {},
): Promise<RawStudyState | null> {
    const row = await executor
        .selectFrom('study')
        .where('study.id', '=', studyId)
        .select([
            'study.status',
            'study.approvedAt',
            'study.rejectedAt',
            'study.researcherAgreementsAckedAt',
            'study.reviewerAgreementsAckedAt',
            'study.proposalResubmissionNoteDraft',
            'study.codeResubmissionNoteDraft',
            'study.piUserId',
            'study.datasets',
            'study.researchQuestions',
            'study.projectSummary',
            'study.impact',
            'study.additionalNotes',
        ])
        .select(hasStep2CollabDocSql.as('hasStep2CollabDoc'))
        .select((eb) =>
            outputsReviewTurnOf(eb.ref('study.id'), sql<string | null>`${sourceOrgId}::uuid`).as('outputsReviewTurn'),
        )
        .select((eb) => [
            jsonArrayFrom(
                eb
                    .selectFrom('studyJob')
                    .whereRef('studyJob.studyId', '=', 'study.id')
                    .where('studyJob.sourceOrgId', 'is not distinct from', sourceOrgId)
                    // Ordered for stable output only; projectStudyState re-selects by round, then id.
                    .orderBy('studyJob.id', 'desc')
                    .select(['studyJob.id', 'studyJob.round', 'studyJob.currentStatus'])
                    .select((j) => [
                        jsonArrayFrom(
                            j
                                .selectFrom('jobStatusChange')
                                .whereRef('jobStatusChange.studyJobId', '=', 'studyJob.id')
                                // createdAt is display-only; the projection never reads it.
                                .select(['jobStatusChange.status', 'jobStatusChange.createdAt']),
                        ).as('statusChanges'),
                    ]),
            ).as('jobs'),
        ])
        .executeTakeFirst()

    return row ?? null
}
