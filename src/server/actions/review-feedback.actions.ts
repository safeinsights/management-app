'use server'

import { type DBExecutor } from '@/database'
import { toOutputsFeedbackEntry } from '@/lib/outputs-review'
import { ActionSuccessType } from '@/lib/types'
import { getProposalFeedbackForStudy } from '@/server/db/queries'
import { Action, ActionFailure, z } from './action'
import { withStudyAccessSubject } from './study-subject'

export const getProposalFeedbackForStudyAction = new Action('getProposalFeedbackForStudyAction')
    .params(z.object({ studyId: z.string() }))
    .middleware(withStudyAccessSubject)
    .requireAbilityTo('view', 'Study')
    .handler(async ({ params: { studyId } }) => getProposalFeedbackForStudy(studyId))

export type ProposalFeedbackEntry = ActionSuccessType<typeof getProposalFeedbackForStudyAction>[number]

// The code-phase thread: reviewer decisions interleaved with the researcher's resubmission notes.
// The outputs phase deliberately carries neither the notes nor this version scheme (OTTER-766), so
// it reads its decisions through getOutputsDecisionFeedbackAction instead.
// Each side of a fusion study has a thread of its own, on its own job.
async function loadCodeReviewFeedbackThread(db: DBExecutor, studyId: string, sourceOrgId: string | null) {
    const rows = await db
        .selectFrom('studyReviewComment')
        .innerJoin('user as author', 'author.id', 'studyReviewComment.authorId')
        .innerJoin('studyJob', 'studyJob.id', 'studyReviewComment.studyJobId')
        .select([
            'studyReviewComment.id',
            'studyReviewComment.authorId',
            'studyReviewComment.entryType',
            'studyReviewComment.decision',
            'studyReviewComment.body',
            'studyReviewComment.criteria',
            'studyReviewComment.createdAt',
            'studyReviewComment.round',
            'author.fullName as authorName',
        ])
        .where('studyReviewComment.studyId', '=', studyId)
        .where('studyJob.sourceOrgId', 'is not distinct from', sourceOrgId)
        .where('studyReviewComment.reviewKind', '=', 'CODE')
        .where('studyReviewComment.entryType', 'in', ['DECISION', 'RESUBMISSION-NOTE'])
        .orderBy('studyReviewComment.createdAt', 'desc')
        .orderBy('studyReviewComment.round', 'desc')
        // Enum order lists DECISION before RESUBMISSION-NOTE: on a round, the decision is the newer.
        .orderBy('studyReviewComment.entryType', 'asc')
        .orderBy('studyReviewComment.id', 'desc')
        .execute()

    return rows.map((row) => ({
        id: row.id,
        authorId: row.authorId,
        entryType: row.entryType === 'DECISION' ? ('REVIEWER-FEEDBACK' as const) : ('RESUBMISSION-NOTE' as const),
        decision: row.decision,
        body: row.body,
        criteria: row.criteria,
        createdAt: row.createdAt,
        authorName: row.authorName,
        version: row.round,
    }))
}

export const getCodeReviewFeedbackAction = new Action('getCodeReviewFeedbackAction')
    .params(z.object({ studyId: z.uuid(), sourceOrgId: z.uuid().nullish() }))
    .middleware(withStudyAccessSubject)
    .requireAbilityTo('view', 'Study')
    .handler(
        async ({ params: { studyId, sourceOrgId }, db, session, orgId, submittedByOrgId, participatingOrgIds }) => {
            // Each Data Partner of a fusion study reviews its own code, so a reviewer reads only its own thread.
            if (participatingOrgIds.length > 0 && !session.user.isSiAdmin) {
                const memberOf = new Set(Object.values(session.orgs).map((org) => org.id))
                if (!memberOf.has(submittedByOrgId) && !memberOf.has(sourceOrgId ?? orgId)) {
                    throw new ActionFailure({ feedback: 'on the code of another Data Partner cannot be read' })
                }
            }
            return loadCodeReviewFeedbackThread(db, studyId, sourceOrgId ?? null)
        },
    )

export type CodeReviewFeedbackEntry = ActionSuccessType<typeof getCodeReviewFeedbackAction>[number]

// The whole outputs thread, for the reviewer's post-review page and for all three researcher
// outputs screens: reviewer decisions alone, with no code-phase resubmission notes (OTTER-766).
export const getOutputsDecisionFeedbackAction = new Action('getOutputsDecisionFeedbackAction')
    .params(z.object({ studyId: z.uuid() }))
    .middleware(withStudyAccessSubject)
    .requireAbilityTo('view', 'Study')
    .handler(async ({ params: { studyId }, db }) => {
        const rows = await db
            .selectFrom('studyReviewComment')
            .innerJoin('user as author', 'author.id', 'studyReviewComment.authorId')
            .select([
                'studyReviewComment.id',
                'studyReviewComment.authorId',
                'studyReviewComment.decision',
                'studyReviewComment.body',
                'studyReviewComment.createdAt',
                'studyReviewComment.round',
                'studyReviewComment.studyJobId',
                'author.fullName as authorName',
            ])
            .where('studyReviewComment.studyId', '=', studyId)
            .where('studyReviewComment.reviewKind', '=', 'RESULTS')
            .where('studyReviewComment.entryType', '=', 'DECISION')
            .orderBy('studyReviewComment.createdAt', 'desc')
            // Two decisions can land in the same millisecond, and an unstable order would let them
            // swap places between renders.
            .orderBy('studyReviewComment.id', 'desc')
            .execute()

        // Outputs decisions carry no criteria, unlike code reviews.
        return rows.map(toOutputsFeedbackEntry)
    })

export type OutputsDecisionFeedbackEntry = ActionSuccessType<typeof getOutputsDecisionFeedbackAction>[number]
